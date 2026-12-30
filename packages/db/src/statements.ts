import {
  addDays, adjustSplits, checkBalance, isTellingKey, matchPayments, merchantKey, merchantName, plainWords, sellerKeys,
  type BalanceCheck, type Cents, type DueItem, type IsoDate, type Payment, type PaymentMatch, type Statement as BankStatement, type StatementRow,
} from "@money/core";
import { getInboxBill, listBillRules, listLinkedBills, reconcileBills, withBill } from "./bills.ts";
import { CATEGORY_PARENTS, CATEGORY_PATH } from "./categoryTree.ts";
import type { Db, SqlValue, Statement } from "./driver.ts";
import { listUpcomingInstances, type UpcomingInstance } from "./instances.ts";
import { getRecurringDraft } from "./recurring.ts";
import {
  dropSetting, IMPORT_PREFIX, loadSettings, oppositeKey, parseRule, putSetting, RULE_PREFIX, ruleKey, ruleValue, type StatementRule,
} from "./statementRules.ts";
import { findPayee, loadPayees, usualCategory, type FoundPayee } from "./suggest.ts";
import { derivedId } from "./sync.ts";
import { deletionStatements, getTransaction, newId, transactionStatements, type SplitInput, type TransactionInput } from "./write.ts";

/**
 * Importing a bank statement into an account: what each of its rows is (reviewStatement), writing
 * what the user confirmed (importStatement), and taking an import back (undoStatementImport).
 *
 * An import leaves a record, a setting that says what each row became. A row in a record is never
 * offered as new again, also when its transaction was deleted since. A record is not changed once
 * it is written: what was left undecided comes with the next import of the same file, as a record
 * of its own. Ids are made from the account and the row, so the same statement imported on two
 * devices before they sync becomes one set of transactions.
 */

// ---------- the record ----------

/** What a row became: a new transaction, one that was there, nothing, a recurring item's, a part of the rounding up. */
type RowKind = "new" | "match" | "skip" | "recurring" | "round";

interface RecordRow {
  /** Fingerprint. */
  f: string;
  /** Amount, date and description, as on the statement. */
  a: Cents;
  d: IsoDate;
  t: string;
  /** Its transaction. */
  x: string | null;
  k: RowKind;
}

interface AmountChange {
  id: string;
  was: { amount: Cents; splits: SplitInput[] };
  is: Cents;
}

interface ImportRecord {
  v: 1;
  accountId: string;
  /** ISO time. */
  at: string;
  format: string;
  from: IsoDate;
  to: IsoDate;
  startBalance: Cents | null;
  endBalance: Cents | null;
  rows: RecordRow[];
  undo: {
    /** Rules before and after, by settings key. */
    rules: { key: string; was: string | null; is: string }[];
    /** Payees added. */
    payees: string[];
    /** Transactions that took the amount of their row. */
    amounts: AmountChange[];
    /** Instances entered, with the change made to them before (data of recurring_instance). */
    recurring: { id: string; instance: number; txn: string; override: { date: string; amount: number; data_json: string } | null }[];
    opening: { was: Cents; is: Cents } | null;
  };
}

function parseRecord(value: string): ImportRecord | null {
  try {
    const r = JSON.parse(value) as ImportRecord;
    return Array.isArray(r.rows) && r.accountId ? r : null;
  } catch {
    return null;
  }
}

/** Records of an account's imports, oldest first. */
async function loadRecords(db: Db, accountId: string): Promise<{ id: string; record: ImportRecord }[]> {
  return [...await loadSettings(db, IMPORT_PREFIX)]
    .map(([key, value]) => ({ id: key.slice(IMPORT_PREFIX.length), record: parseRecord(value) }))
    .filter((r): r is { id: string; record: ImportRecord } => r.record?.accountId === accountId)
    .sort((a, b) => (a.record.at < b.record.at ? -1 : a.record.at > b.record.at ? 1 : a.id < b.id ? -1 : 1));
}

// ---------- the review ----------

export interface StatementTxn {
  id: string;
  date: IsoDate;
  amount: Cents;
  payeeId: string | null;
  payee: string | null;
  /** Category path, "[Account]" for a transfer, "(split)" for a split. */
  category: string | null;
  transferAccountId: string | null;
  recurring: boolean;
}

/** What a new transaction for a row would be. */
export interface StatementSuggestion {
  payeeId: string | null;
  /** An existing payee's name, or that of a new one. */
  payeeName: string | null;
  categoryId: string | null;
  transferAccountId: string | null;
  splits: SplitInput[];
  /** The remembered or usual split does not fit this amount: the user has to split it. */
  needsSplit: boolean;
  /** Its lines then, to start from. */
  template: SplitInput[];
  /** What it comes from: a choice remembered for this description, the payee's history, the kind of shop. */
  from: "rule" | "history" | "shop" | null;
}

export interface StatementDue {
  recurringId: string;
  payee: string | null;
  category: string | null;
  dueDate: IsoDate;
  /** What the item (or its bill) says. */
  amount: Cents;
  /** Its split does not fit the row's amount: the user has to split it. */
  needsSplit: boolean;
  /** Its lines then, to start from. */
  template: SplitInput[];
}

/**
 * - "imported": on an earlier statement; its transaction is there.
 * - "skipped": on an earlier statement, but left out then, or its transaction was deleted since.
 * - "roundUp": rounding up of card payments, imported together.
 * - "entered": the transaction `txn` is this row.
 * - "maybe": `txn` may be this row; the user says.
 * - "due": the payment of an upcoming item; `sure` when the amount is the same too.
 * - "new": none of these.
 */
