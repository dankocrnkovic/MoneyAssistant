import {
  addDays, isValidDate, nextDue, occurrenceDate, type Cents, type Frequency, type IsoDate,
} from "@money/core";
import type { Db, Statement } from "./driver.ts";
import { getInstanceOverride } from "./instances.ts";
import {
  advanceRecurring, newId, resolvePayee, saveTransaction, type SplitInput, type TransactionInput,
} from "./write.ts";

export interface RecurringDraft {
  recurringId: string;
  instance: number;
  /** Due date (the override's date when this instance was changed). */
  dueDate: IsoDate;
  /** Date the schedule gives this instance. */
  scheduledDate: IsoDate;
  /** This instance was changed on its own (see instances.ts). */
  overridden: boolean;
  /** Transaction prefilled from the template, ready for the editor (no id: it is new). */
  input: TransactionInput;
}

interface Row {
  id: string; account_id: string; payee_id: string | null; payee: string | null; category_id: string | null;
  transfer_account_id: string | null; amount: number; memo: string | null; frequency: Frequency; interval: number;
  anchor_date: string; anchor_instance: number; next_instance: number; end_date: string | null;
  max_count: number | null; auto_enter_days: number | null; finished: number;
}

const SELECT = `SELECT r.*, p.name AS payee FROM recurring r LEFT JOIN payee p ON p.id = r.payee_id`;

function due(r: Row): IsoDate | null {
  return nextDue({
    frequency: r.frequency, interval: r.interval, anchorDate: r.anchor_date, anchorInstance: r.anchor_instance,
    nextInstance: r.next_instance, endDate: r.end_date, maxCount: r.max_count,
  });
}

async function draftFromRow(db: Db, r: Row): Promise<RecurringDraft | null> {
  const scheduled = due(r);
  if (r.finished || !scheduled) return null;
  const o = await getInstanceOverride(db, r.id, r.next_instance);
  if (o) {
    const [p] = o.payeeId ? await db.select<{ name: string }>("SELECT name FROM payee WHERE id = ?", [o.payeeId]) : [];
    return {
      recurringId: r.id, instance: r.next_instance, dueDate: o.date, scheduledDate: scheduled, overridden: true,
      input: {
        accountId: r.account_id, date: o.date, amount: o.amount, payeeId: o.payeeId, payeeName: p?.name ?? null,
        categoryId: o.categoryId, transferAccountId: o.transferAccountId, memo: o.memo, number: o.number,
        splits: o.splits, recurring: { id: r.id, instance: r.next_instance },
      },
    };
  }
  const dueDate = scheduled;
  const splits = await db.select<{ category_id: string | null; amount: number; memo: string | null }>(
    "SELECT category_id, amount, memo FROM recurring_split WHERE recurring_id = ? ORDER BY line_no", [r.id]);
  return {
    recurringId: r.id,
    instance: r.next_instance,
    dueDate,
    scheduledDate: scheduled,
    overridden: false,
    input: {
      accountId: r.account_id,
      date: dueDate,
      amount: r.amount,
      payeeId: r.payee_id,
      payeeName: r.payee,
      categoryId: splits.length || r.transfer_account_id ? null : r.category_id,
      transferAccountId: splits.length ? null : r.transfer_account_id,
      memo: r.memo,
      number: null,
      splits: splits.map((s) => ({ categoryId: s.category_id, amount: s.amount, memo: s.memo })),
      recurring: { id: r.id, instance: r.next_instance },
    },
  };
}

/**
 * An instance of a recurring item (default: the next one) as an editable draft, with any change
 * made to that instance applied; null when the item has finished or the instance is not to come.
 */
export async function getRecurringDraft(db: Db, recurringId: string, instance?: number): Promise<RecurringDraft | null> {
  const [r] = await db.select<Row>(`${SELECT} WHERE r.id = ?`, [recurringId]);
  if (!r || (instance !== undefined && instance < r.next_instance)) return null;
  return draftFromRow(db, instance === undefined ? r : { ...r, next_instance: instance });
}

/** Skips the next instance without entering a transaction. */
export async function skipRecurring(db: Db, recurringId: string, instance: number): Promise<void> {
  await db.batch([
    ...(await advanceRecurring(db, recurringId, instance)),
    // A bill linked to the skipped instance goes back to the unlinked list.
    {
      sql: `UPDATE inbox_bill SET status = 'new', recurring_id = NULL, instance = NULL
             WHERE recurring_id = ? AND instance = ? AND status = 'linked'`,
      params: [recurringId, instance],
    },
  ]);
}

