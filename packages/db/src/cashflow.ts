import { addDays, addMonths, dueDatesUntil, type Cents, type Frequency, type IsoDate } from "@money/core";
import type { Db } from "./driver.ts";
import { PORTFOLIO_JOIN, PORTFOLIO_LABEL } from "./portfolio.ts";
import { loadInstanceOverrides } from "./instances.ts";

export interface ForecastOptions {
  /** Accounts whose combined balance is forecast. */
  accountIds: string[];
  today: IsoDate;
  /** Last day of the forecast (inclusive). */
  until: IsoDate;
  /** Count overdue instances as due today (as Money does). */
  includeOverdue: boolean;
  /** Months of history used to estimate spending and income that is not scheduled; 0 = none. */
  trendMonths: number;
}

export type ForecastSource = "entered" | "scheduled" | "estimate";

export interface ForecastItem {
  key: string;
  /** Day the item affects the forecast (overdue instances: today). */
  date: IsoDate;
  /** Original due date (differs from `date` when overdue). */
  dueDate: IsoDate;
  /** entered = already in the register with a future date; scheduled = recurring instance; estimate = from past months. */
  source: ForecastSource;
  recurringId: string | null;
  instance: number | null;
  /** The item's next instance: the one that can be entered or skipped now. */
  isNext: boolean;
  overdue: boolean;
  accountId: string;
  account: string;
  payee: string | null;
  category: string | null;
  amount: Cents;
  /** Combined balance of the selected accounts after this item. */
  balance: Cents;
  /** Estimates: the categories they are made of, largest first. */
  details?: { category: string; amount: Cents }[];
}

export interface MonthFlow {
  /** "YYYY-MM" */
  month: string;
  inflow: Cents;
  outflow: Cents;
  /** Balance at the end of the month (or of the forecast, for the last month). */
  endBalance: Cents;
}

export interface CashFlowForecast {
  startBalance: Cents;
  endBalance: Cents;
  lowest: { date: IsoDate; balance: Cents };
  items: ForecastItem[];
  months: MonthFlow[];
  /** Balance at the end of every day from today to `until` (index 0 = today). */
  daily: Cents[];
}

const CATEGORY_PATH = `CASE WHEN p.id IS NULL OR p.parent_id IS NULL THEN c.name ELSE p.name || ' : ' || c.name END`;
const SOURCE_ORDER: Record<ForecastSource, number> = { entered: 0, scheduled: 1, estimate: 2 };
const firstOfMonth = (d: IsoDate): IsoDate => `${d.slice(0, 7)}-01`;

/**
 * Cash flow forecast for a set of accounts, like Money's "Cash Flow Forecast": today's balance,
 * then transactions already entered with a future date, every scheduled instance of the active
 * recurring items, and optionally an estimate of unscheduled income and spending from the average
 * of past months (one amount on the first of each month, the current month pro rata today).
 * Transfers between two selected accounts do not change the combined balance and are left out.
 */
