import type { IsoDate } from "@money/core";
import type { Db, Statement } from "./driver.ts";
import { replaceInRules } from "./statementRules.ts";

export interface PayeeDetails {
  id: string;
  name: string;
  hidden: boolean;
  /** Transactions and split lines with this payee. */
  usage: number;
  /** Recurring items with this payee. */
  recurring: number;
  lastDate: IsoDate | null;
  /** Net sum of the payee's transactions (negative = money paid out). */
  total: number;
}

/** All payees (hidden included) with usage, last date and net total, sorted by name. */
export async function listPayeeDetails(db: Db): Promise<PayeeDetails[]> {
  const rows = await db.select<{
    id: string; name: string; hidden: number; usage: number; recurring: number; last_date: string | null; total: number | null;
  }>(
    `WITH t AS (
        SELECT payee_id, count(*) AS n, max(date) AS last_date, sum(amount) AS total
          FROM txn WHERE payee_id IS NOT NULL GROUP BY payee_id
     ), s AS (
        SELECT s.payee_id, count(*) AS n FROM txn_split s
          JOIN txn x ON x.id = s.transaction_id
         WHERE s.payee_id IS NOT NULL AND s.payee_id IS NOT x.payee_id GROUP BY s.payee_id
     ), r AS (
        SELECT payee_id, count(*) AS n FROM recurring WHERE payee_id IS NOT NULL GROUP BY payee_id
     )
     SELECT p.id, p.name, p.hidden,
            coalesce(t.n, 0) + coalesce(s.n, 0) AS usage, coalesce(r.n, 0) AS recurring,
            t.last_date, t.total
       FROM payee p
       LEFT JOIN t ON t.payee_id = p.id
       LEFT JOIN s ON s.payee_id = p.id
       LEFT JOIN r ON r.payee_id = p.id
      ORDER BY p.name COLLATE NOCASE`,
  );
  return rows.map((r) => ({
    id: r.id, name: r.name, hidden: !!r.hidden, usage: r.usage, recurring: r.recurring,
    lastDate: r.last_date, total: r.total ?? 0,
  }));
}

async function cleanUniqueName(db: Db, name: string, exceptId: string | null): Promise<string> {
  const clean = name.trim();
  if (!clean) throw new Error("Naziv ne može biti prazan.");
  const [dup] = await db.select<{ id: string }>(
    "SELECT id FROM payee WHERE lower(name) = lower(?) AND id IS NOT ?", [clean, exceptId]);
  if (dup) throw new Error(`Primatelj „${clean}” već postoji. Za spajanje obriši ovog i prebaci transakcije na postojećeg.`);
  return clean;
}

export async function createPayee(db: Db, name: string): Promise<string> {
  const clean = await cleanUniqueName(db, name, null);
  const id = globalThis.crypto.randomUUID();
  await db.batch([{ sql: "INSERT INTO payee (id, name, hidden) VALUES (?, ?, 0)", params: [id, clean] }]);
  return id;
}

export async function renamePayee(db: Db, id: string, name: string): Promise<void> {
  const clean = await cleanUniqueName(db, name, id);
  await db.batch([{ sql: "UPDATE payee SET name = ? WHERE id = ?", params: [clean, id] }]);
}

/** Hidden payees are not offered when entering transactions; their history stays. */
export async function setPayeeHidden(db: Db, id: string, hidden: boolean): Promise<void> {
  await db.batch([{ sql: "UPDATE payee SET hidden = ? WHERE id = ?", params: [hidden ? 1 : 0, id] }]);
}

/**
 * Deletes a payee. Everything that used it (transactions, split lines, recurring items) moves to
 * `replacementId` — which is also how duplicates are merged — or, when it is null, is left
 * without a payee. All in one transaction.
 */
export async function deletePayee(db: Db, id: string, replacementId: string | null): Promise<void> {
  if (replacementId === id) throw new Error("Primatelj ne može zamijeniti sam sebe.");
  if (replacementId) {
    const [r] = await db.select<{ id: string }>("SELECT id FROM payee WHERE id = ?", [replacementId]);
    if (!r) throw new Error("Zamjenski primatelj ne postoji.");
  }
  const stmts: Statement[] = ["txn", "txn_split", "recurring", "recurring_split"].map((table) => ({
    sql: `UPDATE ${table} SET payee_id = ? WHERE payee_id = ?`,
    params: [replacementId, id],
  }));
  stmts.push(...(await replaceInRules(db, "payee", id, replacementId)));
  stmts.push({ sql: "DELETE FROM payee WHERE id = ?", params: [id] });
  await db.batch(stmts);
}
