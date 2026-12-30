import { isValidDate, nextDue, type Cents, type Frequency, type IsoDate } from "@money/core";
import type { Db, Statement } from "./driver.ts";
import { recurringInstanceId } from "./sync.ts";
import { loadCategoryRows } from "./categoryTree.ts";

export interface SplitInput {
  categoryId: string | null;
  amount: Cents;
  memo: string | null;
  /** The line's own payee, only when it differs from the transaction's (possible after an import from Money). */
  payeeId?: string;
}

/** Everything the register editor needs to create or update a transaction. */
export interface TransactionInput {
  /** Set when updating an existing transaction. */
  id?: string;
  accountId: string;
  date: IsoDate;
  amount: Cents;
  /** Existing payee; when null and payeeName is set, a payee with that name is found or created. */
  payeeId: string | null;
  payeeName: string | null;
  categoryId: string | null;
  /** Set for a transfer; the matching transaction in that account is kept in sync. */
  transferAccountId: string | null;
  memo: string | null;
  number: string | null;
  /** Non-empty for a split transaction (categoryId must then be null). */
  splits: SplitInput[];
  /** When entering an instance of a recurring item: links the new transaction and advances the schedule. */
  recurring?: { id: string; instance: number };
}

export const newId = (): string => globalThis.crypto.randomUUID();

/** Validation messages (Croatian, shown in the UI); empty when the input is valid. */
export function validateTransaction(t: TransactionInput): string[] {
  const errors: string[] = [];
  if (!isValidDate(t.date)) errors.push("Neispravan datum.");
  if (!Number.isSafeInteger(t.amount)) errors.push("Neispravan iznos.");
  if (t.transferAccountId && t.transferAccountId === t.accountId) errors.push("Prijenos mora biti na drugi račun.");
  if (t.transferAccountId && t.splits.length) errors.push("Prijenos ne može biti split.");
  if (t.splits.length) {
    if (t.categoryId) errors.push("Split transakcija nema vlastitu kategoriju.");
    const sum = t.splits.reduce((s, l) => s + l.amount, 0);
    if (sum !== t.amount) errors.push("Zbroj stavki splita mora biti jednak iznosu transakcije.");
    if (t.splits.some((l) => !l.categoryId)) errors.push("Svaka stavka splita treba kategoriju.");
  }
  return errors;
}

/** The payee id to store: the given one, or one found or created (statement added) by name. */
export async function resolvePayee(
  db: Db, t: { payeeId: string | null; payeeName: string | null }, stmts: Statement[],
): Promise<string | null> {
  if (t.payeeId) return t.payeeId;
  const name = t.payeeName?.trim();
  if (!name) return null;
  const [found] = await db.select<{ id: string }>(
    "SELECT id FROM payee WHERE lower(name) = lower(?) ORDER BY hidden LIMIT 1", [name]);
  if (found) return found.id;
  const id = newId();
  stmts.push({ sql: "INSERT INTO payee (id, name, hidden) VALUES (?, ?, 0)", params: [id, name] });
  return id;
}

const NEXT_SEQ = "(SELECT coalesce(max(seq), 0) + 1 FROM txn)";

/**
 * Creates or updates a transaction atomically, including its split lines and, for transfers,
 * the mirrored transaction in the other account. Returns the transaction id.
 */
export async function saveTransaction(db: Db, t: TransactionInput): Promise<string> {
  const { id, stmts } = await transactionStatements(db, t);
  await db.batch(stmts);
  return id;
}

/** What several transactions saved in one batch need to know of each other. */
export interface TransactionStatementsOptions {
  /** Ids for a new transaction and the other side of its transfer, instead of random ones. */
  ids?: { txn: string; peer: string };
  /** Instances of the same recurring item that the batch enters before this one. */
  enteredBefore?: number;
}

