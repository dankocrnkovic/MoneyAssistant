import { beforeEach, describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import { AUTO_SETTINGS, changeMark, lastMailScan, migrate, QUOTE_SOURCE, savePrices, setSetting } from "../src/index.ts";

let db: NodeDb;
beforeEach(async () => {
  db = new NodeDb(":memory:");
  await migrate(db);
  await db.batch([
    { sql: "INSERT INTO account (id, name, type, currency) VALUES ('A','Tekući','bank','EUR')" },
    { sql: "INSERT INTO holding (id, kind, name) VALUES ('H','stock','Dionica')" },
  ]);
});

describe("changeMark", () => {
  it("stays the same while nothing changes", async () => {
    expect(await changeMark(db)).toBe(await changeMark(db));
  });

  it("ignores what the app writes by itself when it opens", async () => {
    const before = await changeMark(db);
    for (const key of Object.values(AUTO_SETTINGS)) await setSetting(db, key, "2026-12-23T10:00:00Z");
    await setSetting(db, "outlook.lastScan:ana@example.com", "2026-12-23T10:00:00Z");
    await savePrices(db, [{ holdingId: "H", date: "2026-12-23", price: 12.5, source: QUOTE_SOURCE }]);
    expect(await changeMark(db)).toBe(before);
  });

  it("knows the latest check of any mailbox", async () => {
    expect(await lastMailScan(db)).toBeNull();
    await setSetting(db, "gmail.lastScan", "2026-12-20T10:00:00Z");
    await setSetting(db, "gmail.lastScan:ana@example.com", "2026-12-23T10:00:00Z");
    await setSetting(db, "outlook.lastScan", "2026-12-21T10:00:00Z");
    await setSetting(db, "prices.refreshedAt", "2026-12-24T10:00:00Z");
    expect(await lastMailScan(db)).toBe("2026-12-23T10:00:00Z");
  });

  it("changes with an added, edited and deleted row", async () => {
    const marks = [await changeMark(db)];
    for (const sql of [
      "INSERT INTO account (id, name, type, currency) VALUES ('B','Štednja','bank','EUR')",
      "UPDATE account SET name = 'Oročenje' WHERE id = 'B'",
      "DELETE FROM account WHERE id = 'B'",
    ]) {
      await db.execute(sql);
      marks.push(await changeMark(db));
    }
    expect(new Set(marks).size).toBe(4);
  });

  it("changes with a price or another setting entered by the user", async () => {
    const before = await changeMark(db);
    await savePrices(db, [{ holdingId: "H", date: "2026-12-23", price: 12.5, source: null }]);
    const priced = await changeMark(db);
    expect(priced).not.toBe(before);
    await setSetting(db, "something", "1");
    expect(await changeMark(db)).not.toBe(priced);
  });

  it("changes when another device's change is applied by sync", async () => {
    const before = await changeMark(db);
    // As sync does: triggers off, the row's own time from the other device.
    await db.batch([
      { sql: "UPDATE sync_meta SET applying = 1" },
      { sql: "UPDATE account SET name = 'S mobitela' WHERE id = 'A'" },
      { sql: "UPDATE sync_row SET hlc = hlc + 1, replica = 'phone', seq = 0 WHERE tbl = 'account'" },
      { sql: "UPDATE sync_meta SET applying = 0" },
    ]);
    expect(await changeMark(db)).not.toBe(before);
  });

  it("differs between two databases", async () => {
    const other = new NodeDb(":memory:");
    await migrate(other);
    const empty = new NodeDb(":memory:");
    await migrate(empty);
    expect(await changeMark(other)).not.toBe(await changeMark(empty));
  });
});