export type StatementState = "imported" | "skipped" | "roundUp" | "entered" | "maybe" | "due" | "new";

export interface ReviewRow {
  row: StatementRow;
  state: StatementState;
  sure: boolean;
  /** Settings key under which a choice for this description is remembered; null when it says too little. */
  ruleKey: string | null;
  /** The transaction of an imported row. */
  importedAs: string | null;
  /** Of "imported" (unless its date was changed a lot), "entered" and "maybe". */
  txn: StatementTxn | null;
  /** The transaction can take this row's amount. */
  canTakeAmount: boolean;
  due: StatementDue | null;
  suggestion: StatementSuggestion;
}

export interface StatementReview {
  accountId: string;
  rows: ReviewRow[];
  /** Account the rounding up goes to, when it is known. */
  roundUpAccountId: string | null;
  /** The account has no transactions yet: its opening balance can be set. */
  empty: boolean;
  /** For the balance (see statementBalance). */
  opening: Cents;
  txns: { id: string; date: IsoDate; amount: Cents; payee: string | null }[];
  /** Rows of earlier statements that are not on this one, summed by transaction. */
  earlier: Map<string, Cents>;
  /** What the review was made from; importStatement refuses when it changed meanwhile. */
  stamp: string;
}

/** Transactions this far around a statement are looked at. */
const DAYS_AROUND = 8;
const MATCHED_BY: readonly FoundPayee["via"][] = ["learned", "name"];

async function loadTxns(db: Db, accountId: string, from: IsoDate, to: IsoDate): Promise<StatementTxn[]> {
  const rows = await db.select<{
    id: string; date: string; amount: number; payee_id: string | null; payee: string | null; path: string | null;
    transfer_account_id: string | null; transfer: string | null; recurring_id: string | null; split: number;
  }>(
    `SELECT t.id, t.date, t.amount, t.payee_id, y.name AS payee, t.transfer_account_id, o.name AS transfer, t.recurring_id,
            EXISTS (SELECT 1 FROM txn_split s WHERE s.transaction_id = t.id) AS split,
            CASE WHEN c.id IS NULL THEN NULL ELSE ${CATEGORY_PATH} END AS path
       FROM txn t LEFT JOIN payee y ON y.id = t.payee_id LEFT JOIN account o ON o.id = t.transfer_account_id
       LEFT JOIN category c ON c.id = t.category_id ${CATEGORY_PARENTS}
      WHERE t.account_id = ? AND t.date BETWEEN ? AND ? ORDER BY t.date, t.seq`, [accountId, from, to]);
  return rows.map((t) => ({
    id: t.id, date: t.date, amount: t.amount, payeeId: t.payee_id, payee: t.payee, transferAccountId: t.transfer_account_id,
    category: t.transfer ? `[${t.transfer}]` : t.split ? "(split)" : t.path, recurring: t.recurring_id !== null,
  }));
}

/** The span of the register a statement is compared with. */
function span(statement: BankStatement): { from: IsoDate; to: IsoDate } {
  const dates = statement.rows.flatMap((r) => [r.date, r.booked]).sort();
  return { from: addDays(dates[0], -DAYS_AROUND), to: addDays(dates[dates.length - 1], DAYS_AROUND) };
}

/** Everything of the database a review and its import depend on, as a text to compare. */
async function stampOf(db: Db, statement: BankStatement, accountId: string): Promise<string> {
  const { from, to } = span(statement);
  const txns = await db.select(
    `SELECT id, date, amount, payee_id, transfer_account_id FROM txn WHERE account_id = ? AND date BETWEEN ? AND ? ORDER BY id`, [accountId, from, to]);
  const recurring = await db.select("SELECT id, next_instance, finished FROM recurring WHERE account_id = ? ORDER BY id", [accountId]);
  const imports = await db.select("SELECT key FROM setting WHERE substr(key, 1, ?) = ? ORDER BY key", [IMPORT_PREFIX.length, IMPORT_PREFIX]);
  return JSON.stringify([txns, recurring, imports]);
}

