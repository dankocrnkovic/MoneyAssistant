import type { IsoDate } from "@money/core";
import type { Db, SqlValue } from "./driver.ts";

/**
 * Analytics over categorized money: every non-split transaction with a category plus every
 * split line (never the split parent, never transfers). Lines on the INCOME/EXPENSE roots
 * themselves (investment movements) are left out.
 *
 * Values are oriented so that the chosen kind is positive: spending for "expense",
 * earnings for "income" (refunds therefore reduce spending).
 */
export type AnalyticsKind = "expense" | "income";

export interface AnalyticsFilter {
  kind: AnalyticsKind;
  /** Inclusive range of ISO dates. */
  from: IsoDate;
  to: IsoDate;
  /** A top-level category includes its subcategories. */
  categoryId?: string | null;
  payeeId?: string | null;
}

/**
 * Every line with its category and the categories above it: l1 is the top-level one, l2 and l3
 * those below it, down to the line's own (NULL below that).
 */
const LINES = `
  WITH RECURSIVE cat(id, path, l1, l2, l3) AS (
    SELECT c.id, c.name, c.id, NULL, NULL FROM category c JOIN category r ON r.id = c.parent_id WHERE r.parent_id IS NULL
    UNION ALL
    SELECT c.id, cat.path || ' : ' || c.name, cat.l1, coalesce(cat.l2, c.id),
           CASE WHEN cat.l2 IS NOT NULL THEN coalesce(cat.l3, c.id) END
      FROM category c JOIN cat ON c.parent_id = cat.id
  ), lines AS (
    SELECT t.id AS txn_id, t.date, t.amount, t.category_id, t.payee_id
      FROM txn t WHERE t.category_id IS NOT NULL
    UNION ALL
    SELECT t.id, t.date, s.amount, s.category_id, coalesce(s.payee_id, t.payee_id)
      FROM txn_split s JOIN txn t ON t.id = s.transaction_id WHERE s.category_id IS NOT NULL
  ), cl AS (
    SELECT l.*, c.kind, cat.path, cat.l1, cat.l2, cat.l3
      FROM lines l
      JOIN category c ON c.id = l.category_id
      JOIN cat ON cat.id = l.category_id
  )`;

function where(f: AnalyticsFilter): { sql: string; params: SqlValue[] } {
  const parts = ["kind = ?", "date >= ?", "date <= ?"];
  const params: SqlValue[] = [f.kind, f.from, f.to];
  if (f.categoryId) {
    parts.push("? IN (l1, l2, l3)");
    params.push(f.categoryId);
  }
  if (f.payeeId) {
    parts.push("payee_id = ?");
    params.push(f.payeeId);
  }
  return { sql: parts.join(" AND "), params };
}

const sign = (f: AnalyticsFilter) => (f.kind === "expense" ? -1 : 1);

export interface PeriodValue {
  /** "YYYY-MM-DD", "YYYY-MM" or "YYYY". */
  period: string;
  value: number;
  count: number;
}

/** Length of the date prefix that names a period. */
const PERIOD = { day: 10, month: 7, year: 4 } as const;

/** Totals per day, month or year (only periods with data are returned). */
export async function analyticsSeries(db: Db, f: AnalyticsFilter, by: "day" | "month" | "year"): Promise<PeriodValue[]> {
  const w = where(f);
  const len = PERIOD[by];
  return db.select<PeriodValue>(
    `${LINES}
     SELECT substr(date, 1, ${len}) AS period, ${sign(f)} * sum(amount) AS value, count(DISTINCT txn_id) AS count
       FROM cl WHERE ${w.sql} GROUP BY period ORDER BY period`,
    w.params);
}

export interface BreakdownRow {
  id: string | null;
  name: string;
  value: number;
  count: number;
  /** Values per month (or per day, as asked) within the filter range, for sparklines. */
  periods: Record<string, number>;
}

/**
 * Breakdown of the filtered amounts:
 *  - by "category": top-level categories, or - when filtering on a category - the ones directly
 *    below it, each with everything below that (amounts booked on the category itself appear
 *    under its own name);
 *  - by "payee": payees ("(bez primatelja)" for none).
 * Sorted by value, largest first.
 */
export async function analyticsBreakdown(
  db: Db, f: AnalyticsFilter, by: "category" | "payee", per: "day" | "month" = "month",
): Promise<BreakdownRow[]> {
  const w = where(f);
  const direct = by === "category" ? f.categoryId ?? null : null;
  const key = by === "payee" ? "payee_id"
    : direct ? "CASE ? WHEN l1 THEN coalesce(l2, l1) WHEN l2 THEN coalesce(l3, l2) ELSE l3 END" : "l1";
  const rows = await db.select<{ id: string | null; name: string; period: string; value: number; count: number }>(
    `${LINES}
     SELECT x.k AS id, ${by === "payee" ? "coalesce(n.name, '(bez primatelja)')" : direct ? "n.name || CASE WHEN x.k = ? THEN ' (izravno)' ELSE '' END" : "n.name"} AS name,
            x.period, ${sign(f)} * sum(x.amount) AS value, count(DISTINCT x.txn_id) AS count
       FROM (SELECT ${key} AS k, substr(date, 1, ${PERIOD[per]}) AS period, amount, txn_id FROM cl WHERE ${w.sql}) x
       LEFT JOIN ${by === "payee" ? "payee" : "category"} n ON n.id = x.k
      GROUP BY x.k, x.period`,
    [...(direct ? [direct, direct] : []), ...w.params]);
  const byId = new Map<string, BreakdownRow>();
  for (const r of rows) {
    const k = r.id ?? "";
    let b = byId.get(k);
    if (!b) byId.set(k, (b = { id: r.id, name: r.name, value: 0, count: 0, periods: {} }));
    b.value += r.value;
    b.count += r.count;
    b.periods[r.period] = (b.periods[r.period] ?? 0) + r.value;
  }
  return [...byId.values()].sort((a, b) => b.value - a.value);
}

export interface AnalyticsTransaction {
  id: string;
  date: IsoDate;
  account: string;
  payee: string | null;
  category: string;
  memo: string | null;
  /** Oriented like the other analytics values. */
  value: number;
}

/** The individual lines behind the filter, newest first. */
export async function analyticsTransactions(db: Db, f: AnalyticsFilter, limit = 300): Promise<AnalyticsTransaction[]> {
  const w = where(f);
  return db.select<AnalyticsTransaction>(
    `${LINES}
     SELECT cl.txn_id AS id, cl.date, a.name AS account, pay.name AS payee,
            cl.path AS category,
            t.memo, ${sign(f)} * cl.amount AS value
       FROM cl JOIN txn t ON t.id = cl.txn_id JOIN account a ON a.id = t.account_id
       LEFT JOIN payee pay ON pay.id = cl.payee_id
      WHERE ${w.sql.replace(/\b(kind|date|payee_id|l[123])\b/g, "cl.$1")}
      ORDER BY cl.date DESC, t.seq DESC LIMIT ${Math.max(1, Math.floor(limit))}`,
    w.params);
}

/** First and last date with categorized data (for year pickers). */
export async function analyticsRange(db: Db): Promise<{ first: IsoDate | null; last: IsoDate | null }> {
  const [r] = await db.select<{ first: string | null; last: string | null }>(
    `${LINES} SELECT min(date) AS first, max(date) AS last FROM cl`);
  return r ?? { first: null, last: null };
}
