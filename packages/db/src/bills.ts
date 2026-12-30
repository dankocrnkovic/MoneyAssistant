import {
  addDays, adjustSplits, formatHub3Reference, matchBill, nextDue, payeeNameFromMerchant, payeeNamesMatch, referencePrefix, senderKey, suggestRecurring,
  type BillRuleKey, type Cents, type Frequency, type IsoDate, type BillSplit,
} from "@money/core";
import { SEEN_PREFIX, UNLINKED_PREFIX, unlinkStatements } from "./billMerge.ts";
import type { Db, Statement } from "./driver.ts";
import { listUpcoming, type UpcomingBill } from "./queries.ts";
import { suggestReceiptExpense } from "./receipts.ts";
import { getRecurringDraft, type RecurringDraft, type RecurringInput } from "./recurring.ts";
import { newId } from "./write.ts";

/**
 * Bills found in mail (PDF with a HUB3 barcode) and the rules that link them to recurring
 * items.
 *
 * IF NOT EXISTS: a migration interrupted after its batch but before PRAGMA user_version (an app
 * reload in between) runs again on the next start and must then still succeed.
 */
export const BILLS_SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS bill_rule (
     id               TEXT PRIMARY KEY,
     recurring_id     TEXT NOT NULL REFERENCES recurring(id) ON DELETE CASCADE,
     sender           TEXT,
     iban             TEXT,
     reference_prefix TEXT,
     variable_line    INTEGER
   )`,
  "CREATE INDEX IF NOT EXISTS bill_rule_recurring ON bill_rule(recurring_id)",
  `CREATE TABLE IF NOT EXISTS inbox_bill (
     id           TEXT PRIMARY KEY,
     source       TEXT NOT NULL DEFAULT 'gmail' CHECK (source IN ('gmail','file')),
     message_id   TEXT,
     received_at  TEXT NOT NULL,
     sender       TEXT,
     subject      TEXT,
     file_path    TEXT,
     file_sha256  TEXT UNIQUE,
     hub3_raw     TEXT,
     payee_name   TEXT,
     iban         TEXT,
     model        TEXT,
     reference    TEXT,
     description  TEXT,
     amount       INTEGER,
     due_date     TEXT,
     extracted_by TEXT NOT NULL CHECK (extracted_by IN ('hub3','text','manual')),
     recurring_id TEXT REFERENCES recurring(id) ON DELETE SET NULL,
     instance     INTEGER,
     splits_json  TEXT,
     status       TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','linked','entered','ignored')),
     txn_id       TEXT REFERENCES txn(id) ON DELETE SET NULL
   )`,
  "CREATE INDEX IF NOT EXISTS inbox_bill_recurring ON inbox_bill(recurring_id, instance)",
  "CREATE INDEX IF NOT EXISTS inbox_bill_message ON inbox_bill(message_id)",
];

export type BillStatus = "new" | "linked" | "entered" | "ignored";

/** A bill as the mail scanner (or a manual import) hands it over. */
export interface NewInboxBill {
  /** "gmail" means from mail, whichever mailbox: older versions of the app know only these two. */
  source?: "gmail" | "file";
  /** Id of the message in its mailbox; those of Outlook.com start with "outlook:". */
  messageId?: string | null;
  /** When the mail arrived (ISO date or date-time). */
  receivedAt: string;
  /** From header, e.g. "HEP <e-racun@hep.hr>". */
  sender: string | null;
  subject: string | null;
  /** PDF path relative to the database folder, e.g. bills/2026/…pdf. */
  filePath: string | null;
  /** SHA-256 of the PDF: the same file is never added twice. */
  fileSha256: string | null;
  /** The barcode text exactly as read, re-encoded for payment. */
  hub3Raw: string | null;
  payeeName: string | null;
  iban: string | null;
  model: string | null;
  reference: string | null;
  description: string | null;
  /** Positive amount in cents; null when the bill did not say. */
  amount: Cents | null;
  dueDate: IsoDate | null;
  extractedBy: "hub3" | "text" | "manual";
}

export interface InboxBill extends Required<NewInboxBill> {
  id: string;
  status: BillStatus;
  recurringId: string | null;
  instance: number | null;
  /** Split lines read from the bill itself, when known. */
  splits: BillSplit[] | null;
  txnId: string | null;
}

interface BillRow {
  id: string; source: "gmail" | "file"; message_id: string | null; received_at: string; sender: string | null;
  subject: string | null; file_path: string | null; file_sha256: string | null; hub3_raw: string | null;
  payee_name: string | null; iban: string | null; model: string | null; reference: string | null;
  description: string | null; amount: number | null; due_date: string | null; extracted_by: InboxBill["extractedBy"];
  recurring_id: string | null; instance: number | null; splits_json: string | null; status: BillStatus; txn_id: string | null;
}

const toBill = (r: BillRow): InboxBill => ({
  id: r.id, source: r.source, messageId: r.message_id, receivedAt: r.received_at, sender: r.sender, subject: r.subject,
  filePath: r.file_path, fileSha256: r.file_sha256, hub3Raw: r.hub3_raw, payeeName: r.payee_name, iban: r.iban,
  model: r.model, reference: r.reference, description: r.description, amount: r.amount, dueDate: r.due_date,
  extractedBy: r.extracted_by, recurringId: r.recurring_id, instance: r.instance,
  splits: r.splits_json ? (JSON.parse(r.splits_json) as BillSplit[]) : null, status: r.status, txnId: r.txn_id,
});

export async function getInboxBill(db: Db, id: string): Promise<InboxBill | null> {
  const [r] = await db.select<BillRow>("SELECT * FROM inbox_bill WHERE id = ?", [id]);
  return r ? toBill(r) : null;
}

/** Bills, newest first; by default all but the ignored ones. */
export async function listInboxBills(
  db: Db, statuses: readonly BillStatus[] = ["new", "linked", "entered"],
): Promise<InboxBill[]> {
  if (!statuses.length) return [];
  const rows = await db.select<BillRow>(
    `SELECT * FROM inbox_bill WHERE status IN (${statuses.map(() => "?").join(",")})
      ORDER BY received_at DESC, id`, statuses);
  return rows.map(toBill);
}

/** Ids of the messages already processed, so a scan can skip them. */
export async function knownMessageIds(db: Db): Promise<Set<string>> {
  const rows = await db.select<{ message_id: string }>(
    "SELECT DISTINCT message_id FROM inbox_bill WHERE message_id IS NOT NULL");
  return new Set(rows.map((r) => r.message_id));
}

export interface BillRule extends BillRuleKey {
  id: string;
  /** Split line that takes the difference when the bill amount differs; null = the largest line. */
  variableLine: number | null;
}

export async function listBillRules(db: Db, recurringId?: string): Promise<BillRule[]> {
  const rows = await db.select<{
    id: string; recurring_id: string; sender: string | null; iban: string | null; reference_prefix: string | null;
    variable_line: number | null;
  }>(`SELECT * FROM bill_rule ${recurringId ? "WHERE recurring_id = ?" : ""} ORDER BY recurring_id, id`,
    recurringId ? [recurringId] : []);
  return rows.map((r) => ({
    id: r.id, recurringId: r.recurring_id, sender: r.sender, iban: r.iban, referencePrefix: r.reference_prefix,
    variableLine: r.variable_line,
  }));
}

export async function deleteBillRule(db: Db, id: string): Promise<void> {
  await db.execute("DELETE FROM bill_rule WHERE id = ?", [id]);
}

/** Sets which split line of the item takes the difference to the template (null = the largest). */
export async function setBillVariableLine(db: Db, recurringId: string, line: number | null): Promise<void> {
  await db.execute("UPDATE bill_rule SET variable_line = ? WHERE recurring_id = ?", [line, recurringId]);
}

/** A free instance of a recurring item and its date. */
export interface FreeInstance {
  instance: number;
  date: IsoDate;
}

/**
 * Instances of a recurring item, from its next one on, that no bill is linked to yet, with their
 * dates: at most `count`, fewer when the item ends (none when it is finished).
 */
async function freeInstances(db: Db, recurringId: string, exceptBillId: string | null, count: number): Promise<FreeInstance[]> {
  const [r] = await db.select<{
    frequency: Frequency; interval: number; anchor_date: string; anchor_instance: number; next_instance: number;
    end_date: string | null; max_count: number | null; finished: number;
  }>(`SELECT frequency, interval, anchor_date, anchor_instance, next_instance, end_date, max_count, finished
        FROM recurring WHERE id = ?`, [recurringId]);
  if (!r || r.finished) return [];
  const taken = new Set((await db.select<{ instance: number }>(
    `SELECT instance FROM inbox_bill
      WHERE recurring_id = ? AND status IN ('linked','entered') AND instance >= ? AND id IS NOT ?`,
    [recurringId, r.next_instance, exceptBillId])).map((x) => x.instance));
  const free: FreeInstance[] = [];
  for (let n = r.next_instance; free.length < count; n++) {
    if (taken.has(n)) continue;
    const date = nextDue({
      frequency: r.frequency, interval: r.interval, anchorDate: r.anchor_date, anchorInstance: r.anchor_instance,
      nextInstance: n, endDate: r.end_date, maxCount: r.max_count,
    });
    if (date === null) break;
    free.push({ instance: n, date });
  }
  return free;
}

/**
 * The first instance of a recurring item, from its next one on, that no bill is linked to yet,
 * or null when the item has no such instance (finished, or past its end).
 */
export async function nextFreeInstance(db: Db, recurringId: string, exceptBillId: string | null = null): Promise<number | null> {
  return (await freeInstances(db, recurringId, exceptBillId, 1))[0]?.instance ?? null;
}

/** How far ahead a bill's due date is matched to an item's instances (two years of a monthly item). */
const INSTANCES_AHEAD = 24;

/**
 * The instance a bill takes when linked to a recurring item: the free one whose date is nearest
 * the bill's due date (the earlier on a tie), so the bills for November and December land on
 * November and December whichever is linked first. Without a due date, the first free one.
 */
export async function instanceForBill(
  db: Db, recurringId: string, bill: { id: string; dueDate: IsoDate | null },
): Promise<FreeInstance | null> {
  const free = await freeInstances(db, recurringId, bill.id, bill.dueDate ? INSTANCES_AHEAD : 1);
  if (!bill.dueDate || free.length < 2) return free[0] ?? null;
  const days = (d: IsoDate) => Math.abs(Date.parse(d) - Date.parse(bill.dueDate!));
  return free.reduce((best, f) => (days(f.date) < days(best.date) ? f : best));
}

/**
 * Stores a bill and links it when exactly one recurring item's rules match it strongly.
 * Returns null when the same PDF (by SHA-256) is already stored.
 */
export async function addInboxBill(db: Db, b: NewInboxBill): Promise<InboxBill | null> {
  if (b.fileSha256 && (await db.select("SELECT 1 FROM inbox_bill WHERE file_sha256 = ?", [b.fileSha256])).length) {
    return null;
  }
  const id = newId();
  const iban = b.iban?.replace(/\s+/g, "").toUpperCase() || null;
  // A slip for 0,00 (a settled statement, an installment with no gas used) has nothing to pay.
  const nothingToPay = b.amount === 0;
  await db.execute(
    `INSERT INTO inbox_bill (id, source, message_id, received_at, sender, subject, file_path, file_sha256, hub3_raw,
       payee_name, iban, model, reference, description, amount, due_date, extracted_by, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, b.source ?? "gmail", b.messageId ?? null, b.receivedAt, b.sender, b.subject, b.filePath, b.fileSha256,
      b.hub3Raw, b.payeeName, iban, b.model, b.reference?.trim() || null, b.description, b.amount, b.dueDate,
      b.extractedBy, nothingToPay ? "ignored" : "new"]);
  const stored = (await getInboxBill(db, id))!;
  if (nothingToPay) return stored;
  const payment = await findBillPayment(db, stored);
  if (payment) await markBillPaid(db, stored, payment);
  else await autoLink(db, stored);
  return getInboxBill(db, id);
}