/** What each row of a statement is in this account. Nothing is written. */
export async function reviewStatement(db: Db, statement: BankStatement, accountId: string, today: IsoDate): Promise<StatementReview> {
  const stamp = await stampOf(db, statement, accountId);
  const [account] = await db.select<{ opening_balance: number }>("SELECT opening_balance FROM account WHERE id = ?", [accountId]);
  if (!account) throw new Error("Račun ne postoji.");
  const all = await db.select<{ id: string; date: string; amount: number; payee: string | null }>(
    "SELECT t.id, t.date, t.amount, p.name AS payee FROM txn t LEFT JOIN payee p ON p.id = t.payee_id WHERE t.account_id = ?", [accountId]);
  const here = new Set(all.map((t) => t.id));

  // ----- earlier statements; of a row in two records the later one counts
  const before = new Map<string, RecordRow>();
  for (const { record } of await loadRecords(db, accountId)) for (const r of record.rows) before.set(r.f, r);
  const prints = new Set(statement.rows.map((r) => r.fingerprint));
  const earlier = new Map<string, Cents>();
  for (const r of before.values()) if (r.x && !prints.has(r.f)) earlier.set(r.x, (earlier.get(r.x) ?? 0) + r.a);
  const taken = new Set([...before.values()].map((r) => r.x));

  const { from, to } = span(statement);
  const txns = await loadTxns(db, accountId, from, to);
  const txnById = new Map(txns.map((t) => [t.id, t]));

  // ----- suggestions
  const suggest = await suggester(db, accountId, today);
  const rows: ReviewRow[] = [];
  const open: { review: ReviewRow; payment: Payment }[] = [];
  for (const row of statement.rows) {
    const known = before.get(row.fingerprint);
    const { suggestion, payeeId } = await suggest(row);
    const review: ReviewRow = {
      row, sure: false, importedAs: null, txn: null, canTakeAmount: false, due: null, suggestion,
      ruleKey: isTellingKey(merchantKey(row.party)) ? ruleKey(row.amount, row.party) : null,
      state: known ? (known.x && here.has(known.x) ? "imported" : "skipped") : row.roundUp ? "roundUp" : "new",
    };
    if (review.state === "imported") {
      review.importedAs = known!.x;
      review.txn = txnById.get(known!.x!) ?? null;
    }
    rows.push(review);
    if (review.state === "new") {
      open.push({
        review,
        payment: {
          date: row.date, booked: row.booked, bookedOnly: row.bookedOnly, amount: row.amount, name: merchantName(row.party) ?? row.party,
          payeeId, transferAccountId: suggestion.transferAccountId, transfer: row.transfer,
        },
      });
    }
  }

  // ----- what is there already, and what is due
  const instances = (await listUpcomingInstances(db, to)).filter((i) => i.accountId === accountId);
  const bills = new Map((await listLinkedBills(db)).map((b) => [`${b.recurringId}:${b.instance}`, b.amount]));
  const dueAmount = (i: UpcomingInstance): Cents => {
    const bill = bills.get(`${i.recurringId}:${i.instance}`);
    return bill ? Math.sign(i.amount) * bill : i.amount;
  };
  const due: DueItem[] = instances.map((i) => ({
    recurringId: i.recurringId, instance: i.instance, date: i.dueDate, amount: dueAmount(i),
    payeeId: i.payeeId, payee: i.payee, transferAccountId: i.transferAccountId,
  }));
  const matches = matchPayments(open.map((o) => o.payment), txns.filter((t) => !taken.has(t.id)), due);
  for (const [i, { review }] of open.entries()) await applyMatch(review, matches[i]);

  async function applyMatch(review: ReviewRow, m: PaymentMatch | null): Promise<void> {
    if (!m) return;
    review.sure = m.sure;
    if (m.kind === "entered") {
      review.state = m.sure ? "entered" : "maybe";
      review.txn = txnById.get(m.txnId)!;
      review.canTakeAmount = review.txn.amount !== review.row.amount && (await withAmount(db, m.txnId, review.row.amount)) !== null;
      return;
    }
    const instance = instances.find((x) => x.recurringId === m.recurringId && x.instance === m.instance)!;
    review.state = "due";
    const { needsSplit, template } = await dueInput(db, m.recurringId, m.instance, review.row);
    review.due = {
      recurringId: m.recurringId, payee: instance.payee, category: instance.category, dueDate: instance.dueDate, amount: dueAmount(instance),
      needsSplit, template,
    };
  }

  const roundUp = rows.find((r) => r.row.roundUp);
  return {
    accountId, rows, stamp, earlier, txns: all, empty: !all.length, opening: account.opening_balance,
    roundUpAccountId: roundUp?.suggestion.transferAccountId ?? null,
  };
}

/** Suggests payee and category for rows; what it looked up for one it keeps for the others. */
async function suggester(db: Db, accountId: string, today: IsoDate) {
  const payees = await loadPayees(db);
  const payeeNames = new Map((await db.select<{ id: string; name: string }>("SELECT id, name FROM payee")).map((p) => [p.id, p.name]));
  const categories = new Set((await db.select<{ id: string }>("SELECT id FROM category")).map((c) => c.id));
  const accounts = new Set((await db.select<{ id: string }>("SELECT id FROM account WHERE id <> ?", [accountId])).map((a) => a.id));
  const rules = new Map([...await loadSettings(db, RULE_PREFIX)].map(([key, value]) => [key, parseRule(value)]));
  const found = new Map<string, FoundPayee>();

  /** What of a rule still is in the database. */
  const valid = (r: StatementRule | null | undefined): StatementRule | null => r ? {
    ...r,
    payeeId: r.payeeId && payeeNames.has(r.payeeId) ? r.payeeId : null,
    categoryId: r.categoryId && categories.has(r.categoryId) ? r.categoryId : null,
    transferAccountId: r.transferAccountId && accounts.has(r.transferAccountId) ? r.transferAccountId : null,
    splits: r.splits.every((l) => l.categoryId && categories.has(l.categoryId)) ? r.splits : [],
  } : null;

  return async (row: StatementRow): Promise<{ suggestion: StatementSuggestion; payeeId: string | null }> => {
    const key = ruleKey(row.amount, row.party);
    const rule = valid(rules.get(key));
    const s: StatementSuggestion = {
      payeeId: rule?.payeeId ?? null, payeeName: null, categoryId: rule?.categoryId ?? null, transferAccountId: rule?.transferAccountId ?? null,
      splits: [], needsSplit: false, template: [], from: null,
    };
    if (rule && (rule.payeeId || rule.categoryId || rule.transferAccountId || rule.splits.length)) s.from = "rule";
    if (rule?.splits.length) {
      const lines = adjustSplits(rule.splits, row.amount);
      if (lines) s.splits = lines;
      else {
        s.needsSplit = true;
        s.template = rule.splits;
      }
    }
    // A refund is from whom the purchase was.
    let sure: string | null = s.payeeId;
    if (!s.payeeId) sure = s.payeeId = valid(rules.get(oppositeKey(key)))?.payeeId ?? null;
    const name = merchantName(row.party);
    let shopCategory: string | null = null;
    if (!s.payeeId && !s.transferAccountId && name) {
      const cacheKey = `${row.transfer}:${name}`;
      let f = found.get(cacheKey);
      if (!f) {
        f = await findPayee(db, payees, { keys: sellerKeys({ oib: null, merchant: name }), lines: [name], merchant: name, today });
        // Money sent to a person is no purchase in a shop, whatever their name.
        // Nor is someone with the same surname the same person.
        if (row.transfer && (f.via === "kind" || (f.via === "name" && !sameName(name, f.found!.name)))) f = { found: null, shop: null, shopCategory: null };
        found.set(cacheKey, f);
      }
      s.payeeId = f.found?.id ?? null;
      if (MATCHED_BY.includes(f.via)) sure = s.payeeId;
      shopCategory = row.amount < 0 ? f.shopCategory : null;
      if (!s.payeeId) s.payeeName = name;
    }
    if (s.payeeId) s.payeeName = payeeNames.get(s.payeeId) ?? null;
    if (s.payeeId && !s.transferAccountId && !s.categoryId && !s.splits.length && !s.needsSplit) {
      const sign = row.amount < 0 ? -1 : 1;
      let usual = await usualCategory(db, s.payeeId, sign, row.amount);
      // The first refund from a shop: the category of its purchases.
      if (sign > 0 && !usual.categoryId && !usual.splits.length && !row.transfer) usual = await usualCategory(db, s.payeeId, -1, row.amount);
      s.categoryId = usual.categoryId;
      s.splits = usual.splits;
      if (usual.categoryId || usual.splits.length) s.from ??= "history";
    }
    if (!s.transferAccountId && !s.categoryId && !s.splits.length && !s.needsSplit && shopCategory) {
      s.categoryId = shopCategory;
      s.from ??= "shop";
    }
    return { suggestion: s, payeeId: sure };
  };
}

