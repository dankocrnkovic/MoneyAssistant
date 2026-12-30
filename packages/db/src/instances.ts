import { dueDatesUntil, nextDue, type Cents, type Frequency, type IsoDate } from "@money/core";
import type { Db, Statement } from "./driver.ts";
import { resolvePayee, validateTransaction, type SplitInput, type TransactionInput } from "./write.ts";
import { CATEGORY_PARENTS, CATEGORY_PATH } from "./categoryTree.ts";

/**
 * Changes to a single instance of a recurring item ("this occurrence only"): a different date,
 * amount, payee, category, split or memo, e.g. from a bill that arrived for a coming month.
 * The series' template stays as it is. An override replaces the template for its instance
 * wherever that instance shows up (Upcoming, cash flow forecast, entering, auto-entry) and is
 * removed once the instance is entered or skipped.
 */
export const INSTANCE_SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS recurring_instance (
     recurring_id TEXT NOT NULL REFERENCES recurring(id) ON DELETE CASCADE,
     instance     INTEGER NOT NULL,
     date         TEXT NOT NULL,
     amount       INTEGER NOT NULL,
     data_json    TEXT NOT NULL,
     PRIMARY KEY (recurring_id, instance)
   )`,
];

/** What an override holds besides date and amount. */
interface OverrideData {
  payeeId: string | null;
  categoryId: string | null;
  transferAccountId: string | null;
  memo: string | null;
  number: string | null;
  splits: SplitInput[];
}

export interface InstanceOverride extends OverrideData {
  recurringId: string;
  instance: number;
  date: IsoDate;
  amount: Cents;
}

const parse = (r: { recurring_id: string; instance: number; date: string; amount: number; data_json: string }): InstanceOverride => {
  const d = JSON.parse(r.data_json) as Partial<OverrideData>;
  return {
    recurringId: r.recurring_id, instance: r.instance, date: r.date, amount: r.amount,
    payeeId: d.payeeId ?? null, categoryId: d.categoryId ?? null, transferAccountId: d.transferAccountId ?? null,
    memo: d.memo ?? null, number: d.number ?? null, splits: d.splits ?? [],
  };
};

export async function getInstanceOverride(db: Db, recurringId: string, instance: number): Promise<InstanceOverride | null> {
  const [r] = await db.select<{ recurring_id: string; instance: number; date: string; amount: number; data_json: string }>(
    "SELECT * FROM recurring_instance WHERE recurring_id = ? AND instance = ?", [recurringId, instance]);
  return r ? parse(r) : null;
}

/** All overrides, keyed "recurringId:instance". */
export async function loadInstanceOverrides(db: Db): Promise<Map<string, InstanceOverride>> {
  const rows = await db.select<{ recurring_id: string; instance: number; date: string; amount: number; data_json: string }>(
    "SELECT * FROM recurring_instance");
  return new Map(rows.map((r) => [`${r.recurring_id}:${r.instance}`, parse(r)]));
}

/**
 * Saves the transaction an instance will enter (date, amount, payee, category or split, memo).
 * Only instances still to come can be changed.
 */
export async function saveInstanceOverride(db: Db, recurringId: string, instance: number, t: TransactionInput): Promise<void> {
  const errors = validateTransaction(t);
  if (errors.length) throw new Error(errors.join(" "));
  const [r] = await db.select<{
    frequency: Frequency; interval: number; anchor_date: string; anchor_instance: number; next_instance: number;
    end_date: string | null; max_count: number | null;
  }>("SELECT frequency, interval, anchor_date, anchor_instance, next_instance, end_date, max_count FROM recurring WHERE id = ?",
    [recurringId]);
  if (!r) throw new Error("Ponavljajuća stavka ne postoji.");
  if (instance < r.next_instance) throw new Error("Ova pojava je već unesena ili preskočena.");
  const scheduled = nextDue({
    frequency: r.frequency, interval: r.interval, anchorDate: r.anchor_date, anchorInstance: r.anchor_instance,
    nextInstance: instance, endDate: r.end_date, maxCount: r.max_count,
  });
  if (!scheduled) throw new Error("Te pojave nema u rasporedu.");
  const stmts: Statement[] = [];
  const payeeId = await resolvePayee(db, t, stmts);
  const data: OverrideData = {
    payeeId,
    categoryId: t.transferAccountId || t.splits.length ? null : t.categoryId,
    transferAccountId: t.splits.length ? null : t.transferAccountId,
    memo: t.memo?.trim() || null,
    number: t.number?.trim() || null,
    splits: t.splits,
  };
  stmts.push({
    sql: `INSERT INTO recurring_instance (recurring_id, instance, date, amount, data_json) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (recurring_id, instance) DO UPDATE SET date = excluded.date, amount = excluded.amount,
            data_json = excluded.data_json`,
    params: [recurringId, instance, t.date, t.amount, JSON.stringify(data)],
  });
  await db.batch(stmts);
}

/** Back to the series' template for this instance. */
export async function clearInstanceOverride(db: Db, recurringId: string, instance: number): Promise<void> {
  await db.execute("DELETE FROM recurring_instance WHERE recurring_id = ? AND instance = ?", [recurringId, instance]);
}

// ---------- every instance still to come ----------

export interface UpcomingInstance {
  recurringId: string;
  instance: number;
  /** The date it is due (the override's date when changed). */
  dueDate: IsoDate;
  /** The date the schedule gives it. */
  scheduledDate: IsoDate;
  /** The item's next instance: the one that can be entered or skipped now. */
  isNext: boolean;
  /** Changed for this instance only. */
  overridden: boolean;
  accountId: string;
  account: string;
  payeeId: string | null;
  payee: string | null;
  transferAccountId: string | null;
  /** Category path, "[Account]" for transfers, "(split)" for splits. */
  category: string | null;
  amount: Cents;
  frequency: Frequency;
  interval: number;
  autoEnterDays: number | null;
}

/**
 * Instances of the active recurring items not entered or skipped yet, with any override
 * applied, earliest first. Without `nextOnly`: every instance scheduled up to `until` (overdue
 * ones included). With `nextOnly`: just each item's next instance, however far away.
 */
export async function listUpcomingInstances(
  db: Db, until: IsoDate, options: { nextOnly?: boolean } = {},
): Promise<UpcomingInstance[]> {
  const rows = await db.select<{
    id: string; account_id: string; payee_id: string | null; category_id: string | null; transfer_account_id: string | null;
    amount: number; frequency: Frequency; interval: number; anchor_date: string; anchor_instance: number;
    next_instance: number; end_date: string | null; max_count: number | null; auto_enter_days: number | null; nsplit: number;
  }>(
    `SELECT r.id, r.account_id, r.payee_id, r.category_id, r.transfer_account_id, r.amount, r.frequency, r.interval,
            r.anchor_date, r.anchor_instance, r.next_instance, r.end_date, r.max_count, r.auto_enter_days,
            (SELECT count(*) FROM recurring_split s WHERE s.recurring_id = r.id) AS nsplit
       FROM recurring r WHERE r.finished = 0`);
  const accounts = new Map((await db.select<{ id: string; name: string }>("SELECT id, name FROM account")).map((a) => [a.id, a.name]));
  const payees = new Map((await db.select<{ id: string; name: string }>("SELECT id, name FROM payee")).map((p) => [p.id, p.name]));
  const paths = new Map((await db.select<{ id: string; path: string }>(
    `SELECT c.id, ${CATEGORY_PATH} AS path FROM category c ${CATEGORY_PARENTS}`)).map((c) => [c.id, c.path]));
  const overrides = await loadInstanceOverrides(db);
  const label = (transfer: string | null, split: boolean, category: string | null) =>
    transfer ? `[${accounts.get(transfer) ?? "?"}]` : split ? "(split)" : category ? paths.get(category) ?? null : null;

  const out: UpcomingInstance[] = [];
  for (const r of rows) {
    const rule = {
      frequency: r.frequency, interval: r.interval, anchorDate: r.anchor_date, anchorInstance: r.anchor_instance,
      nextInstance: r.next_instance, endDate: r.end_date, maxCount: r.max_count,
    };
    let dates: IsoDate[];
    if (options.nextOnly) {
      const d = nextDue(rule);
      dates = d ? [d] : [];
    } else {
      dates = dueDatesUntil(rule, until);
    }
    dates.forEach((scheduled, i) => {
      const instance = r.next_instance + i;
      const o = overrides.get(`${r.id}:${instance}`);
      out.push({
        recurringId: r.id, instance, dueDate: o?.date ?? scheduled, scheduledDate: scheduled, isNext: i === 0,
        overridden: !!o, accountId: r.account_id, account: accounts.get(r.account_id) ?? "?",
        payeeId: o ? o.payeeId : r.payee_id,
        payee: (o ? o.payeeId : r.payee_id) ? payees.get((o ? o.payeeId : r.payee_id)!) ?? null : null,
        transferAccountId: o ? o.transferAccountId : r.transfer_account_id,
        category: o
          ? label(o.transferAccountId, o.splits.length > 0, o.categoryId)
          : label(r.transfer_account_id, r.nsplit > 0, r.category_id),
        amount: o?.amount ?? r.amount, frequency: r.frequency, interval: r.interval, autoEnterDays: r.auto_enter_days,
      });
    });
  }
  return out.sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0));
}