/**
 * Links an unlinked bill when exactly one item's rules match it strongly; true when linked. Not a
 * bill that was taken off its item (unlinkBill, a skipped instance): that one is the user's to link.
 */
async function autoLink(db: Db, bill: InboxBill): Promise<boolean> {
  if ((await db.select("SELECT 1 FROM setting WHERE key = ?", [UNLINKED_PREFIX + bill.id])).length) return false;
  const match = matchBill(bill, await listBillRules(db));
  if (!match.recurringId || (await nextFreeInstance(db, match.recurringId, bill.id)) === null) return false;
  await linkBill(db, bill.id, match.recurringId);
  return true;
}

/**
 * Links a bill to the first free instance of a recurring item and learns from it: the item's
 * rule for this IBAN (or sender) gets the sender and the reference prefix shared by its bills.
 */
export async function linkBill(db: Db, billId: string, recurringId: string): Promise<void> {
  const bill = await getInboxBill(db, billId);
  if (!bill) throw new Error("Račun više ne postoji.");
  if (bill.status === "entered") throw new Error("Račun je već unesen.");
  const free = await instanceForBill(db, recurringId, bill);
  if (free === null) throw new Error("Ponavljajuća stavka nema više pojava za ovaj račun.");

  await db.batch([
    { sql: "UPDATE inbox_bill SET status = 'linked', recurring_id = ?, instance = ? WHERE id = ?", params: [recurringId, free.instance, billId] },
    ...(await inDueOrder(db, recurringId, { id: billId, instance: free.instance, dueDate: bill.dueDate })),
    ...(await learnRule(db, bill, recurringId)),
  ]);
}

