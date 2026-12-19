import type { Cents } from "@money/core";
import type { Db, Statement } from "./driver.ts";
import { newId } from "./write.ts";

export type AccountType = "bank" | "savings" | "credit" | "cash";

export interface AccountInput {
  name: string;
  type: AccountType;
  currency: string;
  openingBalance: Cents;
}

export async function createAccount(db: Db, a: AccountInput): Promise<string> {
  const name = a.name.trim();
  if (!name) throw new Error("Upiši naziv računa.");
  if (!Number.isSafeInteger(a.openingBalance)) throw new Error("Neispravan početni saldo.");
  const [dup] = await db.select("SELECT id FROM account WHERE lower(name) = lower(?)", [name]);
  if (dup) throw new Error("Račun s tim nazivom već postoji.");
  const id = newId();
  await db.execute(
    `INSERT INTO account (id, name, type, currency, opening_balance, sort_order)
     VALUES (?, ?, ?, ?, ?, (SELECT coalesce(max(sort_order), 0) + 1 FROM account))`,
    [id, name, a.type, a.currency.trim().toUpperCase() || "EUR", a.openingBalance]);
  return id;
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