/** An entered transaction with another amount; null when it is not to be changed or its split does not fit. */
async function withAmount(db: Db, id: string, amount: Cents): Promise<TransactionInput | null> {
  const t = await getTransaction(db, id);
  if (!t || (await db.select("SELECT 1 FROM holding_txn WHERE cash_txn_id = ?", [id])).length) return null;
  const splits = adjustSplits(t.splits, amount);
  return splits && { ...t, amount, splits };
}

/** The transaction an instance is entered as, with the amount and date of a row of the statement. */
async function dueInput(
  db: Db, recurringId: string, instance: number, row: StatementRow,
): Promise<{ input: TransactionInput; needsSplit: boolean; template: SplitInput[] }> {
  let draft = await getRecurringDraft(db, recurringId, instance);
  if (!draft) throw new Error("Ova pojava je već unesena ili preskočena.");
  const [linked] = await db.select<{ id: string }>(
    "SELECT id FROM inbox_bill WHERE recurring_id = ? AND instance = ? AND status = 'linked' ORDER BY received_at DESC LIMIT 1", [recurringId, instance]);
  const bill = linked && await getInboxBill(db, linked.id);
  if (bill) draft = (await withBill(db, bill, draft)).draft;
  const variable = (await listBillRules(db, recurringId))[0]?.variableLine ?? null;
  const splits = adjustSplits(draft.input.splits, row.amount, variable);
  return { input: { ...draft.input, date: row.date, amount: row.amount, splits: splits ?? [] }, needsSplit: !splits, template: splits ? [] : draft.input.splits };
}

// ---------- what the user chose ----------

export type StatementChoice =
  | {
    kind: "new"; payeeId: string | null; payeeName: string | null; categoryId: string | null; transferAccountId: string | null;
    splits: SplitInput[];
    /** Suggest the same for the next payment with this description. */
    remember: boolean;
  }
  /** The row is a transaction that is there; `takeAmount`: which gets the amount of the statement. */
  | { kind: "match"; txnId: string; takeAmount: boolean }
  /** Enter an upcoming item (its next instance); `splits` when the item's own do not fit. */
  | { kind: "due"; recurringId: string; splits: SplitInput[] | null }
  /** A part of the monthly transfer of the rounding up. */
  | { kind: "round" }
  /** Not to be entered, nor offered again. */
  | { kind: "skip" };

/** Choices by the row's index. A row without one waits: it is not written and is offered the next time. */
export type StatementChoices = ReadonlyMap<number, StatementChoice>;

/** What is chosen for a row before the user does anything; null when the user has to decide. */
export function defaultChoice(r: ReviewRow): StatementChoice | null {
  const s = r.suggestion;
  switch (r.state) {
    case "entered": return { kind: "match", txnId: r.txn!.id, takeAmount: false };
    case "due": return r.sure && !r.due!.needsSplit ? { kind: "due", recurringId: r.due!.recurringId, splits: null } : null;
    case "new": return s.needsSplit || (r.row.transfer && s.from !== "rule") ? null : newChoice(r);
    case "roundUp": return s.transferAccountId ? { kind: "round" } : null;
    default: return null;
  }
}

/** A new transaction as suggested. */
export function newChoice(r: ReviewRow): StatementChoice & { kind: "new" } {
  const { payeeId, payeeName, categoryId, transferAccountId, splits } = r.suggestion;
  return { kind: "new", payeeId, payeeName, categoryId, transferAccountId, splits, remember: r.ruleKey !== null };
}

