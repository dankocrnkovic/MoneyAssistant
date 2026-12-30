import {
  addMonths, adjustSplits, matchPayee, plainWords, shopKind, SHOP_KINDS, type Cents, type IsoDate, type ShopKind,
} from "@money/core";
import type { Db } from "./driver.ts";
import { getTransaction, listCategoryOptions, type SplitInput } from "./write.ts";

/**
 * Who a payment was made to and what for, by this database's history: for a receipt, a bill and a
 * row of a bank statement.
 */

/** Settings key prefix of the payee chosen for a seller (by OIB or cleaned name, see sellerKeys). */
export const LEARNED = "receipt_payee:";

export interface KnownPayee {
  id: string;
  name: string;
  usage: number;
}

/** Payees that are not hidden, with the number of their transactions. */
export const loadPayees = (db: Db): Promise<KnownPayee[]> => db.select<KnownPayee>(
  `SELECT p.id, p.name, count(t.id) AS usage FROM payee p LEFT JOIN txn t ON t.payee_id = p.id
    WHERE p.hidden = 0 GROUP BY p.id`);

export interface FoundPayee {
  found: KnownPayee | null;
  /**
   * What found it: chosen for this seller before ("learned"), the AI, its name, or that it is
   * the payee used for this kind of shop ("kind").
   */
  via?: "learned" | "ai" | "name" | "kind";
  /** The kind of shop the name tells, and the category it goes to. */
  shop: ShopKind | null;
  shopCategory: string | null;
}

/** The payee for a seller: chosen for it before, else by the AI, else by its name, else kept for its kind of shop. */
export async function findPayee(db: Db, payees: readonly KnownPayee[], seller: {
  /** See sellerKeys. */
  keys: readonly string[];
  lines: readonly string[];
  merchant: string | null;
  today: IsoDate;
  aiPayeeId?: string | null;
}): Promise<FoundPayee> {
  const byId = new Map(payees.map((p) => [p.id, p]));
  let found: KnownPayee | null = null;
  let via: FoundPayee["via"];
  for (const key of seller.keys) {
    const [learned] = await db.select<{ value: string | null }>("SELECT value FROM setting WHERE key = ?", [LEARNED + key]);
    found = (learned?.value && byId.get(learned.value)) || null;
    if (found) {
      via = "learned";
      break;
    }
  }
  if (!found && seller.aiPayeeId && (found = byId.get(seller.aiPayeeId) ?? null)) via = "ai";
  if (!found && (found = matchPayee(seller.lines, payees))) via = "name";
  const shop = shopKind(seller.lines, seller.merchant);
  const shopCategory = shop ? await categoryForShop(db, shop) : null;
  if (!found && shop) {
    // A catch-all payee named for the kind ("Prehrana", "Gorivo"), else the one that takes most
    // of the kind's category ("Benzinska pumpa" for Gasoline).
    const words = SHOP_KINDS[shop].payee;
    found = payees.filter((p) => [...plainWords(p.name)].some((w) => words.includes(w)))
      .sort((a, b) => b.usage - a.usage)[0] ?? null;
    if (!found && shopCategory) found = byId.get((await dominantPayee(db, shopCategory, seller.today)) ?? "") ?? null;
    if (found) via = "kind";
  }
  return { found, via, shop, shopCategory };
}

/**
 * The most frequent category among a payee's last 20 payments (`sign` −1) or deposits (1), a split
 * counting as one: then the lines of the last split, the largest one taking the difference to `amount`.
 */
export async function usualCategory(
  db: Db, payeeId: string, sign: 1 | -1, amount: Cents,
): Promise<{ categoryId: string | null; splits: SplitInput[] }> {
  const recent = await db.select<{ id: string; category_id: string | null; split: number }>(
    `SELECT t.id, t.category_id, EXISTS (SELECT 1 FROM txn_split s WHERE s.transaction_id = t.id) AS split
       FROM txn t WHERE t.payee_id = ? AND t.transfer_account_id IS NULL AND t.amount * ? > 0
      ORDER BY t.date DESC, t.seq DESC LIMIT 20`, [payeeId, sign]);
  const counts = new Map<string, { n: number; txnId: string }>();
  for (const t of recent) {
    const key = t.split ? "split" : t.category_id;
    if (!key) continue;
    const c = counts.get(key) ?? { n: 0, txnId: t.id };
    c.n++;
    counts.set(key, c);
  }
  const top = [...counts.entries()].sort((a, b) => b[1].n - a[1].n)[0];
  if (!top) return { categoryId: null, splits: [] };
  if (top[0] !== "split") return { categoryId: top[0], splits: [] };
  const last = await getTransaction(db, top[1].txnId);
  const adjusted = last && amount ? adjustSplits(last.splits, amount) : null;
  return { categoryId: null, splits: adjusted?.map((s) => ({ categoryId: s.categoryId, amount: s.amount, memo: s.memo })) ?? [] };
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
