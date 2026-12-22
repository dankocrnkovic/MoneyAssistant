import {
  addMonths, adjustSplits, matchPayee, payeeNameFromMerchant, plainWords, sellerKeys, shopKind, SHOP_KINDS,
  type Cents, type IsoDate, type ReceiptFields, type ReceiptLine, type ShopKind,
} from "@money/core";
import type { Db, Statement } from "./driver.ts";
import { getTransaction, listCategoryOptions, type TransactionInput } from "./write.ts";

/**
 * A new expense from a photographed receipt (docs/06-ai-racuni.md, phase A): the fields read from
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
  payee: { kind: "existing" | "new" | "none"; name: string | null; via?: "learned" | "ai" | "name" | "kind" };
  /** The kind of shop the seller's name tells, if any. */
  shop: ShopKind | null;
  /** Where the category came from: the AI, the payee's history, the kind of shop, or nowhere (null). */
  categoryFrom: "ai" | "history" | "shop" | null;
  /** A transaction with the same amount within a day of the receipt's date: maybe entered already. */
  duplicate: { date: IsoDate; amount: Cents; account: string; payee: string | null } | null;
}

/** Account types an everyday expense is paid from. */
const SPENDING_TYPES = ["bank", "cash", "credit", "other"];

/** What an AI model chose for a receipt (docs/10-ai-api.md): the payee, the lines by category and a note. */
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
  const payees = await db.select<{ id: string; name: string; usage: number }>(
    `SELECT p.id, p.name, count(t.id) AS usage FROM payee p LEFT JOIN txn t ON t.payee_id = p.id
      WHERE p.hidden = 0 GROUP BY p.id`);
  const byId = new Map(payees.map((p) => [p.id, p]));
  let found: (typeof payees)[number] | null = null;
  let via: ReceiptSuggestion["payee"]["via"];
  for (const key of sellerKeys(r)) {
    const [learned] = await db.select<{ value: string | null }>("SELECT value FROM setting WHERE key = ?", [LEARNED + key]);
    found = (learned?.value && byId.get(learned.value)) || null;
    if (found) {
      via = "learned";
      break;
    }
  }
  if (!found && opts.ai?.payeeId && (found = byId.get(opts.ai.payeeId) ?? null)) via = "ai";
  if (!found && (found = matchPayee(r.headerLines, payees))) via = "name";
  const shop = shopKind(r.headerLines, r.merchant);
  const shopCategory = shop ? await categoryForShop(db, shop) : null;
  if (!found && shop) {
    // A catch-all payee named for the kind ("Prehrana", "Gorivo"), else the one that takes most
    // of the kind's category ("Benzinska pumpa" for Gasoline).
    const words = SHOP_KINDS[shop].payee;
    found = payees.filter((p) => [...plainWords(p.name)].some((w) => words.includes(w)))
      .sort((a, b) => b.usage - a.usage)[0] ?? null;
    if (!found && shopCategory) found = byId.get((await dominantPayee(db, shopCategory, opts.today)) ?? "") ?? null;
    if (found) via = "kind";
  }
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
  if (found && !fromAi) {
    const recent = await db.select<{ id: string; category_id: string | null; split: number }>(
      `SELECT t.id, t.category_id, EXISTS (SELECT 1 FROM txn_split s WHERE s.transaction_id = t.id) AS split
         FROM txn t WHERE t.payee_id = ? AND t.transfer_account_id IS NULL AND t.amount < 0
        ORDER BY t.date DESC, t.seq DESC LIMIT 20`, [found.id]);
    const counts = new Map<string, { n: number; txnId: string }>();
    for (const t of recent) {
      const key = t.split ? "split" : t.category_id;
      if (!key) continue;
      const c = counts.get(key) ?? { n: 0, txnId: t.id };
      c.n++;
      counts.set(key, c);
    }
    const top = [...counts.entries()].sort((a, b) => b[1].n - a[1].n)[0];
    if (top?.[0] === "split") {
      // The last split's lines, the largest one taking the difference to this receipt's total.
      const last = await getTransaction(db, top[1].txnId);
      const adjusted = last && amount ? adjustSplits(last.splits, amount) : null;
      if (adjusted?.length) splits = adjusted.map((s) => ({ categoryId: s.categoryId, amount: s.amount, memo: s.memo }));
    } else if (top) categoryId = top[0];
  }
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

  const memo = [opts.ai?.note, r.time, r.receiptNumber ? `račun ${r.receiptNumber}` : null].filter(Boolean).join(" · ") || null;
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

/** Settings key prefix of the payee chosen for a seller (by OIB or cleaned name, see sellerKeys). */
const LEARNED = "receipt_payee:";

/**
 * After an expense from a receipt was saved: remembers its payee for the receipt's seller, so the
 * next receipt from there gets it (and through its history, the category) without guessing.
 */
export async function rememberReceiptPayee(
  db: Db, r: Pick<ReceiptFields, "oib" | "merchant">, transactionId: string,
): Promise<void> {
  const [t] = await db.select<{ payee_id: string | null }>("SELECT payee_id FROM txn WHERE id = ?", [transactionId]);
  if (!t?.payee_id) return;
  const stmts: Statement[] = sellerKeys(r).map((key) => ({
    sql: "INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    params: [LEARNED + key, t.payee_id],
  }));
  if (stmts.length) await db.batch(stmts);
}

/** The expense category a kind of shop goes to, by the words of its name (leaf names first). */
async function categoryForShop(db: Db, shop: ShopKind): Promise<string | null> {
  const categories = (await listCategoryOptions(db)).filter((c) => c.kind === "expense");
  const leafWords = categories.map((c) => [...plainWords(c.name)]);
  const pathWords = categories.map((c) => [...plainWords(c.path)]);
  for (const word of SHOP_KINDS[shop].category) {
    for (const words of [leafWords, pathWords]) {
      const i = words.findIndex((ws) => ws.some((w) => w.startsWith(word)));
      if (i >= 0) return categories[i].id;
    }
  }
  return null;
}

/**
 * The payee that takes at least half of a category's expense lines over the last year (at least
 * three), like a catch-all "Benzinska pumpa" for Gasoline; null when the category has many payees.
 */
async function dominantPayee(db: Db, categoryId: string, today: IsoDate): Promise<string | null> {
  const rows = await db.select<{ payee_id: string | null; n: number }>(
    `SELECT t.payee_id, count(*) AS n FROM txn t LEFT JOIN txn_split s ON s.transaction_id = t.id
      WHERE coalesce(s.category_id, t.category_id) = ? AND t.amount < 0 AND t.date >= ?
      GROUP BY t.payee_id ORDER BY n DESC`, [categoryId, addMonths(today, -12)]);
  const total = rows.reduce((s, r) => s + r.n, 0);
  const top = rows[0];
  return top?.payee_id && top.n >= 3 && top.n * 2 >= total ? top.payee_id : null;
}