/**
 * Items set to auto-enter whose instances are due by `today` (+ their lead days), oldest first.
 * Each item contributes all its due instances, as Money does when it has not been opened for a while.
 */
export async function pendingAutoEntries(db: Db, today: IsoDate): Promise<RecurringDraft[]> {
  const rows = await db.select<Row>(`${SELECT} WHERE r.finished = 0 AND r.auto_enter_days IS NOT NULL`);
  const out: RecurringDraft[] = [];
  for (const r of rows) {
    let cur = { ...r };
    for (let guard = 0; guard < 400; guard++) {
      const draft = await draftFromRow(db, cur);
      if (!draft || draft.dueDate > addDays(today, cur.auto_enter_days ?? 0)) break;
      out.push(draft);
      cur = { ...cur, next_instance: cur.next_instance + 1 };
    }
  }
  return out.sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0));
}

/**
 * Enters every pending auto-entry (see pendingAutoEntries), oldest first, and returns the
 * entered drafts. Run when the database is opened, as Money does on startup.
 */
export async function enterAutoEntries(db: Db, today: IsoDate): Promise<RecurringDraft[]> {
  const drafts = await pendingAutoEntries(db, today);
  // Sorted by due date; instances of one item stay in order, so each save advances as expected.
  for (const d of drafts) await saveTransaction(db, d.input);
  return drafts;
}

/** A recurring item as the edit dialog sees it: the transaction template plus its schedule. */
export interface RecurringInput {
  /** Set when updating an existing item. */
  id?: string;
  accountId: string;
  payeeId: string | null;
  payeeName: string | null;
  categoryId: string | null;
  transferAccountId: string | null;
  amount: Cents;
  memo: string | null;
  splits: SplitInput[];
  frequency: Frequency;
  /** Every N periods. */
  interval: number;
  /** Due date of the next instance; later ones follow from it. */
  nextDate: IsoDate;
  /** No instance after this date; null = no end date. */
  endDate: IsoDate | null;
  /** Instances still to come, the next one included; null = unlimited. */
  remaining: number | null;
  /** Entered automatically this many days before the due date; null = not automatic. */
  autoEnterDays: number | null;
}

const FREQUENCIES: readonly Frequency[] = ["once", "daily", "weekly", "monthly", "yearly"];
const isWhole = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;

/** Validation messages (Croatian, shown in the UI); empty when the input is valid. */
export function validateRecurring(r: RecurringInput): string[] {
  const errors: string[] = [];
  if (!FREQUENCIES.includes(r.frequency)) errors.push("Neispravna učestalost.");
  if (!isValidDate(r.nextDate)) errors.push("Neispravan datum sljedećeg roka.");
  if (!Number.isSafeInteger(r.amount)) errors.push("Neispravan iznos.");
  else if (r.amount === 0) errors.push("Upiši iznos.");
  if (!isWhole(r.interval, 1, 99)) errors.push("Razmak mora biti cijeli broj od 1 do 99.");
  if (r.endDate !== null) {
    if (!isValidDate(r.endDate)) errors.push("Neispravan datum završetka.");
    else if (isValidDate(r.nextDate) && r.endDate < r.nextDate) errors.push("Završetak ne može biti prije sljedećeg roka.");
  }
  if (r.remaining !== null && !isWhole(r.remaining, 1, 9999)) errors.push("Broj preostalih pojava mora biti barem 1.");
  if (r.autoEnterDays !== null && !isWhole(r.autoEnterDays, 0, 365)) errors.push("Dani unaprijed moraju biti od 0 do 365.");
  if (r.transferAccountId && r.transferAccountId === r.accountId) errors.push("Prijenos mora biti na drugi račun.");
  if (r.transferAccountId && r.splits.length) errors.push("Prijenos ne može biti split.");
  if (r.splits.length) {
    if (r.splits.reduce((s, l) => s + l.amount, 0) !== r.amount) errors.push("Zbroj stavki splita mora biti jednak iznosu.");
    if (r.splits.some((l) => !l.categoryId)) errors.push("Svaka stavka splita treba kategoriju.");
  }
  return errors;
}

