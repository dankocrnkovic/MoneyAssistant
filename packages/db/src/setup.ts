import type { Cents } from "@money/core";
import type { Db, Statement } from "./driver.ts";
import { setSetting } from "./portfolio.ts";
import { DEFAULT_ACCOUNT_KEY } from "./queries.ts";
import { dropSetting, IMPORT_PREFIX, loadSettings, replaceInRules } from "./statementRules.ts";
import { newId } from "./write.ts";

export type AccountType = "bank" | "savings" | "credit" | "cash";

export interface AccountInput {
  name: string;
  type: AccountType;
  currency: string;
  openingBalance: Cents;
}

/** The name to store; throws when it is empty or another account has it. */
async function checkAccountName(db: Db, input: string, id: string | null): Promise<string> {
  const name = input.trim();
  if (!name) throw new Error("Upiši naziv računa.");
  const [dup] = await db.select("SELECT id FROM account WHERE lower(name) = lower(?) AND id IS NOT ?", [name, id]);
  if (dup) throw new Error("Račun s tim nazivom već postoji.");
  return name;
}

export async function createAccount(db: Db, a: AccountInput): Promise<string> {
  const name = await checkAccountName(db, a.name, null);
  if (!Number.isSafeInteger(a.openingBalance)) throw new Error("Neispravan početni saldo.");
  const id = newId();
  await db.execute(
    `INSERT INTO account (id, name, type, currency, opening_balance, sort_order)
     VALUES (?, ?, ?, ?, ?, (SELECT coalesce(max(sort_order), 0) + 1 FROM account))`,
    [id, name, a.type, a.currency.trim().toUpperCase() || "EUR", a.openingBalance]);
  return id;
}

/** Changes an account's name and type (any type already stored may stay, e.g. "other" from Money). */
export async function updateAccount(db: Db, id: string, a: { name: string; type: string }): Promise<void> {
  const name = await checkAccountName(db, a.name, id);
  if (!(await db.select("SELECT 1 FROM account WHERE id = ?", [id])).length) throw new Error("Račun ne postoji.");
  await db.execute("UPDATE account SET name = ?, type = ? WHERE id = ?", [name, a.type, id]);
}

/** Closes an account, or opens a closed one again. Its transactions and recurring items stay. */
export async function setAccountClosed(db: Db, id: string, closed: boolean): Promise<void> {
  await db.execute("UPDATE account SET closed = ? WHERE id = ?", [closed ? 1 : 0, id]);
}

/** Chooses the default account, on every synced device (see defaultAccountId). */
export async function setDefaultAccount(db: Db, id: string): Promise<void> {
  const [a] = await db.select<{ closed: number }>("SELECT closed FROM account WHERE id = ?", [id]);
  if (!a) throw new Error("Račun ne postoji.");
  if (a.closed) throw new Error("Zatvoreni račun ne može biti zadani.");
  await setSetting(db, DEFAULT_ACCOUNT_KEY, id);
}

/** Recurring items still to come in an account (as source or target), for the confirmation of closing it. */
export async function activeRecurringCount(db: Db, accountId: string): Promise<number> {
  const [{ n }] = await db.select<{ n: number }>(
    "SELECT count(*) AS n FROM recurring WHERE finished = 0 AND (account_id = ? OR transfer_account_id = ?)", [accountId, accountId]);
  return n;
}

export interface StarterCategory {
  kind: "income" | "expense";
  name: string;
  children?: string[];
}

/**
 * Gives a new, empty database the INCOME/EXPENSE roots (every category hangs below one) and a
 * starter set of categories. Does nothing when the database already has categories.
 */
export async function seedNewDatabase(
  db: Db, roots: { income: string; expense: string }, categories: StarterCategory[],
): Promise<boolean> {
  const [{ n }] = await db.select<{ n: number }>("SELECT count(*) AS n FROM category");
  if (n) return false;
  const rootId = { income: newId(), expense: newId() };
  const stmts: Statement[] = [
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES (?, NULL, ?, 'income')", params: [rootId.income, roots.income] },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES (?, NULL, ?, 'expense')", params: [rootId.expense, roots.expense] },
  ];
  for (const c of categories) {
    const id = newId();
    stmts.push({ sql: "INSERT INTO category (id, parent_id, name, kind) VALUES (?, ?, ?, ?)", params: [id, rootId[c.kind], c.name, c.kind] });
    for (const child of c.children ?? []) {
      stmts.push({ sql: "INSERT INTO category (id, parent_id, name, kind) VALUES (?, ?, ?, ?)", params: [newId(), id, child, c.kind] });
    }
  }
  await db.batch(stmts);
  return true;
}