/**
 * Statements that keep an item's linked bills in the order of their due dates: the instances they
 * hold, given out again from the earliest due date on. Bills without a due date keep theirs.
 */
async function inDueOrder(
  db: Db, recurringId: string, linking: { id: string; instance: number; dueDate: IsoDate | null },
): Promise<Statement[]> {
  const others = await db.select<{ id: string; instance: number; due_date: string | null }>(
    `SELECT b.id, b.instance, b.due_date FROM inbox_bill b JOIN recurring r ON r.id = b.recurring_id
      WHERE b.recurring_id = ? AND b.status = 'linked' AND b.instance >= r.next_instance AND b.id <> ?`,
    [recurringId, linking.id]);
  const dated = [
    ...others.filter((o) => o.due_date !== null).map((o) => ({ id: o.id, instance: o.instance, due: o.due_date! })),
    ...(linking.dueDate ? [{ id: linking.id, instance: linking.instance, due: linking.dueDate }] : []),
  ];
  const instances = dated.map((d) => d.instance).sort((a, b) => a - b);
  return [...dated]
    .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.instance - b.instance))
    .map((d, i) => ({ ...d, to: instances[i] }))
    .filter((d) => d.to !== d.instance)
    .map((d) => ({ sql: "UPDATE inbox_bill SET instance = ? WHERE id = ?", params: [d.to, d.id] }));
}

