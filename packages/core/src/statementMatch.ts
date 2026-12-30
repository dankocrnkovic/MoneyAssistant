import { payeeNamesMatch } from "./bills.ts";
import type { IsoDate } from "./dates.ts";
import type { Cents } from "./money.ts";

/**
 * Which payments are entered already, or are the payment of an upcoming item. Works on plain
 * lists, wherever the payments were read from. Every transaction and every upcoming item belongs
 * to one payment at most, so two equal purchases stay two.
 */

/** A payment read from a statement. */
export interface Payment {
  /** The day it was made and the day the bank booked it: it may be entered on either. */
  date: IsoDate;
  booked: IsoDate;
  amount: Cents;
  /** Only the booking day is known: a card payment may have been made some days before it. */
  bookedOnly?: boolean;
  /** Who was paid, as the statement names them. */
  name: string | null;
  /** The payee chosen for it before, when there is one. */
  payeeId: string | null;
  /** The account a transfer goes to or comes from, when it is known. */
  transferAccountId: string | null;
  /** Money moved between accounts or people. */
  transfer: boolean;
}

/** A transaction of the same account that is entered already. */
export interface EnteredTxn {
  id: string;
  date: IsoDate;
  amount: Cents;
  payeeId: string | null;
  payee: string | null;
  transferAccountId: string | null;
  /** Entered from a recurring item, maybe by itself and with the usual amount. */
  recurring: boolean;
}

/** An instance of a recurring item that is not entered yet. */
export interface DueItem {
  recurringId: string;
  instance: number;
  date: IsoDate;
  /** The amount of its bill, when one is linked. */
  amount: Cents;
  payeeId: string | null;
  payee: string | null;
  transferAccountId: string | null;
}

/** `sure`: nothing to ask; else the user decides. */
export type PaymentMatch =
  | { kind: "entered"; sure: boolean; txnId: string }
  | { kind: "due"; sure: boolean; recurringId: string; instance: number };

/** A transaction may be entered this many days off the statement's days. */
const DAYS_ENTERED = 5;
/** A card payment is booked within this many days. */
const DAYS_TO_BOOK = 3;
/** An item is paid this many days before or after it is due. */
const DAYS_DUE = 7;
/** One that is still not entered may have been paid this late; then the user is asked. */
const DAYS_LATE = 20;

const day = (d: IsoDate) => Date.parse(d) / 86_400_000;

/** Days between a date and a payment: none from the day it was made to the day it was booked. */
function daysOff(p: Payment, date: IsoDate): number {
  return Math.max(0, day(p.date) - day(date), day(date) - day(p.booked < p.date ? p.date : p.booked));
}

/** "maybe": both are transfers, but the statement does not say with which account. */
function sameParty(p: Payment, other: { payeeId: string | null; payee: string | null; transferAccountId: string | null }): "yes" | "maybe" | null {
  if (p.payeeId && p.payeeId === other.payeeId) return "yes";
  if (p.transferAccountId && p.transferAccountId === other.transferAccountId) return "yes";
  if (payeeNamesMatch(p.name, other.payee)) return "yes";
  return p.transfer && !p.transferAccountId && other.transferAccountId ? "maybe" : null;
}

/** How far a payment and a transaction are from being the same one; null when they are not. */
function enteredCost(p: Payment, t: EnteredTxn): { cost: number; sure: boolean } | null {
  if (Math.sign(p.amount) !== Math.sign(t.amount)) return null;
  const days = daysOff(p, t.date);
  const party = sameParty(p, t);
  if (p.amount === t.amount) {
    const usual = p.bookedOnly && party === "yes" && t.date < p.booked ? DAYS_TO_BOOK : 1;
    if (party && days <= DAYS_ENTERED) return { cost: days + (party === "maybe" ? 5 : 0), sure: days <= usual };
    if (!party && days <= 1) return { cost: (t.payee ? 20 : 15) + days, sure: false };
    return null;
  }
  if (party !== "yes") return null;
  const difference = Math.abs(p.amount - t.amount);
  if (difference <= Math.abs(p.amount) * 0.03 && days <= 1) return { cost: 30 + days, sure: false };
  // Entered by itself with the item's usual amount; the statement has the real one.
  if (t.recurring && days <= DAYS_DUE && similar(p.amount, t.amount)) return { cost: 40 + days, sure: false };
  return null;
}

/** Amounts one item may have in different months (electricity in winter and in summer). */
const similar = (a: Cents, b: Cents) => {
  const ratio = Math.abs(a) / Math.abs(b || 1);
  return ratio >= 0.4 && ratio <= 2.5;
};

function dueCost(p: Payment, d: DueItem): { cost: number; sure: boolean } | null {
  if (Math.sign(p.amount) !== Math.sign(d.amount)) return null;
  const party = sameParty(p, d);
  const days = daysOff(p, d.date);
  if (!party) return null;
  if (days > DAYS_DUE) {
    return party === "yes" && p.date > d.date && days <= DAYS_LATE && similar(p.amount, d.amount) ? { cost: 70 + days, sure: false } : null;
  }
  if (p.amount === d.amount) return { cost: (party === "yes" ? 10 : 25) + days, sure: party === "yes" };
  return party === "yes" && similar(p.amount, d.amount) ? { cost: 50 + days, sure: false } : null;
}