export interface AccountDeletion {
  /** Transactions of the account (they are deleted). */
  transactions: number;
  /** Transfers with other accounts: their other side stays, as an ordinary transaction. */
  transfers: number;
  /** Recurring items of the account (they are deleted). */
  recurring: number;
}

/** What deleting an account would remove, for the confirmation. */
export async function accountDeletionInfo(db: Db, id: string): Promise<AccountDeletion> {
  const [r] = await db.select<AccountDeletion>(
    `SELECT (SELECT count(*) FROM txn WHERE account_id = ?) AS transactions,
            (SELECT count(*) FROM txn WHERE transfer_account_id = ? AND account_id <> ?) AS transfers,
            (SELECT count(*) FROM recurring WHERE account_id = ?) AS recurring`,
    [id, id, id, id]);
  return r;
}

/**
 * Deletes a closed account with its transactions and recurring items, in one transaction.
 * Balances of the other accounts do not change: the other side of a transfer stays in its
 * account as an ordinary transaction, with the deleted account's name in its memo.
 */
export async function deleteAccount(db: Db, id: string): Promise<void> {
  const [a] = await db.select<{ name: string; closed: number }>("SELECT name, closed FROM account WHERE id = ?", [id]);
  if (!a) throw new Error("Račun ne postoji.");
  if (!a.closed) throw new Error("Obrisati se može samo zatvoreni račun.");
  const tables = new Set((await db.select<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")).map((t) => t.name));
  const note = `Prijenos: ${a.name} (obrisani račun)`;
  const mine = "SELECT id FROM txn WHERE account_id = ?";
  const myRecurring = "SELECT id FROM recurring WHERE account_id = ?";
  const stmts: Statement[] = [
    {
      sql: `UPDATE txn SET memo = CASE WHEN coalesce(memo, '') = '' THEN ? ELSE memo || ' · ' || ? END,
                           transfer_account_id = NULL, transfer_peer_id = NULL
             WHERE transfer_account_id = ? AND account_id <> ?`,
      params: [note, note, id, id],
    },
    { sql: "UPDATE recurring SET transfer_account_id = NULL WHERE transfer_account_id = ? AND account_id <> ?", params: [id, id] },
    { sql: `UPDATE txn SET recurring_id = NULL, recurring_instance = NULL WHERE recurring_id IN (${myRecurring}) AND account_id <> ?`, params: [id, id] },
  ];
  if (tables.has("holding_txn")) {
    stmts.push({ sql: `UPDATE holding_txn SET cash_txn_id = NULL WHERE cash_txn_id IN (${mine})`, params: [id] });
  }
  if (tables.has("inbox_bill")) {
    stmts.push(
      { sql: `UPDATE inbox_bill SET txn_id = NULL WHERE txn_id IN (${mine})`, params: [id] },
      {
        sql: `UPDATE inbox_bill SET recurring_id = NULL, instance = NULL,
                     status = CASE WHEN status = 'linked' THEN 'new' ELSE status END
               WHERE recurring_id IN (${myRecurring})`,
        params: [id],
      },
    );
  }
  stmts.push(
    { sql: `DELETE FROM txn_split WHERE transaction_id IN (${mine})`, params: [id] },
    { sql: `DELETE FROM security_trade WHERE transaction_id IN (${mine})`, params: [id] },
    { sql: "DELETE FROM txn WHERE account_id = ?", params: [id] },
    { sql: `DELETE FROM recurring_split WHERE recurring_id IN (${myRecurring})`, params: [id] },
  );
  if (tables.has("recurring_instance")) stmts.push({ sql: `DELETE FROM recurring_instance WHERE recurring_id IN (${myRecurring})`, params: [id] });
  if (tables.has("bill_rule")) stmts.push({ sql: `DELETE FROM bill_rule WHERE recurring_id IN (${myRecurring})`, params: [id] });
  for (const [key, value] of await loadSettings(db, IMPORT_PREFIX)) {
    if (value.includes(`"accountId":"${id}"`)) stmts.push(dropSetting(key));
  }
  stmts.push(
    ...(await replaceInRules(db, "account", id, null)),
    { sql: "DELETE FROM recurring WHERE account_id = ?", params: [id] },
    { sql: "DELETE FROM setting WHERE key = ? AND value = ?", params: [DEFAULT_ACCOUNT_KEY, id] },
    { sql: "DELETE FROM account WHERE id = ?", params: [id] },
  );
  await db.batch(stmts);
}