export async function cashFlowForecast(db: Db, o: ForecastOptions): Promise<CashFlowForecast> {
  const selected = new Set(o.accountIds);
  const ids = [...selected];
  const marks = ids.map(() => "?").join(",") || "NULL";
  const accounts = new Map((await db.select<{ id: string; name: string }>("SELECT id, name FROM account"))
    .map((a) => [a.id, a.name]));

  const [{ start }] = await db.select<{ start: number }>(
    `SELECT coalesce((SELECT sum(opening_balance) FROM account WHERE id IN (${marks})), 0)
          + coalesce((SELECT sum(amount) FROM txn WHERE account_id IN (${marks}) AND date <= ?), 0) AS start`,
    [...ids, ...ids, o.today]);

  const items: Omit<ForecastItem, "balance">[] = [];

  // Transactions already entered with a future date.
  const entered = await db.select<{
    id: string; account_id: string; date: string; amount: number; payee: string | null; category: string | null;
    transfer_account_id: string | null; nsplit: number;
  }>(
    `SELECT t.id, t.account_id, t.date, t.amount, pay.name AS payee,
            coalesce('Portfelj: ' || ${PORTFOLIO_LABEL}, ${CATEGORY_PATH}) AS category,
            t.transfer_account_id, (SELECT count(*) FROM txn_split s WHERE s.transaction_id = t.id) AS nsplit
       FROM txn t ${PORTFOLIO_JOIN}
       LEFT JOIN payee pay ON pay.id = t.payee_id
       LEFT JOIN category c ON c.id = t.category_id
       LEFT JOIN category p ON p.id = c.parent_id
      WHERE t.account_id IN (${marks}) AND t.date > ? AND t.date <= ?`,
    [...ids, o.today, o.until]);
  for (const t of entered) {
    if (t.transfer_account_id && selected.has(t.transfer_account_id)) continue;
    items.push({
      key: `t:${t.id}`, date: t.date, dueDate: t.date, source: "entered", recurringId: null, instance: null,
      isNext: false, overdue: false, accountId: t.account_id, account: accounts.get(t.account_id) ?? "?",
      payee: t.payee,
      category: t.transfer_account_id ? `[${accounts.get(t.transfer_account_id) ?? "?"}]` : t.nsplit ? "(split)" : t.category,
      amount: t.amount,
    });
  }

  // Scheduled instances of active recurring items.
  const recurring = await db.select<{
    id: string; account_id: string; transfer_account_id: string | null; amount: number; payee: string | null;
    category: string | null; nsplit: number; frequency: Frequency; interval: number; anchor_date: string;
    anchor_instance: number; next_instance: number; end_date: string | null; max_count: number | null;
  }>(
    `SELECT r.id, r.account_id, r.transfer_account_id, r.amount, pay.name AS payee, ${CATEGORY_PATH} AS category,
            (SELECT count(*) FROM recurring_split s WHERE s.recurring_id = r.id) AS nsplit,
            r.frequency, r.interval, r.anchor_date, r.anchor_instance, r.next_instance, r.end_date, r.max_count
       FROM recurring r
       LEFT JOIN payee pay ON pay.id = r.payee_id
       LEFT JOIN category c ON c.id = r.category_id
       LEFT JOIN category p ON p.id = c.parent_id
      WHERE r.finished = 0 AND (r.account_id IN (${marks}) OR r.transfer_account_id IN (${marks}))`,
    [...ids, ...ids]);
  const overrides = await loadInstanceOverrides(db);
  const payeeNames = new Map((await db.select<{ id: string; name: string }>("SELECT id, name FROM payee")).map((p) => [p.id, p.name]));
  const categoryPaths = new Map((await db.select<{ id: string; path: string }>(
    `SELECT c.id, ${CATEGORY_PATH} AS path FROM category c LEFT JOIN category p ON p.id = c.parent_id`)).map((c) => [c.id, c.path]));
  for (const r of recurring) {
    const mine = selected.has(r.account_id);
    const other = r.transfer_account_id;
    if (mine && other && selected.has(other)) continue;
    const accountId = mine ? r.account_id : other!;
    const counterpart = mine ? other : r.account_id;
    const dates = dueDatesUntil({
      frequency: r.frequency, interval: r.interval, anchorDate: r.anchor_date, anchorInstance: r.anchor_instance,
      nextInstance: r.next_instance, endDate: r.end_date, maxCount: r.max_count,
    }, o.until);
    dates.forEach((scheduled, i) => {
      // A change made to this instance only replaces the template (date, amount, payee, category).
      const ov = overrides.get(`${r.id}:${r.next_instance + i}`);
      const due = ov?.date ?? scheduled;
      if (due > o.until) return;
      const overdue = due < o.today;
      if (overdue && !o.includeOverdue) return;
      const amount = ov?.amount ?? r.amount;
      items.push({
        key: `r:${r.id}:${r.next_instance + i}:${accountId}`, date: overdue ? o.today : due, dueDate: due,
        source: "scheduled", recurringId: r.id, instance: r.next_instance + i, isNext: i === 0, overdue,
        accountId, account: accounts.get(accountId) ?? "?",
        payee: ov ? (ov.payeeId ? payeeNames.get(ov.payeeId) ?? null : null) : r.payee,
        category: counterpart ? `[${accounts.get(counterpart) ?? "?"}]`
          : ov ? (ov.splits.length ? "(split)" : ov.categoryId ? categoryPaths.get(ov.categoryId) ?? null : null)
          : r.nsplit ? "(split)" : r.category,
        amount: mine ? amount : -amount,
      });
    });
  }

  if (o.trendMonths > 0) items.push(...(await estimates(db, o, ids, marks, accounts)));

  items.sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source] || b.amount - a.amount);

  let balance = start;
  let lowest = { date: o.today, balance: start };
  const withBalance: ForecastItem[] = items.map((it) => {
    balance += it.amount;
    if (balance < lowest.balance) lowest = { date: it.date, balance };
    return { ...it, balance };
  });

  // Day-end balances and per-month flows.
  const daily: Cents[] = [];
  const months: MonthFlow[] = [];
  let bal = start;
  let k = 0;
  for (let d = o.today; d <= o.until; d = addDays(d, 1)) {
    const ym = d.slice(0, 7);
    if (!months.length || months[months.length - 1].month !== ym) months.push({ month: ym, inflow: 0, outflow: 0, endBalance: bal });
    const m = months[months.length - 1];
    while (k < withBalance.length && withBalance[k].date === d) {
      const a = withBalance[k++].amount;
      if (a > 0) m.inflow += a;
      else m.outflow += a;
      bal += a;
    }
    m.endBalance = bal;
    daily.push(bal);
  }
  return { startBalance: start, endBalance: bal, lowest, items: withBalance, months, daily };
}