/**
 * Statements that teach the item's rule about a bill: for this IBAN (or sender) the sender and
 * the reference prefix shared by the item's bills.
 */
async function learnRule(db: Db, bill: InboxBill, recurringId: string): Promise<Statement[]> {
  const billId = bill.id;
  const stmts: Statement[] = [];
  const sender = bill.sender ? senderKey(bill.sender) : null;
  const rules = await listBillRules(db, recurringId);
  const rule = rules.find((r) => bill.iban ? r.iban === bill.iban : !r.iban && r.sender === sender);
  // References of this item's earlier bills to the same account, for the shared prefix.
  const earlier = await db.select<{ reference: string | null }>(
    `SELECT reference FROM inbox_bill WHERE recurring_id = ? AND status IN ('linked','entered') AND id <> ?
        AND (iban = ? OR (iban IS NULL AND ? IS NULL))`,
    [recurringId, billId, bill.iban, bill.iban]);
  const prefix = referencePrefix([...earlier.map((e) => e.reference ?? ""), bill.reference ?? ""]);
  if (rule) {
    stmts.push({
      sql: "UPDATE bill_rule SET sender = coalesce(sender, ?), reference_prefix = ? WHERE id = ?",
      params: [sender, prefix, rule.id],
    });
  } else if (bill.iban || sender) {
    stmts.push({
      sql: `INSERT INTO bill_rule (id, recurring_id, sender, iban, reference_prefix, variable_line)
            VALUES (?, ?, ?, ?, ?, ?)`,
      params: [newId(), recurringId, sender, bill.iban, prefix, rules[0]?.variableLine ?? null],
    });
  }
  return stmts;
}