/** The account's balance after the import against the statement's; null when the statement has no balance. */
export function statementBalance(statement: BankStatement, review: StatementReview, choices: StatementChoices): BalanceCheck | null {
  if (statement.startBalance === null || statement.endBalance === null) return null;
  const corrected = new Map<string, Cents>();
  const rows = review.rows.map((r) => {
    const c = choices.get(r.row.index);
    if (c?.kind === "match" && c.takeAmount) corrected.set(c.txnId, r.row.amount);
    const txn = c ? (c.kind === "match" ? c.txnId : c.kind === "skip" ? null : "new" as const) : r.importedAs;
    return { amount: r.row.amount, txn };
  });
  return checkBalance({
    opening: review.opening, txns: review.txns, start: statement.startBalance, end: statement.endBalance,
    from: statement.from, to: statement.to, rows, earlier: review.earlier, corrected,
  });
}

// ---------- writing ----------

export interface ImportOptions {
  /** Account the rounding up goes to. */
  roundUpAccountId?: string | null;
  /** Memo of its monthly transfers. */
  roundUpMemo?: string;
  /** Opening balance to set, for an account that has no transactions. */
  openingBalance?: Cents | null;
}

export interface StatementImportResult {
  importId: string;
  /** Transactions entered (a month of rounding up is one). */
  written: number;
  /** Rows found entered already. */
  matched: number;
}

