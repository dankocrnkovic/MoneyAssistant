import {
  payeeNameFromMerchant, sellerKeys,
  type Cents, type IsoDate, type ReceiptFields, type ReceiptLine, type ShopKind,
} from "@money/core";
import type { Db, Statement } from "./driver.ts";
import { findPayee, LEARNED, loadPayees, usualCategory, type FoundPayee } from "./suggest.ts";
import type { TransactionInput } from "./write.ts";

/**
 * A new expense from a photographed receipt: the fields read from
 * the receipt, turned into an entry for the transaction editor with the payee, category and
 * account this database's history suggests. Nothing is saved here; the user confirms in the editor.
 */
export interface ReceiptSuggestion {
  input: TransactionInput;
  /**
   * "existing": a payee of this database, found by what was chosen for this seller before
   * ("learned"), by the AI ("ai"), by its name ("name"), or as the payee used for this kind of
   * shop ("kind");
   * "new": created on save under that name; "none": not read.
   */
  payee: { kind: "existing" | "new" | "none"; name: string | null; via?: FoundPayee["via"] };
  /** The kind of shop the seller's name tells, if any. */
  shop: ShopKind | null;
  /** Where the category came from: the AI, the payee's history, the kind of shop, or nowhere (null). */
  categoryFrom: "ai" | "history" | "shop" | null;
  /** A transaction with the same amount within a day of the receipt's date: maybe entered already. */
  duplicate: { date: IsoDate; amount: Cents; account: string; payee: string | null } | null;
}

/** Account types an everyday expense is paid from. */
const SPENDING_TYPES = ["bank", "cash", "credit", "other"];

/** What an AI model chose for a receipt: the payee, the lines by category and a note. */
export interface AiChoice {
  payeeId: string | null;
  /** Positive amounts that add up to the receipt's total; empty when it knew no category. */
  lines: readonly ReceiptLine[];
  /** What was bought, in a few words; first in the memo. */
  note?: string | null;
}

/** Most payees offered to the AI. */
const MAX_AI_PAYEES = 300;

/** Payees an AI model may choose from: only those paid by an expense, the most used first. */
export async function listReceiptPayees(db: Db): Promise<{ id: string; name: string }[]> {
  return db.select<{ id: string; name: string }>(
    `SELECT p.id, p.name FROM payee p JOIN txn t ON t.payee_id = p.id
      WHERE p.hidden = 0 AND t.amount < 0 AND t.transfer_account_id IS NULL
      GROUP BY p.id ORDER BY count(*) DESC, p.name LIMIT ?`, [MAX_AI_PAYEES]);
}

export async function suggestReceiptExpense(
  db: Db, r: ReceiptFields, opts: { accountId: string; today: IsoDate; ai?: AiChoice | null },
): Promise<ReceiptSuggestion> {
  const amount = r.total !== null ? -r.total : 0;
  const date = r.date ?? opts.today;

  // ----- payee: chosen for this seller before, else by the AI, else named on the receipt, else
  // kept for this kind of shop
  const { found, via, shop, shopCategory } = await findPayee(db, await loadPayees(db), {
    keys: sellerKeys(r), lines: r.headerLines, merchant: r.merchant, today: opts.today, aiPayeeId: opts.ai?.payeeId,
  });
  const newName = found ? null : payeeNameFromMerchant(r.merchant);
  const payee: ReceiptSuggestion["payee"] = found
    ? { kind: "existing", name: found.name, via }
    : newName ? { kind: "new", name: newName } : { kind: "none", name: null };

  // ----- account: cash from the cash account, else where this payee was paid last, else the chosen one
  const accounts = await db.select<{ id: string; type: string }>(
    `SELECT id, type FROM account WHERE closed = 0 AND type IN (${SPENDING_TYPES.map(() => "?").join(",")})
      ORDER BY favorite DESC, sort_order, name`, SPENDING_TYPES);
  const open = new Set(accounts.map((a) => a.id));
  let accountId = open.has(opts.accountId) ? opts.accountId : accounts[0]?.id ?? opts.accountId;
  const cash = accounts.find((a) => a.type === "cash");
  if (r.payment === "cash" && cash) accountId = cash.id;
  else if (found) {
    const [last] = await db.select<{ account_id: string; type: string }>(
      `SELECT t.account_id, a.type FROM txn t JOIN account a ON a.id = t.account_id
        WHERE t.payee_id = ? AND t.transfer_account_id IS NULL ORDER BY t.date DESC, t.seq DESC LIMIT 1`, [found.id]);
    if (last && open.has(last.account_id) && !(r.payment === "card" && last.type === "cash")) accountId = last.account_id;
  }

  // ----- category: the AI's, by what was bought; else the payee's most frequent one among its last
  // 20 expenses (a split counts as one)
  let categoryId: string | null = null;
  let splits: TransactionInput["splits"] = [];
  const aiLines = opts.ai?.lines ?? [];
  if (aiLines.length > 1 && amount) {
    splits = aiLines.map((l) => ({ categoryId: l.categoryId, amount: -l.amount, memo: l.memo }));
  } else if (aiLines.length === 1) {
    categoryId = aiLines[0].categoryId;
  }
  const fromAi = categoryId !== null || splits.length > 0;
  if (found && !fromAi) ({ categoryId, splits } = await usualCategory(db, found.id, -1, amount));
  const fromHistory = !fromAi && (categoryId !== null || splits.length > 0);
  if (!fromAi && !fromHistory && shopCategory) categoryId = shopCategory;

  // ----- maybe entered already (from the bank statement or by hand)
  let duplicate: ReceiptSuggestion["duplicate"] = null;
  if (amount) {
    const [d] = await db.select<{ date: string; amount: number; account: string; payee: string | null }>(
      `SELECT t.date, t.amount, a.name AS account, p.name AS payee FROM txn t
         JOIN account a ON a.id = t.account_id LEFT JOIN payee p ON p.id = t.payee_id
        WHERE t.amount = ? AND t.date BETWEEN date(?, '-1 day') AND date(?, '+1 day')
        ORDER BY abs(julianday(t.date) - julianday(?)) LIMIT 1`, [amount, date, date, date]);
    if (d) duplicate = d;
  }

  const memo = [opts.ai?.note ?? r.slip?.description, r.time, r.receiptNumber ? `račun ${r.receiptNumber}` : null].filter(Boolean).join(" · ") || null;
  return {
    input: {
      accountId, date, amount,
      payeeId: found?.id ?? null,
      payeeName: payee.name,
      categoryId: splits.length ? null : categoryId,
      transferAccountId: null,
      memo, number: null, splits,
    },
    payee,
    shop,
    categoryFrom: fromAi ? "ai" : fromHistory ? "history" : categoryId ? "shop" : null,
    duplicate,
  };
}

/**
 * After an expense from a receipt was saved: remembers its payee for the receipt's seller, so the
 * next receipt from there gets it (and through its history, the category) without guessing.
 */
export async function rememberReceiptPayee(
  db: Db, r: Pick<ReceiptFields, "oib" | "merchant" | "slip">, transactionId: string,
): Promise<void> {
  const [t] = await db.select<{ payee_id: string | null }>("SELECT payee_id FROM txn WHERE id = ?", [transactionId]);
  if (!t?.payee_id) return;
  const stmts: Statement[] = sellerKeys(r).map((key) => ({
    sql: "INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    params: [LEARNED + key, t.payee_id],
  }));
  if (stmts.length) await db.batch(stmts);
}