// ---------- bills already paid ----------

export interface BillPayment {
  txnId: string;
  date: IsoDate;
  amount: Cents;
  recurringId: string | null;
  instance: number | null;
}

/**
 * The transaction in the register that paid a bill, or null. It must be from the bill's payee
 * (same recurring item, an item whose rules match the bill, or a payee name sharing a word),
 * dated from 5 days before the bill arrived to 45 days after its due date, for the bill amount
 * give or take 3 % (the register may hold the template amount: 50,67 for a 50,69 bill).
 * Exact amounts and payments after the bill arrived win; then the date closest to the due date.
 */
export async function findBillPayment(db: Db, bill: InboxBill, exclude: ReadonlySet<string> = new Set()): Promise<BillPayment | null> {
  if (bill.amount === null || bill.amount <= 0) return null;
  const received = bill.receivedAt.slice(0, 10);
  const due = bill.dueDate && bill.dueDate > received ? bill.dueDate : received;
  const tolerance = Math.max(10, Math.round(bill.amount * 0.03));
  const rows = await db.select<{
    id: string; date: string; amount: number; payee: string | null; recurring_id: string | null; recurring_instance: number | null;
  }>(
    `SELECT t.id, t.date, t.amount, p.name AS payee, t.recurring_id, t.recurring_instance
       FROM txn t LEFT JOIN payee p ON p.id = t.payee_id
      WHERE t.amount BETWEEN ? AND ? AND t.date BETWEEN ? AND ?
        AND NOT EXISTS (SELECT 1 FROM inbox_bill b WHERE b.txn_id = t.id AND b.id <> ?)`,
    [-(bill.amount + tolerance), -(bill.amount - tolerance), addDays(received, -5), addDays(due, 45), bill.id]);
  const items = new Set(matchBill(bill, await listBillRules(db)).candidates.map((c) => c.recurringId));
  if (bill.recurringId) items.add(bill.recurringId);
  const target = bill.dueDate ?? addDays(received, 14);
  const days = (d: string) => Math.abs(Date.parse(d) - Date.parse(target)) / 86_400_000;
  const fits = rows
    .filter((r) => !exclude.has(r.id) && ((r.recurring_id !== null && items.has(r.recurring_id)) || payeeNamesMatch(bill.payeeName, r.payee)))
    .sort((a, b) => +(a.amount !== -bill.amount!) - +(b.amount !== -bill.amount!)
      || +(a.date < received) - +(b.date < received)
      || days(a.date) - days(b.date));
  const r = fits[0];
  return r ? { txnId: r.id, date: r.date, amount: r.amount, recurringId: r.recurring_id, instance: r.recurring_instance } : null;
}

/** Marks a bill as paid by a transaction; a payment from a recurring item also teaches its rule. */
async function markBillPaid(db: Db, bill: InboxBill, p: BillPayment): Promise<void> {
  await db.batch([
    {
      sql: "UPDATE inbox_bill SET status = 'entered', txn_id = ?, recurring_id = ?, instance = ? WHERE id = ?",
      params: [p.txnId, p.recurringId, p.instance, bill.id],
    },
    ...(p.recurringId ? await learnRule(db, bill, p.recurringId) : []),
  ]);
}

/**
 * Brings open bills up to date with the register and the rules, oldest first: a bill already paid
 * (entered by hand, or before the bill was read) is marked paid; an unlinked one is linked when the
 * rules learned meanwhile match it. Run after every scan. Returns how many bills changed.
 */