const inChunks = <T>(list: readonly T[], size = 400): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** Writes what was chosen, all of it or nothing. */
export async function importStatement(
  db: Db, statement: BankStatement, review: StatementReview, choices: StatementChoices, opts: ImportOptions = {},
): Promise<StatementImportResult> {
  const { accountId } = review;
  if ((await stampOf(db, statement, accountId)) !== review.stamp) {
    throw new Error("Račun se u međuvremenu promijenio. Provjeri stavke još jednom.");
  }
  // Oldest first: they keep that order within a day of the register.
  const chosen = review.rows.flatMap((r) => {
    const choice = choices.get(r.row.index);
    return choice ? [{ ...r, choice }] : [];
  }).sort((a, b) => (a.row.started < b.row.started ? -1 : a.row.started > b.row.started ? 1 : a.row.index - b.row.index));
  if (!chosen.length) throw new Error("Nijedna stavka nije spremna za upis.");

  const stmts: Statement[] = [];
  const undo: ImportRecord["undo"] = { rules: [], payees: [], amounts: [], recurring: [], opening: null };
  const recorded: RecordRow[] = [];
  const done = (row: StatementRow, k: RowKind, x: string | null) =>
    recorded.push({ f: row.fingerprint, a: row.amount, d: row.date, t: row.description, x, k });
  const entered = new Set<string>();

  // ----- ids: the same on every device, unless one is in use
  const wanted = new Map<string, { txn: string; peer: string }>();
  const idsFor = async (name: string) => {
    const at = `money-statement:${accountId}:${name}`;
    wanted.set(name, { txn: await derivedId(`${at}:txn`), peer: await derivedId(`${at}:peer`) });
  };
  const monthOf = (r: StatementRow) => `round:${r.date.slice(0, 7)}`;
  const rounds = new Map<string, StatementRow[]>();
  for (const { row, choice } of chosen) {
    if (choice.kind === "new") await idsFor(row.fingerprint);
    if (choice.kind === "round") rounds.set(monthOf(row), [...(rounds.get(monthOf(row)) ?? []), row]);
  }
  for (const [, rows] of rounds) await idsFor(`round:${rows[0].fingerprint}`);
  const used = new Set<string>();
  for (const chunk of inChunks([...wanted.values()].flatMap((w) => [w.txn, w.peer]))) {
    const rows = await db.select<{ id: string }>(`SELECT id FROM txn WHERE id IN (${chunk.map(() => "?").join(",")})`, chunk);
    for (const r of rows) used.add(r.id);
  }
  const ids = (name: string) => {
    const w = wanted.get(name)!;
    return used.has(w.txn) || used.has(w.peer) ? { txn: newId(), peer: newId() } : w;
  };

  // ----- payees: one that several rows need is added once
  const byName = new Map<string, string>();
  const payeeFor = async (c: StatementChoice & { kind: "new" }): Promise<string | null> => {
    const name = c.payeeName?.trim();
    if (c.payeeId || !name) return c.payeeId;
    const known = byName.get(name.toLowerCase());
    if (known) return known;
    const [there] = await db.select<{ id: string }>("SELECT id FROM payee WHERE lower(name) = lower(?) ORDER BY hidden LIMIT 1", [name]);
    let id = there?.id;
    if (!id) {
      id = await derivedId(`money-statement-payee:${name.toLowerCase()}`);
      if ((await db.select("SELECT 1 FROM payee WHERE id = ?", [id])).length) id = newId();
      stmts.push({ sql: "INSERT INTO payee (id, name, hidden) VALUES (?, ?, 0)", params: [id, name] });
      undo.payees.push(id);
    }
    byName.set(name.toLowerCase(), id);
    return id;
  };

  if (opts.openingBalance != null) {
    if (!review.empty) throw new Error("Početni saldo može se postaviti samo računu bez transakcija.");
    stmts.push({ sql: "UPDATE account SET opening_balance = ? WHERE id = ?", params: [opts.openingBalance, accountId] });
    undo.opening = { was: review.opening, is: opts.openingBalance };
  }

  // ----- the rows
  const learned = new Map<string, Learned[]>();
  const learn = (key: string | null, l: Learned) => { if (key) learned.set(key, [...(learned.get(key) ?? []), l]); };
  const instances = new Map<string, number>();
  for (const { row, choice, ruleKey: key, state, txn, sure } of chosen) {
    if (choice.kind === "skip") done(row, "skip", null);
    else if (choice.kind === "new") {
      const payeeId = await payeeFor(choice);
      const t: TransactionInput = {
        accountId, date: row.date, amount: row.amount, payeeId, payeeName: null, categoryId: choice.splits.length ? null : choice.categoryId,
        transferAccountId: choice.transferAccountId, memo: null, number: null, splits: choice.splits,
      };
      const made = await transactionStatements(db, t, { ids: ids(row.fingerprint) });
      stmts.push(...made.stmts);
      entered.add(made.id);
      done(row, "new", made.id);
      if (choice.remember) {
        learn(key, {
          payeeId, categoryId: t.categoryId, transferAccountId: t.transferAccountId, splits: t.splits, example: row.description, weak: false,
        });
      }
    } else if (choice.kind === "match") {
      done(row, "match", choice.txnId);
      if (choice.takeAmount) {
        const was = await getTransaction(db, choice.txnId);
        const next = await withAmount(db, choice.txnId, row.amount);
        if (!was || !next) throw new Error("Iznos ove stavke ne može se promijeniti. Promijeni ga na računu.");
        stmts.push(...(await transactionStatements(db, next)).stmts);
        undo.amounts.push({ id: choice.txnId, was: { amount: was.amount, splits: was.splits }, is: row.amount });
      }
      // The user said that this description is that payee.
      if (state === "maybe" && !sure && txn && (txn.payeeId || txn.transferAccountId)) {
        learn(key, {
          payeeId: txn.payeeId, categoryId: null, transferAccountId: txn.transferAccountId, splits: [], example: row.description, weak: true,
        });
      }
    } else if (choice.kind === "due") {
      const [item] = await db.select<{ next_instance: number }>("SELECT next_instance FROM recurring WHERE id = ?", [choice.recurringId]);
      if (!item) throw new Error("Ponavljajuća stavka ne postoji.");
      const enteredBefore = instances.get(choice.recurringId) ?? 0;
      const instance = item.next_instance + enteredBefore;
      instances.set(choice.recurringId, enteredBefore + 1);
      const { input, needsSplit } = await dueInput(db, choice.recurringId, instance, row);
      if (needsSplit && !choice.splits) throw new Error("Raspodjelu splita treba ručno uskladiti s iznosom.");
      const [override] = await db.select<{ date: string; amount: number; data_json: string }>(
        "SELECT date, amount, data_json FROM recurring_instance WHERE recurring_id = ? AND instance = ?", [choice.recurringId, instance]);
      const made = await transactionStatements(db, choice.splits ? { ...input, categoryId: null, splits: choice.splits } : input, { enteredBefore });
      stmts.push(...made.stmts);
      entered.add(made.id);
      undo.recurring.push({ id: choice.recurringId, instance, txn: made.id, override: override ?? null });
      done(row, "recurring", made.id);
    }
  }

  // ----- the rounding up: one transfer a month, which grows when the next statement brings more of it
  if (rounds.size) {
    const to = opts.roundUpAccountId;
    if (!to) throw new Error("Odaberi račun na koji ide zaokruživanje.");
    const records = await loadRecords(db, accountId);
    for (const [month, rows] of rounds) {
      const sum = rows.reduce((s, r) => s + r.amount, 0);
      const date = rows[rows.length - 1].date;
      const there = await monthlyRound(db, records, month, to);
      const made = await transactionStatements(db, there
        ? { ...there, amount: there.amount + sum, date: date > there.date ? date : there.date }
        : {
          accountId, date, amount: sum, payeeId: null, payeeName: null, categoryId: null, transferAccountId: to,
          memo: opts.roundUpMemo ?? null, number: null, splits: [],
        }, { ids: ids(`round:${rows[0].fingerprint}`) });
      stmts.push(...made.stmts);
      entered.add(made.id);
      for (const r of rows) done(r, "round", made.id);
      learn(isTellingKey(merchantKey(rows[0].party)) ? ruleKey(rows[0].amount, rows[0].party) : null,
        { payeeId: null, categoryId: null, transferAccountId: to, splits: [], example: rows[0].description, weak: false });
    }
  }

  // ----- rules
  const rules = await loadSettings(db, RULE_PREFIX);
  for (const [key, list] of learned) {
    const was = rules.get(key) ?? null;
    const rule = commonRule(list);
    if (!rule || (list.every((l) => l.weak) && was)) continue;
    const old = parseRule(was);
    const is = ruleValue({ ...rule, example: old?.example || rule.example });
    if (is === was) continue;
    stmts.push(putSetting(key, is));
    undo.rules.push({ key, was, is });
  }

  // ----- the record, last: whatever is changed after it was changed by the user (see undoPreview)
  const record: ImportRecord = {
    v: 1, accountId, at: new Date().toISOString(), format: statement.format, from: statement.from, to: statement.to,
    startBalance: statement.startBalance, endBalance: statement.endBalance, rows: recorded, undo,
  };
  let importId = await derivedId(`money-statement-import:${accountId}:${recorded.map((r) => r.f).sort().join("\n")}`);
  if ((await db.select("SELECT 1 FROM setting WHERE key = ?", [IMPORT_PREFIX + importId])).length) importId = newId();
  stmts.push(putSetting(IMPORT_PREFIX + importId, JSON.stringify(record)));
  await db.batch(stmts);

  // Bills that these payments settled. The import is done; bills are looked at again after every scan.
  await reconcileBills(db).catch((e: unknown) => console.warn("bills not reconciled", e));
  return { importId, written: entered.size, matched: recorded.filter((r) => r.k === "match").length };
}

