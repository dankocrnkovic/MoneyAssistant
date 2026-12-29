import {
  todayIso,
  withRunningBalance,
  type Cents,
  type Frequency,
  type IsoDate,
} from "@money/core";
import type { Db } from "./driver.ts";
import { getSetting, PORTFOLIO_JOIN, PORTFOLIO_LABEL } from "./portfolio.ts";
import { listUpcomingInstances } from "./instances.ts";
import { CATEGORY_PARENTS, CATEGORY_PATH } from "./categoryTree.ts";

export interface AccountSummary {
  id: string;
  name: string;
  type: string;
  currency: string;
  closed: boolean;
  favorite: boolean;
  /** The account "Transakcije" opens: exactly one while any account is open (see defaultAccountId). */
  isDefault: boolean;
  /** At the end of today: without transactions already entered with a later date. */
  balance: Cents;
  /** With those too, whatever their date. */
  balanceWithFuture: Cents;
  transactionCount: number;
}

/** Setting with the id of the chosen default account. One synced row, so there is never more than one. */
export const DEFAULT_ACCOUNT_KEY = "defaultAccount";

/**
 * The default account: the chosen one while it is open. With none chosen, or the chosen one closed
 * or deleted, the first favourite (from Money), else the first open account; null when none is open.
 */
export function defaultAccountId(
  accounts: readonly { id: string; closed: boolean; favorite: boolean }[], chosen: string | null,
): string | null {
  const open = accounts.filter((a) => !a.closed);
  return (open.find((a) => a.id === chosen) ?? open.find((a) => a.favorite) ?? open[0])?.id ?? null;
}

export async function listAccounts(db: Db, today: IsoDate = todayIso()): Promise<AccountSummary[]> {
  const rows = await db.select<{
    id: string; name: string; type: string; currency: string; closed: number; favorite: number;
    balance: number; future: number; cnt: number;
  }>(
    `SELECT a.id, a.name, a.type, a.currency, a.closed, a.favorite,
            a.opening_balance + coalesce(sum(CASE WHEN t.date <= ? THEN t.amount END), 0) AS balance,
            coalesce(sum(CASE WHEN t.date > ? THEN t.amount END), 0) AS future, count(t.id) AS cnt
       FROM account a LEFT JOIN txn t ON t.account_id = a.id
      GROUP BY a.id
      ORDER BY a.closed, a.sort_order, a.name`,
    [today, today]);
  const accounts = rows.map((r) => ({
    id: r.id, name: r.name, type: r.type, currency: r.currency,
    closed: !!r.closed, favorite: !!r.favorite, balance: r.balance,
    balanceWithFuture: r.balance + r.future, transactionCount: r.cnt,
  }));
  const def = defaultAccountId(accounts, await getSetting(db, DEFAULT_ACCOUNT_KEY));
  return accounts.map((a) => ({ ...a, isDefault: a.id === def }));
}

export interface RegisterSplit {
  amount: Cents;
  category: string | null;
  memo: string | null;
}

export interface RegisterRow {
  id: string;
  date: IsoDate;
  seq: number;
  number: string | null;
  payee: string | null;
  /** Category path, "[Account]" for transfers, "(split)" for splits. */
  category: string | null;
  memo: string | null;
  amount: Cents;
  runningBalance: Cents;
  clearedState: number;
  isTransfer: boolean;
  isSplit: boolean;
  /** Buying, selling, depositing or withdrawing in the portfolio: edited there, not in the register. */
  isPortfolio: boolean;
  splits: RegisterSplit[];
}