export async function reconcileBills(db: Db): Promise<{ paid: number; linked: number }> {
  const open = (await listInboxBills(db, ["new", "linked"])).sort((a, b) => (a.receivedAt < b.receivedAt ? -1 : 1));
  const used = new Set<string>();
  let paid = 0;
  for (const bill of open) {
    const p = await findBillPayment(db, bill, used);
    if (!p) continue;
    used.add(p.txnId);
    await markBillPaid(db, bill, p);
    paid++;
  }
  let linked = 0;
  for (const bill of await listInboxBills(db, ["new"])) {
    if (await autoLink(db, bill)) linked++;
  }
  return { paid, linked };
}

/**
 * Takes a linked bill back to the unlinked list, where it waits for the user: it does not link
 * itself again. Rules learned from it stay, for the issuer's other bills.
 */
export async function unlinkBill(db: Db, billId: string): Promise<void> {
  await db.batch(unlinkStatements("id = ?", [billId]));
}

/** Marks a bill as not belonging to any recurring item (or not a bill at all). */
export async function ignoreBill(db: Db, billId: string): Promise<void> {
  await db.execute(
    "UPDATE inbox_bill SET status = 'ignored', recurring_id = NULL, instance = NULL WHERE id = ? AND status <> 'entered'",
    [billId]);
}

/** Brings an ignored bill back to the unlinked list. */
export async function restoreBill(db: Db, billId: string): Promise<void> {
  await db.execute("UPDATE inbox_bill SET status = 'new' WHERE id = ? AND status = 'ignored'", [billId]);
}

/**
 * Brings the ignored bill of a file back when the user adds that file again; true when there was
 * one. A slip for 0,00 stays ignored: there is nothing to pay.
 */
export async function restoreBillOfFile(db: Db, fileSha256: string): Promise<boolean> {
  const [b] = await db.select<{ id: string }>(
    "SELECT id FROM inbox_bill WHERE file_sha256 = ? AND status = 'ignored' AND amount IS NOT 0", [fileSha256]);
  if (b) await restoreBill(db, b.id);
  return !!b;
}

/**
 * Which bills the user has seen on the "Pristigli računi" screen: a setting per bill, not a column
 * of inbox_bill. Rows sync whole and the newer wins, so a column would let merely looking at the
 * list on one device undo a link made on another; and a new schema version would stop the sync to
 * devices that still run an older app. The key is SEEN_PREFIX (billMerge.ts) with the bill's id.
 */

/** Set once the bills from before "seen" existed were marked (see startBillsSeen). */
const SEEN_STARTED_KEY = "billsSeenStarted";
const MARK_SEEN = `INSERT INTO setting (key, value)
  SELECT '${SEEN_PREFIX}' || id, '1' FROM inbox_bill WHERE status IN ('new','linked')`;
/** Nothing is written, and so nothing is synced, for a bill already marked. */
const ONLY_NEW = "ON CONFLICT (key) DO NOTHING";

/** On opening the database: the bills that were there before "seen" existed count as seen, once. */
export async function startBillsSeen(db: Db): Promise<void> {
  if ((await db.select("SELECT 1 FROM setting WHERE key = ?", [SEEN_STARTED_KEY])).length) return;
  await db.batch([
    { sql: `${MARK_SEEN} ${ONLY_NEW}` },
    { sql: `INSERT INTO setting (key, value) VALUES (?, '1') ${ONLY_NEW}`, params: [SEEN_STARTED_KEY] },
  ]);
}

/** Marks open bills shown to the user as seen. True when any was not seen before. */
export async function markBillsSeen(db: Db, ids: readonly string[]): Promise<boolean> {
  const seen = new Set((await db.select<{ key: string }>(
    "SELECT key FROM setting WHERE substr(key, 1, ?) = ?", [SEEN_PREFIX.length, SEEN_PREFIX])).map((r) => r.key));
  const fresh = ids.filter((id) => !seen.has(SEEN_PREFIX + id));
  if (!fresh.length) return false;
  await db.batch(fresh.map((id) => ({ sql: `${MARK_SEEN} AND id = ? ${ONLY_NEW}`, params: [id] })));
  return true;
}

/**
 * Bills that need the user: not linked to a recurring item yet (seen or not), or linked but not
 * seen yet. A paid or ignored bill does not count. For the count next to "Pristigli računi".
 */