/** Monthly averages of unscheduled income and spending per account (see cashFlowForecast). */
async function estimates(
  db: Db, o: ForecastOptions, ids: string[], marks: string, accounts: Map<string, string>,
): Promise<Omit<ForecastItem, "balance">[]> {
  const thisMonth = firstOfMonth(o.today);
  const from = addMonths(thisMonth, -o.trendMonths);
  // Categories paid through recurring items are already in the forecast.
  const rows = await db.select<{ account_id: string; kind: "income" | "expense"; category: string; amount: number }>(
    `WITH lines AS (
        SELECT t.account_id, t.category_id, t.amount FROM txn t
         WHERE t.category_id IS NOT NULL AND t.date >= ? AND t.date < ?
           AND t.recurring_id IS NULL AND t.transfer_account_id IS NULL AND t.account_id IN (${marks})
        UNION ALL
        SELECT t.account_id, s.category_id, s.amount FROM txn_split s JOIN txn t ON t.id = s.transaction_id
         WHERE s.category_id IS NOT NULL AND t.date >= ? AND t.date < ?
           AND t.recurring_id IS NULL AND t.account_id IN (${marks})),
      scheduled AS (
        SELECT category_id FROM recurring WHERE finished = 0 AND category_id IS NOT NULL
        UNION SELECT s.category_id FROM recurring_split s JOIN recurring r ON r.id = s.recurring_id
         WHERE r.finished = 0 AND s.category_id IS NOT NULL)
     SELECT l.account_id, c.kind, ${CATEGORY_PATH} AS category, sum(l.amount) AS amount
       FROM lines l
       JOIN category c ON c.id = l.category_id
       LEFT JOIN category p ON p.id = c.parent_id
      WHERE l.category_id NOT IN (SELECT category_id FROM scheduled)
      GROUP BY l.account_id, c.kind, l.category_id`,
    [from, thisMonth, ...ids, from, thisMonth, ...ids]);

  const groups = new Map<string, { accountId: string; kind: "income" | "expense"; total: number; details: { category: string; amount: number }[] }>();
  for (const r of rows) {
    const key = `${r.account_id}|${r.kind}`;
    const g = groups.get(key) ?? { accountId: r.account_id, kind: r.kind, total: 0, details: [] };
    g.total += r.amount;
    g.details.push({ category: r.category, amount: Math.round(r.amount / o.trendMonths) });
    groups.set(key, g);
  }

  const out: Omit<ForecastItem, "balance">[] = [];
  const [y, m, d] = o.today.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const restOfMonth = (days - d) / days;
  for (const g of groups.values()) {
    const monthly = Math.round(g.total / o.trendMonths);
    // An expense estimate never turns into income (refunds) and vice versa.
    if (g.kind === "expense" ? monthly >= 0 : monthly <= 0) continue;
    const details = g.details.filter((x) => x.amount !== 0).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
    const push = (date: IsoDate, amount: number, label: string) => {
      if (!amount) return;
      out.push({
        key: `e:${g.accountId}:${g.kind}:${date}`, date, dueDate: date, source: "estimate", recurringId: null, instance: null,
        isNext: false, overdue: false, accountId: g.accountId, account: accounts.get(g.accountId) ?? "?",
        payee: g.kind === "expense" ? "Procjena: ostali rashodi" : "Procjena: ostali prihodi",
        category: label, amount, details,
      });
    };
    push(o.today, Math.round(monthly * restOfMonth), `prosjek ${o.trendMonths} mj., ostatak mjeseca`);
    for (let first = addMonths(thisMonth, 1); first <= o.until; first = addMonths(first, 1)) {
      push(first, monthly, `prosjek ${o.trendMonths} mj.`);
    }
  }
  return out;
}