/** All transactions of an account in register order with running balance. */
export async function getRegister(db: Db, accountId: string): Promise<RegisterRow[]> {
  const [acct] = await db.select<{ opening_balance: number }>(
    "SELECT opening_balance FROM account WHERE id = ?", [accountId]);
  if (!acct) return [];
  const rows = await db.select<{
    id: string; date: string; seq: number; number: string | null; payee: string | null;
    category: string | null; transfer: string | null; memo: string | null; amount: number;
    cleared_state: number; nsplit: number; portfolio: string | null;
  }>(
    `SELECT t.id, t.date, t.seq, t.number, pay.name AS payee,
            ${CATEGORY_PATH} AS category, ta.name AS transfer, t.memo, t.amount, t.cleared_state,
            (SELECT count(*) FROM txn_split s WHERE s.transaction_id = t.id) AS nsplit,
            ${PORTFOLIO_LABEL} AS portfolio
       FROM txn t ${PORTFOLIO_JOIN}
       LEFT JOIN payee pay ON pay.id = t.payee_id
       LEFT JOIN category c ON c.id = t.category_id
       ${CATEGORY_PARENTS}
       LEFT JOIN account ta ON ta.id = t.transfer_account_id
      WHERE t.account_id = ?
      ORDER BY t.date, t.seq`,
    [accountId],
  );
  const splitRows = await db.select<{ transaction_id: string; amount: number; category: string | null; memo: string | null }>(
    `SELECT s.transaction_id, s.amount, ${CATEGORY_PATH} AS category, s.memo
       FROM txn_split s
       JOIN txn t ON t.id = s.transaction_id
       LEFT JOIN category c ON c.id = s.category_id
       ${CATEGORY_PARENTS}
      WHERE t.account_id = ?
      ORDER BY s.transaction_id, s.line_no`,
    [accountId],
  );
  const splits = new Map<string, RegisterSplit[]>();
  for (const s of splitRows) {
    const list = splits.get(s.transaction_id) ?? [];
    list.push({ amount: s.amount, category: s.category, memo: s.memo });
    splits.set(s.transaction_id, list);
  }
  return withRunningBalance(acct.opening_balance, rows).map((r) => ({
    id: r.id,
    date: r.date,
    seq: r.seq,
    number: r.number,
    payee: r.payee,
    category: r.portfolio ? `Portfelj: ${r.portfolio}` : r.transfer ? `[${r.transfer}]` : r.nsplit > 0 ? "(split)" : r.category,
    memo: r.memo,
    amount: r.amount,
    runningBalance: r.runningBalance,
    clearedState: r.cleared_state,
    isTransfer: r.transfer !== null,
    isSplit: r.nsplit > 0,
    isPortfolio: r.portfolio !== null,
    splits: splits.get(r.id) ?? [],
  }));
}

export interface UpcomingBill {
  id: string;
  dueDate: IsoDate;
  account: string;
  payee: string | null;
  category: string | null;
  amount: Cents;
  frequency: Frequency;
  interval: number;
  autoEnterDays: number | null;
  /** Instance number of the next due occurrence (needed to enter or skip it). */
  instance: number;
}

/** Active recurring items with their next due date (and any change made to that instance), earliest first. */
export async function listUpcoming(db: Db): Promise<UpcomingBill[]> {
  return (await listUpcomingInstances(db, "9999-12-31", { nextOnly: true })).map((i) => ({
    id: i.recurringId, dueDate: i.dueDate, account: i.account, payee: i.payee, category: i.category,
    amount: i.amount, frequency: i.frequency, interval: i.interval, autoEnterDays: i.autoEnterDays, instance: i.instance,
  }));
}

export interface DueInstance {
  recurringId: string;
  dueDate: IsoDate;
  amount: Cents;
}

/**
 * Every instance of the active recurring items that is not entered or skipped yet, due up to
 * and including `until` (overdue ones too), earliest first. A weekly item contributes each week.
 */
export async function listDueInstances(db: Db, until: IsoDate): Promise<DueInstance[]> {
  return (await listUpcomingInstances(db, until))
    .filter((i) => i.dueDate <= until)
    .map((i) => ({ recurringId: i.recurringId, dueDate: i.dueDate, amount: i.amount }));
}

export interface RecentTransaction {
  id: string;
  accountId: string;
  account: string;
  date: IsoDate;
  payee: string | null;
  /** Category path, "[Account]" for transfers, "(split)" for splits. */
  category: string | null;
  amount: Cents;
}

/** The latest transactions over all accounts up to `today` (future-dated ones are left out). */
export async function recentTransactions(db: Db, today: IsoDate, limit = 10): Promise<RecentTransaction[]> {
  const rows = await db.select<{
    id: string; account_id: string; account: string; date: string; payee: string | null; category: string | null;
    transfer: string | null; amount: number; nsplit: number; portfolio: string | null;
  }>(
    `SELECT t.id, t.account_id, a.name AS account, t.date, pay.name AS payee, ${CATEGORY_PATH} AS category,
            ta.name AS transfer, t.amount,
            (SELECT count(*) FROM txn_split s WHERE s.transaction_id = t.id) AS nsplit,
            ${PORTFOLIO_LABEL} AS portfolio
       FROM txn t ${PORTFOLIO_JOIN}
       JOIN account a ON a.id = t.account_id
       LEFT JOIN payee pay ON pay.id = t.payee_id
       LEFT JOIN category c ON c.id = t.category_id
       ${CATEGORY_PARENTS}
       LEFT JOIN account ta ON ta.id = t.transfer_account_id
      WHERE t.date <= ?
      ORDER BY t.date DESC, t.seq DESC
      LIMIT ?`,
    [today, limit],
  );
  return rows.map((r) => ({
    id: r.id, accountId: r.account_id, account: r.account, date: r.date, payee: r.payee,
    category: r.portfolio ? `Portfelj: ${r.portfolio}` : r.transfer ? `[${r.transfer}]` : r.nsplit > 0 ? "(split)" : r.category,
    amount: r.amount,
  }));
}