export async function countBillsToHandle(db: Db): Promise<number> {
  const [{ n }] = await db.select<{ n: number }>(
    `SELECT count(*) AS n FROM inbox_bill b
      WHERE b.status = 'new'
         OR (b.status = 'linked' AND NOT EXISTS (SELECT 1 FROM setting WHERE key = '${SEEN_PREFIX}' || b.id))`);
  return n;
}

export interface LinkedBill {
  billId: string;
  recurringId: string;
  instance: number;
  amount: Cents | null;
  dueDate: IsoDate | null;
  /** The bill is for the item's next instance: it can be entered now ("spremna za plaćanje"). */
  ready: boolean;
}

/** Linked, not yet entered bills of active items, for the Upcoming screen. */
export async function listLinkedBills(db: Db): Promise<LinkedBill[]> {
  const rows = await db.select<{
    id: string; recurring_id: string; instance: number; amount: number | null; due_date: string | null; next_instance: number;
  }>(
    `SELECT b.id, b.recurring_id, b.instance, b.amount, b.due_date, r.next_instance
       FROM inbox_bill b JOIN recurring r ON r.id = b.recurring_id
      WHERE b.status = 'linked' AND r.finished = 0 AND b.instance >= r.next_instance
      ORDER BY b.recurring_id, b.instance`);
  return rows.map((r) => ({
    billId: r.id, recurringId: r.recurring_id, instance: r.instance, amount: r.amount, dueDate: r.due_date,
    ready: r.instance === r.next_instance,
  }));
}

export interface TransactionBill {
  billId: string;
  /** The saved PDF (relative to the database folder), when there is one. */
  filePath: string | null;
  payeeName: string | null;
}

/**
 * Bills paid by the transactions of an account (transaction id → bill), so the register can open
 * the PDF of the bill a payment settled.
 */
export async function billsByTransaction(db: Db, accountId: string): Promise<Map<string, TransactionBill>> {
  const rows = await db.select<{ txn_id: string; id: string; file_path: string | null; payee_name: string | null }>(
    `SELECT b.txn_id, b.id, b.file_path, b.payee_name FROM inbox_bill b JOIN txn t ON t.id = b.txn_id
      WHERE t.account_id = ? AND b.status = 'entered' ORDER BY b.received_at`, [accountId]);
  return new Map(rows.map((r) => [r.txn_id, { billId: r.id, filePath: r.file_path, payeeName: r.payee_name }]));
}

/** The bill linked to a recurring item's next instance (ready to pay), or null. */
export async function getReadyBill(db: Db, recurringId: string): Promise<InboxBill | null> {
  const [r] = await db.select<BillRow>(
    `SELECT b.* FROM inbox_bill b JOIN recurring r ON r.id = b.recurring_id
      WHERE b.recurring_id = ? AND b.status = 'linked' AND b.instance = r.next_instance AND r.finished = 0
      ORDER BY b.received_at DESC LIMIT 1`, [recurringId]);
  return r ? toBill(r) : null;
}

export interface BillDraft {
  bill: InboxBill;
  /** The recurring instance as an editable transaction, with the bill's amount, split and reference. */
  draft: RecurringDraft;
  /** Things the user should know before entering (Croatian, shown in the UI). */
  notes: string[];
}

/**
 * The recurring draft for a linked bill: the template with the bill amount (sign of the
 * template), the split adjusted to it, and the reference added to the memo.
 */
export async function getBillDraft(db: Db, billId: string): Promise<BillDraft> {
  const bill = await getInboxBill(db, billId);
  if (!bill || bill.status !== "linked" || !bill.recurringId || bill.instance === null) {
    throw new Error("Račun nije povezan s ponavljajućom stavkom.");
  }
  const draft = await getRecurringDraft(db, bill.recurringId);
  if (!draft || bill.instance < draft.instance) throw new Error("Ova pojava je već unesena ili preskočena.");
  if (bill.instance > draft.instance) throw new Error("Prvo unesi raniju pojavu ove stavke.");
  return withBill(db, bill, draft);
}