/**
 * Matches payments with the transactions entered already and with the items that are due. The
 * closest pairs go first: the same party and amount before the same amount only. An item's
 * instances are taken in their order, the earliest payment getting the earliest instance.
 */
export function matchPayments(
  payments: readonly Payment[], entered: readonly EnteredTxn[], due: readonly DueItem[],
): (PaymentMatch | null)[] {
  const pairs: { cost: number; i: number; key: string; match: PaymentMatch; item?: string }[] = [];
  payments.forEach((p, i) => {
    for (const t of entered) {
      const c = enteredCost(p, t);
      if (c) pairs.push({ cost: c.cost, i, key: `t:${t.id}`, match: { kind: "entered", sure: c.sure, txnId: t.id } });
    }
    for (const d of due) {
      const c = dueCost(p, d);
      if (c) {
        pairs.push({
          cost: c.cost, i, key: `d:${d.recurringId}:${d.instance}`, item: d.recurringId,
          match: { kind: "due", sure: c.sure, recurringId: d.recurringId, instance: d.instance },
        });
      }
    }
  });
  pairs.sort((a, b) => a.cost - b.cost || a.i - b.i);
  const out: (PaymentMatch | null)[] = payments.map(() => null);
  const taken = new Set<string>();
  for (const { i, key, match } of pairs) {
    if (out[i] || taken.has(key)) continue;
    out[i] = match;
    taken.add(key);
  }
  inOrder(payments, due, out);
  return out;
}

/** An item is entered instance by instance: the payments that got some get them again, in order, from its next one. */
function inOrder(payments: readonly Payment[], due: readonly DueItem[], out: (PaymentMatch | null)[]): void {
  const items = new Map<string, number[]>();
  out.forEach((m, i) => {
    if (m?.kind === "due") items.set(m.recurringId, [...(items.get(m.recurringId) ?? []), i]);
  });
  for (const [recurringId, list] of items) {
    const instances = due.filter((d) => d.recurringId === recurringId).sort((a, b) => a.instance - b.instance);
    list.sort((a, b) => (payments[a].date < payments[b].date ? -1 : payments[a].date > payments[b].date ? 1 : a - b));
    let next = 0;
    for (const i of list) {
      const d = instances[next];
      const c = dueCost(payments[i], d);
      // An earlier instance still waits and is not this payment: it has to be entered or skipped first.
      out[i] = c ? { kind: "due", sure: c.sure, recurringId, instance: d.instance } : null;
      if (c) next++;
    }
  }
}

// ---------- the balance ----------

export interface BalanceCheck {
  /** The account's balance after the import, and the statement's. */
  app: Cents;
  bank: Cents;
  /** app − bank, and what it is made of. */
  difference: Cents;
  /** The account differed already before the statement. */
  before: Cents;
  /** Transactions in the statement's days that are not on it. */
  missing: { id: string; date: IsoDate; amount: Cents }[];
  /** Rows of the statement that will not be in the account. */
  unwritten: Cents;
  /** Transactions with another amount than their rows. */
  amounts: Cents;
}

/**
 * The account's balance after the import against the statement's, and where a difference comes
 * from. Comparing with the balance at the end of the last day would be wrong: a payment made then
 * may be entered here and not booked at the bank yet.
 */
export function checkBalance(o: {
  opening: Cents;
  txns: readonly { id: string; date: IsoDate; amount: Cents }[];
  start: Cents;
  end: Cents;
  from: IsoDate;
  to: IsoDate;
  /** Every row: the transaction it is, "new" when it will be written, null when it will not be there. */
  rows: readonly { amount: Cents; txn: string | "new" | null }[];
  /** Rows of earlier statements, by transaction: the sum of those that are not on this one. */
  earlier: ReadonlyMap<string, Cents>;
  /** Transactions that take the amount of their row. */
  corrected: ReadonlyMap<string, Cents>;
}): BalanceCheck {
  const onStatement = new Map<string, Cents>();
  let [unwritten, written, before, amounts, entered] = [0, 0, 0, 0, 0];
  for (const r of o.rows) {
    if (r.txn === null) unwritten += r.amount;
    else if (r.txn === "new") written += r.amount;
    else onStatement.set(r.txn, (onStatement.get(r.txn) ?? 0) + r.amount);
  }
  const missing: BalanceCheck["missing"] = [];
  const known = new Set<string>();
  for (const t of o.txns) {
    const amount = o.corrected.get(t.id) ?? t.amount;
    const here = onStatement.get(t.id);
    const outside = o.earlier.get(t.id);
    if (here !== undefined) {
      known.add(t.id);
      entered += amount;
      // One transaction may stand for rows of two statements (rounding up, by month).
      before += outside ?? 0;
      amounts += amount - here - (outside ?? 0);
    } else if (outside !== undefined || t.date < o.from) {
      // A row of an earlier statement, whatever its date.
      if (t.date > o.to) continue;
      entered += amount;
      before += amount;
    } else if (t.date <= o.to) {
      entered += amount;
      missing.push(t);
    }
  }
  // Its transaction was deleted: the row is not in the account.
  for (const [id, amount] of onStatement) if (!known.has(id)) unwritten += amount;
  before += o.opening - o.start;
  const app = o.opening + entered + written;
  return { app, bank: o.end, difference: app - o.end, before, missing, unwritten, amounts };
}
