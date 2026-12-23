import type { Db, Statement } from "./driver.ts";
import { convertInvestmentAccounts, PORTFOLIO_SCHEMA } from "./portfolio.ts";
import { BILLS_SCHEMA } from "./bills.ts";
import { INSTANCE_SCHEMA } from "./instances.ts";
import { FILES_SCHEMA } from "./files.ts";
import { syncFolderSchema, syncSchema, syncTriggers } from "./sync.ts";

/**
 * A migration is SQL (statements separated by ";\n") or a function that reads the database and
 * returns the statements to run (data conversions). A function must not write itself: migrate
 * runs the statements and the new user_version in one transaction, so an interrupted migration
 * (closing the app, reloading the page) leaves the database as it was.
 */
export type Migration = string | ((db: Db) => Promise<Statement[]>);

/**
 * Schema migrations, applied in order and tracked with PRAGMA user_version.
 * Rules: amounts are INTEGER cents, dates are TEXT "YYYY-MM-DD", ids are TEXT UUIDs.
 * legacy_id keeps the Microsoft Money handle (hacct, htrn, ...) for imported rows.
 */
export const MIGRATIONS: readonly Migration[] = [
  `
  CREATE TABLE account (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    type            TEXT NOT NULL,
    currency        TEXT NOT NULL,
    opening_balance INTEGER NOT NULL DEFAULT 0,
    closed          INTEGER NOT NULL DEFAULT 0,
    favorite        INTEGER NOT NULL DEFAULT 0,
    sort_order      INTEGER NOT NULL DEFAULT 0,
    notes           TEXT,
    legacy_id       INTEGER
  );

  CREATE TABLE category (
    id        TEXT PRIMARY KEY,
    parent_id TEXT REFERENCES category(id),
    name      TEXT NOT NULL,
    kind      TEXT NOT NULL CHECK (kind IN ('income','expense')),
    hidden    INTEGER NOT NULL DEFAULT 0,
    legacy_id INTEGER
  );

  CREATE TABLE payee (
    id        TEXT PRIMARY KEY,
    name      TEXT NOT NULL,
    hidden    INTEGER NOT NULL DEFAULT 0,
    legacy_id INTEGER
  );

  CREATE TABLE recurring (
    id                  TEXT PRIMARY KEY,
    account_id          TEXT NOT NULL REFERENCES account(id),
    payee_id            TEXT REFERENCES payee(id),
    category_id         TEXT REFERENCES category(id),
    transfer_account_id TEXT REFERENCES account(id),
    amount              INTEGER NOT NULL,
    memo                TEXT,
    frequency           TEXT NOT NULL CHECK (frequency IN ('once','daily','weekly','monthly','yearly')),
    interval            INTEGER NOT NULL DEFAULT 1,
    anchor_date         TEXT NOT NULL,
    anchor_instance     INTEGER NOT NULL DEFAULT 0,
    next_instance       INTEGER NOT NULL DEFAULT 0,
    end_date            TEXT,
    max_count           INTEGER,
    auto_enter_days     INTEGER,
    finished            INTEGER NOT NULL DEFAULT 0,
    legacy_id           INTEGER
  );

  CREATE TABLE recurring_split (
    id           TEXT PRIMARY KEY,
    recurring_id TEXT NOT NULL REFERENCES recurring(id) ON DELETE CASCADE,
    line_no      INTEGER NOT NULL,
    amount       INTEGER NOT NULL,
    category_id  TEXT REFERENCES category(id),
    payee_id     TEXT REFERENCES payee(id),
    memo         TEXT
  );

  CREATE TABLE txn (
    id                  TEXT PRIMARY KEY,
    account_id          TEXT NOT NULL REFERENCES account(id),
    date                TEXT NOT NULL,
    amount              INTEGER NOT NULL,
    payee_id            TEXT REFERENCES payee(id),
    category_id         TEXT REFERENCES category(id),
    memo                TEXT,
    number              TEXT,
    cleared_state       INTEGER NOT NULL DEFAULT 0,
    transfer_account_id TEXT REFERENCES account(id),
    transfer_peer_id    TEXT,
    recurring_id        TEXT REFERENCES recurring(id),
    recurring_instance  INTEGER,
    seq                 INTEGER NOT NULL,
    legacy_id           INTEGER
  );
  CREATE INDEX txn_account_date ON txn(account_id, date, seq);
  CREATE INDEX txn_category ON txn(category_id);
  CREATE INDEX txn_payee ON txn(payee_id, date);

  CREATE TABLE txn_split (
    id             TEXT PRIMARY KEY,
    transaction_id TEXT NOT NULL REFERENCES txn(id) ON DELETE CASCADE,
    line_no        INTEGER NOT NULL,
    amount         INTEGER NOT NULL,
    category_id    TEXT REFERENCES category(id),
    payee_id       TEXT REFERENCES payee(id),
    memo           TEXT
  );
  CREATE INDEX txn_split_txn ON txn_split(transaction_id);
  CREATE INDEX txn_split_category ON txn_split(category_id);

  CREATE TABLE security (
    id        TEXT PRIMARY KEY,
    name      TEXT NOT NULL,
    symbol    TEXT,
    legacy_id INTEGER
  );

  CREATE TABLE security_trade (
    transaction_id TEXT PRIMARY KEY REFERENCES txn(id) ON DELETE CASCADE,
    security_id    TEXT NOT NULL REFERENCES security(id),
    action         TEXT NOT NULL CHECK (action IN ('buy','sell')),
    quantity       REAL NOT NULL,
    price          REAL NOT NULL
  );

  CREATE TABLE security_price (
    security_id TEXT NOT NULL REFERENCES security(id),
    date        TEXT NOT NULL,
    price       REAL NOT NULL,
    PRIMARY KEY (security_id, date)
  );

  CREATE TABLE budget (
    id        TEXT PRIMARY KEY,
    name      TEXT NOT NULL,
    active    INTEGER NOT NULL DEFAULT 0,
    legacy_id INTEGER
  );

  CREATE TABLE budget_group (
    id        TEXT PRIMARY KEY,
    budget_id TEXT NOT NULL REFERENCES budget(id) ON DELETE CASCADE,
    name      TEXT NOT NULL,
    kind      TEXT NOT NULL CHECK (kind IN ('income','expense','debt','transfer_in','transfer_out')),
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE budget_item (
    id          TEXT PRIMARY KEY,
    budget_id   TEXT NOT NULL REFERENCES budget(id) ON DELETE CASCADE,
    group_id    TEXT REFERENCES budget_group(id),
    category_id TEXT REFERENCES category(id),
    name        TEXT,
    amount      INTEGER NOT NULL,
    frequency   TEXT NOT NULL CHECK (frequency IN ('monthly','yearly'))
  );

  CREATE TABLE setting (
    key   TEXT PRIMARY KEY,
    value TEXT
  );
  `,
  // v2: investment accounts become a portfolio of holdings (stocks, savings).
  async (db) => [
    ...PORTFOLIO_SCHEMA.map((sql) => ({ sql })),
    ...(await convertInvestmentAccounts(db)),
  ],
  // v3: bills found in mail and the rules linking them to recurring items (docs/05-pametni-racuni.md).
  async () => BILLS_SCHEMA.map((sql) => ({ sql })),
  // v4: changes to a single instance of a recurring item (packages/db/src/instances.ts).
  async () => INSTANCE_SCHEMA.map((sql) => ({ sql })),
  // v5: sync between devices: bookkeeping tables and change triggers (packages/db/src/sync.ts).
  async () => syncSchema().map((sql) => ({ sql })),
  // v6: password protection of the sync folder, and bill files on every device (packages/db/src/files.ts).
  async (db) => [...await syncFolderSchema(db), ...FILES_SCHEMA, ...syncTriggers(6)].map((sql) => ({ sql })),
];

/**
 * Brings the schema up to date. With `backupPath`, an existing database that needs migrating
 * is first copied there (VACUUM INTO), so a conversion can always be undone.
 */
export async function migrate(db: Db, options: { backupPath?: string } = {}): Promise<number> {
  const [{ user_version }] = await db.select<{ user_version: number }>("PRAGMA user_version");
  if (options.backupPath && user_version > 0 && user_version < MIGRATIONS.length) {
    await db.execute(`VACUUM INTO '${options.backupPath.replace(/'/g, "''")}'`);
  }
  for (let v = user_version; v < MIGRATIONS.length; v++) {
    const m = MIGRATIONS[v];
    // One statement per entry: not every driver accepts multi-statement SQL.
    const stmts: Statement[] = typeof m === "function"
      ? await m(db)
      : m.split(/;\s*\n/).filter((sql) => sql.trim()).map((sql) => ({ sql }));
    try {
      await db.batch([...stmts, { sql: `PRAGMA user_version = ${v + 1}` }]);
    } catch (e) {
      // Another window may have opened the same database and migrated it meanwhile.
      const [{ user_version: now }] = await db.select<{ user_version: number }>("PRAGMA user_version");
      if (now <= v) throw e;
    }
  }
  return MIGRATIONS.length;
}
