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

const LINES = `
  WITH lines AS (
    SELECT t.id AS txn_id, t.date, t.amount, t.category_id, t.payee_id
      FROM txn t WHERE t.category_id IS NOT NULL
    UNION ALL
    SELECT t.id, t.date, s.amount, s.category_id, coalesce(s.payee_id, t.payee_id)
      FROM txn_split s JOIN txn t ON t.id = s.transaction_id WHERE s.category_id IS NOT NULL
  ), cl AS (
    SELECT l.*, c.kind, c.name AS cat_name,
           CASE WHEN p.parent_id IS NULL THEN c.id ELSE p.id END AS top_id,
           CASE WHEN p.parent_id IS NULL THEN c.name ELSE p.name END AS top_name,
           CASE WHEN p.parent_id IS NULL THEN 1 ELSE 2 END AS depth
      FROM lines l
      JOIN category c ON c.id = l.category_id
      JOIN category p ON p.id = c.parent_id
  )`;

function where(f: AnalyticsFilter): { sql: string; params: SqlValue[] } {
  const parts = ["kind = ?", "date >= ?", "date <= ?"];
  const params: SqlValue[] = [f.kind, f.from, f.to];
  if (f.categoryId) {
    parts.push("(category_id = ? OR top_id = ?)");
    params.push(f.categoryId, f.categoryId);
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
 *  - by "category": top-level categories, or — when filtering on a top-level category — its
 *    subcategories (amounts booked on the category itself appear under its own name);
 *  - by "payee": payees ("(bez primatelja)" for none).
 * Sorted by value, largest first.
 */
export async function analyticsBreakdown(
  db: Db, f: AnalyticsFilter, by: "category" | "payee", per: "day" | "month" = "month",
): Promise<BreakdownRow[]> {
  const w = where(f);
  const [key, label] = by === "payee"
    ? ["cl.payee_id", "coalesce(pay.name, '(bez primatelja)')"]
    : f.categoryId
      ? ["cl.category_id", "CASE WHEN cl.depth = 1 THEN cl.cat_name || ' (izravno)' ELSE cl.cat_name END"]
      : ["cl.top_id", "cl.top_name"];
  const rows = await db.select<{ id: string | null; name: string; period: string; value: number; count: number }>(
    `${LINES}
     SELECT ${key} AS id, ${label} AS name, substr(cl.date, 1, ${PERIOD[per]}) AS period,
            ${sign(f)} * sum(cl.amount) AS value, count(DISTINCT cl.txn_id) AS count
       FROM cl LEFT JOIN payee pay ON pay.id = cl.payee_id
      WHERE ${w.sql.replace(/\b(kind|date|category_id|top_id|payee_id)\b/g, "cl.$1")}
      GROUP BY ${key}, period`,
    w.params);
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
            CASE WHEN cl.depth = 1 THEN cl.cat_name ELSE cl.top_name || ' : ' || cl.cat_name END AS category,
            t.memo, ${sign(f)} * cl.amount AS value
       FROM cl JOIN txn t ON t.id = cl.txn_id JOIN account a ON a.id = t.account_id
       LEFT JOIN payee pay ON pay.id = cl.payee_id
      WHERE ${w.sql.replace(/\b(kind|date|category_id|top_id|payee_id)\b/g, "cl.$1")}
      ORDER BY cl.date DESC, t.seq DESC LIMIT ${Math.max(1, Math.floor(limit))}`,
    w.params);
}

/** First and last date with categorized data (for year pickers). */
export async function analyticsRange(db: Db): Promise<{ first: IsoDate | null; last: IsoDate | null }> {
  const [r] = await db.select<{ first: string | null; last: string | null }>(
    `${LINES} SELECT min(date) AS first, max(date) AS last FROM cl`);
  return r ?? { first: null, last: null };
}