/** An instance's draft with what the bill linked to it says. */
export async function withBill(db: Db, bill: InboxBill, draft: RecurringDraft): Promise<BillDraft> {
  const notes: string[] = [];
  const t = draft.input;
  const amount = bill.amount === null ? t.amount : (t.amount > 0 ? 1 : -1) * bill.amount;
  if (bill.amount === null) notes.push("Račun ne navodi iznos; ostavljen je iznos iz predloška.");
  let splits = t.splits;
  if (bill.splits) {
    splits = bill.splits.map((s) => ({ ...s }));
  } else if (t.splits.length && amount !== t.amount) {
    const [rule] = (await listBillRules(db, draft.recurringId)).filter((r) => !bill.iban || r.iban === bill.iban);
    const adjusted = adjustSplits(t.splits, amount, rule?.variableLine ?? null);
    if (adjusted) splits = adjusted;
    else notes.push("Raspodjelu splita treba ručno uskladiti s iznosom računa.");
  }
  const reference = formatHub3Reference({ model: bill.model ?? "", reference: bill.reference ?? "" });
  const memo = [t.memo, reference].filter(Boolean).join(" · ") || null;
  return { bill, draft: { ...draft, input: { ...t, amount, splits, memo } }, notes };
}

/**
 * The accounts (IBANs) that an item's bills went to so far, as its rules know them. A bill to
 * another one is not linked by itself (matchBill), and the app says so when the user links it.
 */
export async function knownBillAccounts(db: Db, recurringId: string): Promise<string[]> {
  return [...new Set((await listBillRules(db, recurringId)).map((r) => r.iban).filter((i): i is string => !!i))];
}

/**
 * A new recurring item for a bill that has none yet, to confirm in its form: monthly from the
 * bill's due date, with the payee, category and account that this database's history suggests (as
 * for a receipt). The bill's own description names one month, so it is not taken as the memo.
 */
export async function draftRecurringForBill(
  db: Db, billId: string, opts: { accountId: string; today: IsoDate },
): Promise<RecurringInput> {
  const bill = await getInboxBill(db, billId);
  if (!bill) throw new Error("Račun više ne postoji.");
  const issuer = (bill.payeeName ?? bill.sender?.replace(/<[^>]*>/, "").replace(/"/g, ""))?.trim() || null;
  const { input: s, payee } = await suggestReceiptExpense(db, {
    merchant: issuer, headerLines: issuer ? [issuer] : [], oib: null, date: null, time: null, total: bill.amount,
    payment: null, receiptNumber: null, jir: null, conflicts: [],
  }, opts);
  // A catch-all payee for a kind of shop is right for a receipt, not for who sends the bills.
  const known = payee.kind === "existing" && payee.via !== "kind";
  return {
    accountId: s.accountId,
    payeeId: known ? s.payeeId : null,
    payeeName: known ? s.payeeName : payeeNameFromMerchant(issuer),
    categoryId: s.categoryId,
    transferAccountId: null,
    amount: s.amount,
    memo: null,
    splits: s.splits,
    frequency: "monthly",
    interval: 1,
    nextDate: bill.dueDate ?? bill.receivedAt.slice(0, 10),
    endDate: null,
    remaining: null,
    autoEnterDays: null,
  };
}

/**
 * Recurring items to offer when linking a bill by hand: items whose rules partly match first,
 * then by payee name and amount.
 */
export async function suggestRecurringForBill(db: Db, billId: string): Promise<UpcomingBill[]> {
  const bill = await getInboxBill(db, billId);
  if (!bill) return [];
  const items = await listUpcoming(db);
  const match = matchBill(bill, await listBillRules(db));
  const ruled = match.candidates.map((c) => items.find((i) => i.id === c.recurringId)).filter((i) => i !== undefined);
  const rest = suggestRecurring(bill, items.filter((i) => !ruled.includes(i)));
  // Each item with the date of the instance this bill would take (nearest its due date).
  return Promise.all([...ruled, ...rest].map(async (i) => {
    const free = bill.dueDate ? await instanceForBill(db, i.id, bill) : null;
    return free ? { ...i, dueDate: free.date } : i;
  }));
}