/** The statements of saveTransaction, for a caller that saves more in the same batch. */
export async function transactionStatements(
  db: Db, t: TransactionInput, opts: TransactionStatementsOptions = {},
): Promise<{ id: string; stmts: Statement[] }> {
  const errors = validateTransaction(t);
  if (errors.length) throw new Error(errors.join(" "));

  const stmts: Statement[] = [];
  const payeeId = await resolvePayee(db, t, stmts);
  const categoryId = t.transferAccountId || t.splits.length ? null : t.categoryId;
  const memo = t.memo?.trim() || null;
  const number = t.number?.trim() || null;

  const existing = t.id
    ? (await db.select<{ transfer_peer_id: string | null }>("SELECT transfer_peer_id FROM txn WHERE id = ?", [t.id]))[0]
    : undefined;
  if (t.id && !existing) throw new Error("Transakcija više ne postoji.");
  if (t.id && (await db.select("SELECT 1 FROM holding_txn WHERE cash_txn_id = ?", [t.id])).length) {
    throw new Error("Ova transakcija pripada portfelju; uredi je u Portfelju.");
  }
  const rec = !existing && t.recurring ? t.recurring : null;
  // A recurring instance gets the id every device derives for it (sync merges a double entry).
  const derived = async (part: "txn" | "peer") => {
    const x = await recurringInstanceId(rec!.id, rec!.instance, part);
    return (await db.select("SELECT 1 FROM txn WHERE id = ?", [x])).length ? newId() : x;
  };
  const id = t.id ?? (rec ? await derived("txn") : opts.ids?.txn ?? newId());

  // Transfer peer: keep, create or remove.
  let peerId = existing?.transfer_peer_id ?? null;
  if (t.transferAccountId) {
    if (peerId) {
      stmts.push({
        sql: `UPDATE txn SET account_id = ?, date = ?, amount = ?, payee_id = ?, memo = ?, number = ?,
                transfer_account_id = ?, transfer_peer_id = ?, category_id = NULL WHERE id = ?`,
        params: [t.transferAccountId, t.date, -t.amount, payeeId, memo, number, t.accountId, id, peerId],
      });
    } else {
      peerId = rec ? await derived("peer") : (!existing && opts.ids?.peer) || newId();
    }
  } else if (peerId) {
    stmts.push({ sql: "DELETE FROM txn WHERE id = ?", params: [peerId] });
    peerId = null;
  }

  if (existing) {
    stmts.push({
      sql: `UPDATE txn SET account_id = ?, date = ?, amount = ?, payee_id = ?, category_id = ?, memo = ?, number = ?,
              transfer_account_id = ?, transfer_peer_id = ? WHERE id = ?`,
      params: [t.accountId, t.date, t.amount, payeeId, categoryId, memo, number, t.transferAccountId, peerId, id],
    });
  } else {
    // For a recurring instance the insert only happens while that instance is still the next one,
    // so two concurrent entries of the same instance cannot both land (the later batch then fails
    // on its dependent rows or inserts nothing).
    stmts.push({
      sql: `INSERT INTO txn (id, account_id, date, amount, payee_id, category_id, memo, number, cleared_state,
              transfer_account_id, transfer_peer_id, recurring_id, recurring_instance, seq)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ${NEXT_SEQ}
             WHERE ? IS NULL OR EXISTS (SELECT 1 FROM recurring WHERE id = ? AND next_instance = ?)`,
      params: [id, t.accountId, t.date, t.amount, payeeId, categoryId, memo, number, t.transferAccountId, peerId,
        rec?.id ?? null, rec?.instance ?? null, rec?.id ?? null, rec?.id ?? null, rec?.instance ?? null],
    });
  }

  // New peer is inserted after the main row so its seq follows it.
  if (t.transferAccountId && peerId && !(existing?.transfer_peer_id)) {
    stmts.push({
      sql: `INSERT INTO txn (id, account_id, date, amount, payee_id, category_id, memo, number, cleared_state,
              transfer_account_id, transfer_peer_id, seq) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, 0, ?, ?, ${NEXT_SEQ})`,
      params: [peerId, t.transferAccountId, t.date, -t.amount, payeeId, memo, number, t.accountId, id],
    });
  }

  stmts.push({ sql: "DELETE FROM txn_split WHERE transaction_id = ?", params: [id] });
  t.splits.forEach((l, i) =>
    stmts.push({
      sql: `INSERT INTO txn_split (id, transaction_id, line_no, amount, category_id, payee_id, memo)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [newId(), id, i, l.amount, l.categoryId, l.payeeId ?? payeeId, l.memo?.trim() || null],
    }));

  if (rec) {
    stmts.push(...(await advanceRecurring(db, rec.id, rec.instance, opts.enteredBefore)));
    // A bill linked to this instance is now entered (guarded: only if the insert above happened).
    stmts.push({
      sql: `UPDATE inbox_bill SET status = 'entered', txn_id = ?
             WHERE recurring_id = ? AND instance = ? AND status = 'linked' AND EXISTS (SELECT 1 FROM txn WHERE id = ?)`,
      params: [id, rec.id, rec.instance, id],
    });
  }

  return { id, stmts };
}

interface RecurringRow {
  frequency: Frequency; interval: number; anchor_date: string; anchor_instance: number;
  next_instance: number; end_date: string | null; max_count: number | null;
}

/**
 * Statements that move a recurring item past `instance` (entered or skipped) and mark it
 * finished when no further instance is due. Guarded by next_instance so a stale UI cannot
 * advance the same instance twice. `enteredBefore`: instances the same batch enters before it.
 */
export async function advanceRecurring(db: Db, recurringId: string, instance: number, enteredBefore = 0): Promise<Statement[]> {
  const [r] = await db.select<RecurringRow>(
    `SELECT frequency, interval, anchor_date, anchor_instance, next_instance, end_date, max_count
       FROM recurring WHERE id = ?`, [recurringId]);
  if (!r) throw new Error("Ponavljajuća stavka ne postoji.");
  if (r.next_instance + enteredBefore !== instance) throw new Error("Ova pojava je već unesena ili preskočena.");
  const finished = nextDue({
    frequency: r.frequency, interval: r.interval, anchorDate: r.anchor_date, anchorInstance: r.anchor_instance,
    nextInstance: instance + 1, endDate: r.end_date, maxCount: r.max_count,
  }) === null;
  return [
    {
      sql: "UPDATE recurring SET next_instance = ?, finished = ? WHERE id = ? AND next_instance = ?",
      params: [instance + 1, finished ? 1 : 0, recurringId, instance],
    },
    // A change made to this instance only is used up once it is entered or skipped.
    { sql: "DELETE FROM recurring_instance WHERE recurring_id = ? AND instance <= ?", params: [recurringId, instance] },
  ];
}

/** Deletes a transaction with its split lines, investment details and transfer peer. */
export async function deleteTransaction(db: Db, id: string): Promise<void> {
  const [row] = await db.select<{ transfer_peer_id: string | null }>("SELECT transfer_peer_id FROM txn WHERE id = ?", [id]);
  if (!row) return;
  await db.batch(deletionStatements([id, ...(row.transfer_peer_id ? [row.transfer_peer_id] : [])]));
}

/** Statements that delete these transactions; the other sides of transfers have to be among them. */
export const deletionStatements = (ids: readonly string[]): Statement[] => ids.flatMap((x) => [
  { sql: "UPDATE inbox_bill SET txn_id = NULL WHERE txn_id = ?", params: [x] },
  { sql: "DELETE FROM holding_txn WHERE cash_txn_id = ?", params: [x] },
  { sql: "DELETE FROM txn_split WHERE transaction_id = ?", params: [x] },
  { sql: "DELETE FROM security_trade WHERE transaction_id = ?", params: [x] },
  { sql: "DELETE FROM txn WHERE id = ?", params: [x] },
]);

/** Loads a transaction as editor input. */
export async function getTransaction(db: Db, id: string): Promise<TransactionInput | null> {
  const [t] = await db.select<{
    id: string; account_id: string; date: string; amount: number; payee_id: string | null; payee: string | null;
    category_id: string | null; transfer_account_id: string | null; memo: string | null; number: string | null;
  }>(
    `SELECT t.id, t.account_id, t.date, t.amount, t.payee_id, p.name AS payee, t.category_id,
            t.transfer_account_id, t.memo, t.number
       FROM txn t LEFT JOIN payee p ON p.id = t.payee_id WHERE t.id = ?`,
    [id],
  );
  if (!t) return null;
  const splits = await db.select<{ category_id: string | null; amount: number; memo: string | null; payee_id: string | null }>(
    "SELECT category_id, amount, memo, payee_id FROM txn_split WHERE transaction_id = ? ORDER BY line_no", [id]);
  return {
    id: t.id, accountId: t.account_id, date: t.date, amount: t.amount, payeeId: t.payee_id, payeeName: t.payee,
    categoryId: t.category_id, transferAccountId: t.transfer_account_id, memo: t.memo, number: t.number,
    splits: splits.map((s) => ({
      categoryId: s.category_id, amount: s.amount, memo: s.memo,
      ...(s.payee_id && s.payee_id !== t.payee_id ? { payeeId: s.payee_id } : {}),
    })),
  };
}

export interface PayeeOption {
  id: string;
  name: string;
}

export async function listPayees(db: Db): Promise<PayeeOption[]> {
  return db.select<PayeeOption>(
    "SELECT id, name FROM payee WHERE hidden = 0 ORDER BY name COLLATE NOCASE");
}

export interface CategoryOption {
  id: string;
  /** "Parent : Child" or "Parent : Child : Grandchild" for subcategories, the name for top-level categories. */
  path: string;
  name: string;
  kind: "income" | "expense";
  /** 1 = top-level category, 2 and 3 = subcategories. */
  depth: 1 | 2 | 3;
}

/**
 * Assignable categories (everything below the INCOME/EXPENSE roots) in tree order:
 * expenses first, then income; each category followed by its subcategories.
 */
export async function listCategoryOptions(db: Db): Promise<CategoryOption[]> {
  return (await loadCategoryRows(db)).flatMap((c) => (c.depth === 0 || c.hidden || c.hiddenAbove ? []
    : [{ id: c.id, name: c.name, kind: c.kind, path: c.path, depth: c.depth }]));
}

/**
 * The most recent transaction with this payee (preferring the given account), used to
 * pre-fill category, amount, memo and splits when the payee is picked for a new transaction.
 */
export async function lastForPayee(db: Db, payeeId: string, accountId: string): Promise<TransactionInput | null> {
  const [row] = await db.select<{ id: string }>(
    `SELECT id FROM txn WHERE payee_id = ?
      ORDER BY (account_id = ?) DESC, date DESC, seq DESC LIMIT 1`,
    [payeeId, accountId]);
  return row ? getTransaction(db, row.id) : null;
}