interface Learned extends StatementRule {
  /** From a transaction that was there, not from a choice of payee: does not replace a rule. */
  weak: boolean;
}

/** What rows with one description have in common: another payee each says nothing, another category only the payee. */
function commonRule(list: readonly Learned[]): StatementRule | null {
  const strong = list.filter((l) => !l.weak);
  const all = strong.length ? strong : list;
  const last = all[all.length - 1];
  if (all.some((l) => l.payeeId !== last.payeeId || l.transferAccountId !== last.transferAccountId)) return null;
  const categories = (l: Learned) => JSON.stringify([l.categoryId, l.splits.map((s) => s.categoryId)]);
  const same = all.every((l) => categories(l) === categories(last));
  const rule: StatementRule = {
    payeeId: last.payeeId, transferAccountId: last.transferAccountId, example: last.example,
    categoryId: same ? last.categoryId : null, splits: same ? last.splits : [],
  };
  return rule.payeeId || rule.transferAccountId || rule.categoryId || rule.splits.length ? rule : null;
}

/** The transfer that earlier imports made of a month's rounding up, when the user has not changed it. */
async function monthlyRound(
  db: Db, records: readonly { record: ImportRecord }[], month: string, to: string,
): Promise<TransactionInput | null> {
  const rows = records.flatMap((r) => r.record.rows).filter((r) => r.k === "round" && r.x);
  for (const id of new Set(rows.filter((r) => `round:${r.d.slice(0, 7)}` === month).map((r) => r.x!))) {
    const t = await getTransaction(db, id);
    const sum = rows.filter((r) => r.x === id).reduce((s, r) => s + r.a, 0);
    if (t && t.transferAccountId === to && t.amount === sum) return t;
  }
  return null;
}

// ---------- earlier imports ----------

export interface StatementImport {
  id: string;
  /** ISO time. */
  at: string;
  from: IsoDate;
  to: IsoDate;
  /** The bank of the statement (see StatementFormat). */
  format: string;
  /** Transactions it made (one a month for the rounding up). */
  entered: number;
  /** Rows that were entered already, and those left out. */
  matched: number;
  skipped: number;
}

/** Statements imported into an account, newest first. */
export async function listStatementImports(db: Db, accountId: string): Promise<StatementImport[]> {
  return (await loadRecords(db, accountId)).reverse().map(({ id, record: r }) => {
    const count = (kind: RowKind) => r.rows.filter((x) => x.k === kind).length;
    const entered = new Set(r.rows.filter((x) => ["new", "recurring", "round"].includes(x.k)).map((x) => x.x)).size;
    return { id, at: r.at, from: r.from, to: r.to, format: r.format, entered, matched: count("match"), skipped: count("skip") };
  });
}

/** What the bank called each imported transaction of an account (not the monthly rounding up). */
export async function statementDescriptions(db: Db, accountId: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const { record } of await loadRecords(db, accountId)) {
    for (const r of record.rows) if (r.x && r.k !== "round") out.set(r.x, r.t);
  }
  return out;
}

async function loadImport(db: Db, importId: string): Promise<{ record: ImportRecord; others: ImportRecord[] }> {
  const [row] = await db.select<{ value: string }>("SELECT value FROM setting WHERE key = ?", [IMPORT_PREFIX + importId]);
  const record = row && parseRecord(row.value);
  if (!record) throw new Error("Ovaj uvoz više ne postoji.");
  return { record, others: (await loadRecords(db, record.accountId)).filter((r) => r.id !== importId).map((r) => r.record) };
}

export interface UndoPreview {
  /** Transactions the import made that are still there. */
  created: number;
  /** Those of them that the user changed since, or attached a photo to. */
  changed: StatementTxn[];
}

/** Transactions an import made that are still there, and which of them it made alone. */
async function madeBy(db: Db, importId: string, record: ImportRecord, others: readonly ImportRecord[]) {
  const rows = record.rows.filter((r) => r.x && (r.k === "new" || r.k === "recurring" || r.k === "round"));
  const shared = new Set(others.flatMap((o) => o.rows.filter((r) => r.k === "round").map((r) => r.x)));
  const ids = [...new Set(rows.map((r) => r.x!))];
  const there: { id: string; peer: string | null; changed: boolean }[] = [];
  for (const chunk of inChunks(ids)) {
    const params: SqlValue[] = [IMPORT_PREFIX + importId, ...chunk];
    const found = await db.select<{ id: string; transfer_peer_id: string | null; changed: number }>(
      `SELECT t.id, t.transfer_peer_id,
              EXISTS (SELECT 1 FROM attachment a WHERE a.txn_id IN (t.id, t.transfer_peer_id))
              OR coalesce((SELECT max(hlc) FROM sync_row WHERE tbl = 'txn' AND pk IN (json_array(t.id), json_array(t.transfer_peer_id))), 0)
                 > (SELECT hlc FROM sync_row WHERE tbl = 'setting' AND pk = json_array(?)) AS changed
         FROM txn t WHERE t.id IN (${chunk.map(() => "?").join(",")})`, params);
    for (const f of found) there.push({ id: f.id, peer: f.transfer_peer_id, changed: !!f.changed && !shared.has(f.id) });
  }
  return { there, shared };
}