export interface HistoryEvent {
  date: IsoDate;
  label: string;
  amount: Cents;
}

export interface BalanceHistory {
  from: IsoDate;
  /** Balance at the end of the day before `from`. */
  startBalance: Cents;
  /** Balance at the end of every day from `from` to `today` (inclusive). */
  daily: Cents[];
  /** Actual inflow/outflow per month (the first and last month partial). */
  months: MonthFlow[];
  /** Transactions per day for the chart tooltip, oldest first. */
  events: HistoryEvent[];
}

/**
 * Actual balance of a set of accounts from `from` to `today`. Inflow and outflow leave out
 * transfers between the selected accounts (they cancel out in the combined balance).
 */
export async function balanceHistory(db: Db, accountIds: string[], from: IsoDate, today: IsoDate): Promise<BalanceHistory> {
  const ids = [...new Set(accountIds)];
  const marks = ids.map(() => "?").join(",") || "NULL";
  const [{ start }] = await db.select<{ start: number }>(
    `SELECT coalesce((SELECT sum(opening_balance) FROM account WHERE id IN (${marks})), 0)
          + coalesce((SELECT sum(amount) FROM txn WHERE account_id IN (${marks}) AND date < ?), 0) AS start`,
    [...ids, ...ids, from]);
  const rows = await db.select<{
    date: string; amount: number; payee: string | null; category: string | null; transfer_account_id: string | null;
  }>(
    `SELECT t.date, t.amount, pay.name AS payee,
            coalesce('Portfelj: ' || ${PORTFOLIO_LABEL}, ${CATEGORY_PATH}) AS category, t.transfer_account_id
       FROM txn t ${PORTFOLIO_JOIN}
       LEFT JOIN payee pay ON pay.id = t.payee_id
       LEFT JOIN category c ON c.id = t.category_id
       LEFT JOIN category p ON p.id = c.parent_id
      WHERE t.account_id IN (${marks}) AND t.date >= ? AND t.date <= ?
      ORDER BY t.date, t.seq`,
    [...ids, from, today]);
  const selected = new Set(ids);

  const daily: Cents[] = [];
  const months: MonthFlow[] = [];
  const events: HistoryEvent[] = [];
  let bal = start;
  let k = 0;
  for (let d = from; d <= today; d = addDays(d, 1)) {
    const ym = d.slice(0, 7);
    if (!months.length || months[months.length - 1].month !== ym) months.push({ month: ym, inflow: 0, outflow: 0, endBalance: bal });
    const m = months[months.length - 1];
    while (k < rows.length && rows[k].date === d) {
      const r = rows[k++];
      bal += r.amount;
      if (r.transfer_account_id && selected.has(r.transfer_account_id)) continue;
      if (r.amount > 0) m.inflow += r.amount;
      else m.outflow += r.amount;
      events.push({ date: d, label: r.payee ?? r.category ?? "—", amount: r.amount });
    }
    m.endBalance = bal;
    daily.push(bal);
  }
  return { from, startBalance: start, daily, months, events };
}