/** Loads a recurring item for editing. A finished item is shown at its next (unused) instance. */
export async function getRecurring(db: Db, id: string): Promise<RecurringInput | null> {
  const [r] = await db.select<Row>(`${SELECT} WHERE r.id = ?`, [id]);
  if (!r) return null;
  const splits = await db.select<{ category_id: string | null; amount: number; memo: string | null }>(
    "SELECT category_id, amount, memo FROM recurring_split WHERE recurring_id = ? ORDER BY line_no", [id]);
  const rule = {
    frequency: r.frequency, interval: r.interval, anchorDate: r.anchor_date, anchorInstance: r.anchor_instance,
    nextInstance: r.next_instance, endDate: r.end_date, maxCount: r.max_count,
  };
  return {
    id: r.id,
    accountId: r.account_id,
    payeeId: r.payee_id,
    payeeName: r.payee,
    categoryId: splits.length || r.transfer_account_id ? null : r.category_id,
    transferAccountId: splits.length ? null : r.transfer_account_id,
    amount: r.amount,
    memo: r.memo,
    splits: splits.map((s) => ({ categoryId: s.category_id, amount: s.amount, memo: s.memo })),
    frequency: r.frequency,
    interval: r.interval,
    nextDate: nextDue(rule) ?? occurrenceDate(rule, r.next_instance),
    endDate: r.end_date,
    remaining: r.max_count === null ? null : Math.max(1, r.max_count - r.next_instance),
    autoEnterDays: r.auto_enter_days,
  };
}

/**
 * Creates or updates a recurring item. The schedule is re-anchored at the next instance, so
 * the edit applies to this and all future instances while already entered transactions keep
 * their instance numbers. Returns the item id.
 */
export async function saveRecurring(db: Db, r: RecurringInput): Promise<string> {
  const errors = validateRecurring(r);
  if (errors.length) throw new Error(errors.join(" "));
  const stmts: Statement[] = [];
  const payeeId = await resolvePayee(db, r, stmts);
  const existing = r.id
    ? (await db.select<{ next_instance: number }>("SELECT next_instance FROM recurring WHERE id = ?", [r.id]))[0]
    : undefined;
  if (r.id && !existing) throw new Error("Ponavljajuća stavka više ne postoji.");
  const id = r.id ?? newId();
  const next = existing?.next_instance ?? 0;
  const interval = r.frequency === "once" ? 1 : r.interval;
  const maxCount = r.remaining === null ? null : next + r.remaining;
  const finished = nextDue({
    frequency: r.frequency, interval, anchorDate: r.nextDate, anchorInstance: next,
    nextInstance: next, endDate: r.endDate, maxCount,
  }) === null;
  const categoryId = r.transferAccountId || r.splits.length ? null : r.categoryId;
  const memo = r.memo?.trim() || null;
  const values = [r.accountId, payeeId, categoryId, r.transferAccountId, r.amount, memo, r.frequency, interval,
    r.nextDate, next, r.endDate, maxCount, r.autoEnterDays, finished ? 1 : 0];
  stmts.push(existing
    ? {
      sql: `UPDATE recurring SET account_id = ?, payee_id = ?, category_id = ?, transfer_account_id = ?, amount = ?,
              memo = ?, frequency = ?, interval = ?, anchor_date = ?, anchor_instance = ?, end_date = ?,
              max_count = ?, auto_enter_days = ?, finished = ? WHERE id = ?`,
      params: [...values, id],
    }
    : {
      sql: `INSERT INTO recurring (account_id, payee_id, category_id, transfer_account_id, amount, memo, frequency,
              interval, anchor_date, anchor_instance, end_date, max_count, auto_enter_days, finished, id, next_instance)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [...values, id, next],
    });
  stmts.push({ sql: "DELETE FROM recurring_split WHERE recurring_id = ?", params: [id] });
  r.splits.forEach((l, i) => stmts.push({
    sql: "INSERT INTO recurring_split (id, recurring_id, line_no, amount, category_id, memo) VALUES (?, ?, ?, ?, ?, ?)",
    params: [newId(), id, i, l.amount, l.categoryId, l.memo?.trim() || null],
  }));
  await db.batch(stmts);
  return id;
}

/** Deletes a recurring item; transactions already entered from it stay, unlinked. */
export async function deleteRecurring(db: Db, id: string): Promise<void> {
  await db.batch([
    { sql: "UPDATE txn SET recurring_id = NULL, recurring_instance = NULL WHERE recurring_id = ?", params: [id] },
    {
      sql: `UPDATE inbox_bill SET recurring_id = NULL, instance = NULL,
              status = CASE status WHEN 'linked' THEN 'new' ELSE status END WHERE recurring_id = ?`,
      params: [id],
    },
    { sql: "DELETE FROM bill_rule WHERE recurring_id = ?", params: [id] },
    { sql: "DELETE FROM recurring_split WHERE recurring_id = ?", params: [id] },
    { sql: "DELETE FROM recurring WHERE id = ?", params: [id] },
  ]);
}
