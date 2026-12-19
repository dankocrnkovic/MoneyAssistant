import { describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import { migrate, MIGRATIONS, type Db } from "../src/index.ts";

const version = async (db: Db) => (await db.select<{ user_version: number }>("PRAGMA user_version"))[0].user_version;
const tables = async (db: Db) => (await db.select<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")).length;

describe("migrate", () => {
  it("brings a new database to the latest version", async () => {
    const db = new NodeDb(":memory:");
    expect(await migrate(db)).toBe(MIGRATIONS.length);
    expect(await version(db)).toBe(MIGRATIONS.length);
    await migrate(db); // nothing left to do
    expect(await version(db)).toBe(MIGRATIONS.length);
  });

  it("leaves the database untouched when a migration is interrupted", async () => {
    const node = new NodeDb(":memory:");
    // A batch that fails after the migration's own statements (e.g. the app closing mid-way).
    const failing: Db = {
      select: (sql, p) => node.select(sql, p),
      execute: (sql, p) => node.execute(sql, p),
      batch: (stmts) => node.batch([...stmts.slice(0, -1), { sql: "SELECT * FROM no_such_table" }, ...stmts.slice(-1)]),
    };
    await expect(migrate(failing)).rejects.toThrow();
    expect(await version(node)).toBe(0);
    expect(await tables(node)).toBe(0);
  });

  it("accepts a migration done meanwhile by another window", async () => {
    const node = new NodeDb(":memory:");
    let first = true;
    const racing: Db = {
      select: (sql, p) => node.select(sql, p),
      execute: (sql, p) => node.execute(sql, p),
      batch: async (stmts) => {
        if (first) {
          first = false;
          await node.batch(stmts); // the other window wins…
        }
        return node.batch(stmts); // …so this one fails on existing tables
      },
    };
    await migrate(racing);
    expect(await version(node)).toBe(MIGRATIONS.length);
  });
});