/** What undoing an import would delete. */
export async function undoPreview(db: Db, importId: string): Promise<UndoPreview> {
  const { record, others } = await loadImport(db, importId);
  const { there } = await madeBy(db, importId, record, others);
  const changed = new Set(there.filter((t) => t.changed).map((t) => t.id));
  const txns = changed.size ? await loadTxns(db, record.accountId, "0000-01-01", "9999-12-31") : [];
  return { created: there.length, changed: txns.filter((t) => changed.has(t.id)) };
}

/**
 * Takes an import back: its transactions are deleted, the amounts, rules, payees, upcoming items
 * and bills are as before, unless they were changed since. Transactions that were there before
 * stay. `keepChanged`: also those of the import that the user changed since.
 */
export async function undoStatementImport(db: Db, importId: string, opts: { keepChanged: boolean }): Promise<void> {
  const { record, others } = await loadImport(db, importId);
  const { there, shared } = await madeBy(db, importId, record, others);
  const stmts: Statement[] = [];
  const kept = new Set(there.filter((t) => t.changed && opts.keepChanged).map((t) => t.id));

  // ----- upcoming items: from the last instance entered, while no later one was
  const steps = [...record.undo.recurring].sort((a, b) => b.instance - a.instance);
  const next = new Map<string, number>();
  const reopened = new Set<string>();
  for (const s of steps) {
    if (!next.has(s.id)) {
      const [r] = await db.select<{ next_instance: number }>("SELECT next_instance FROM recurring WHERE id = ?", [s.id]);
      next.set(s.id, r?.next_instance ?? -1);
    }
    if (next.get(s.id) !== s.instance + 1 || kept.has(s.txn)) continue;
    next.set(s.id, s.instance);
    reopened.add(s.txn);
    stmts.push({ sql: "UPDATE recurring SET next_instance = ?, finished = 0 WHERE id = ?", params: [s.instance, s.id] });
    if (s.override) {
      stmts.push({
        sql: `INSERT INTO recurring_instance (recurring_id, instance, date, amount, data_json) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT (recurring_id, instance) DO NOTHING`,
        params: [s.id, s.instance, s.override.date, s.override.amount, s.override.data_json],
      });
    }
  }

  // ----- the transactions, and the bills they paid
  for (const t of there) {
    if (kept.has(t.id)) continue;
    if (shared.has(t.id)) {
      // Another import has a part of the month's rounding up: only this one's part goes.
      const whole = await getTransaction(db, t.id);
      const part = record.rows.filter((r) => r.x === t.id).reduce((s, r) => s + r.a, 0);
      if (whole && Math.sign(whole.amount - part) === Math.sign(whole.amount)) {
        stmts.push(...(await transactionStatements(db, { ...whole, amount: whole.amount - part })).stmts);
        continue;
      }
    }
    stmts.push({
      sql: reopened.has(t.id)
        ? "UPDATE inbox_bill SET status = 'linked', txn_id = NULL WHERE txn_id = ? AND status = 'entered'"
        : "UPDATE inbox_bill SET status = 'new', recurring_id = NULL, instance = NULL, txn_id = NULL WHERE txn_id = ? AND status = 'entered'",
      params: [t.id],
    });
    stmts.push(...deletionStatements([t.id, ...(t.peer ? [t.peer] : [])]));
  }

  // ----- amounts
  for (const a of record.undo.amounts) {
    const t = await getTransaction(db, a.id);
    if (t?.amount === a.is) stmts.push(...(await transactionStatements(db, { ...t, amount: a.was.amount, splits: a.was.splits })).stmts);
  }
  if (record.undo.opening) {
    const { was, is } = record.undo.opening;
    stmts.push({ sql: "UPDATE account SET opening_balance = ? WHERE id = ? AND opening_balance = ?", params: [was, record.accountId, is] });
  }

  // ----- rules and payees
  const rules = await loadSettings(db, RULE_PREFIX);
  for (const r of record.undo.rules) if (rules.get(r.key) === r.is) stmts.push(r.was === null ? dropSetting(r.key) : putSetting(r.key, r.was));
  stmts.push(dropSetting(IMPORT_PREFIX + importId));
  for (const id of record.undo.payees) {
    stmts.push({
      sql: `DELETE FROM payee WHERE id = ?
              AND NOT EXISTS (SELECT 1 FROM txn WHERE payee_id = payee.id)
              AND NOT EXISTS (SELECT 1 FROM txn_split WHERE payee_id = payee.id)
              AND NOT EXISTS (SELECT 1 FROM recurring WHERE payee_id = payee.id)
              AND NOT EXISTS (SELECT 1 FROM recurring_split WHERE payee_id = payee.id)
              AND NOT EXISTS (SELECT 1 FROM recurring_instance WHERE instr(data_json, payee.id))
              AND NOT EXISTS (SELECT 1 FROM setting WHERE instr(value, payee.id) AND substr(key, 1, ${IMPORT_PREFIX.length}) <> '${IMPORT_PREFIX}')`,
      params: [id],
    });
  }
  await db.batch(stmts);
}

/** Whether one name has all the words of the other ("Ana Primjer" and "Ana Primjer Horvat"). */
function sameName(a: string, b: string): boolean {
  const [x, y] = [plainWords(a), plainWords(b)];
  return [...x].every((w) => y.has(w)) || [...y].every((w) => x.has(w));
}
