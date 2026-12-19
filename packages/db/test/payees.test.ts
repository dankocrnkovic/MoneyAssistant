import { beforeEach, describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import {
  createPayee,
  deletePayee,
  listPayeeDetails,
  listPayees,
  migrate,
  renamePayee,
  saveTransaction,
  setPayeeHidden,
} from "../src/index.ts";

let db: NodeDb;

beforeEach(async () => {
  db = new NodeDb(":memory:");
  await migrate(db);
  await db.batch([
    { sql: "INSERT INTO account (id, name, type, currency) VALUES ('A','Tekući','bank','EUR')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('EXP',NULL,'EXPENSE','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('food','EXP','Food','expense')" },
    { sql: "INSERT INTO payee (id, name) VALUES ('K1','Konzum')" },
    { sql: "INSERT INTO payee (id, name) VALUES ('K2','KONZUM d.d.')" },
    { sql: `INSERT INTO recurring (id, account_id, payee_id, category_id, amount, frequency, anchor_date)
            VALUES ('R','A','K2','food',-100,'monthly','2026-01-01')` },
  ]);
});

const tx = (payeeId: string, date: string, amount: number) => saveTransaction(db, {
  accountId: "A", date, amount, payeeId, payeeName: null, categoryId: "food",
  transferAccountId: null, memo: null, number: null, splits: [],
});

describe("payee editing", () => {
  it("lists usage, last date and total", async () => {
    await tx("K1", "2026-01-01", -1000);
    await tx("K1", "2026-03-01", -500);
    const k1 = (await listPayeeDetails(db)).find((p) => p.id === "K1");
    expect(k1).toMatchObject({ usage: 2, lastDate: "2026-03-01", total: -1500, recurring: 0 });
  });

  it("creates and renames, rejecting duplicate names", async () => {
    const id = await createPayee(db, " Lidl ");
    await renamePayee(db, id, "Lidl Hrvatska");
    expect((await listPayees(db)).map((p) => p.name)).toContain("Lidl Hrvatska");
    await expect(renamePayee(db, id, "konzum")).rejects.toThrow(/već postoji/);
    await expect(createPayee(db, "")).rejects.toThrow(/prazan/);
  });

  it("hides payees from the picker", async () => {
    await setPayeeHidden(db, "K2", true);
    expect((await listPayees(db)).map((p) => p.id)).toEqual(["K1"]);
    expect((await listPayeeDetails(db)).find((p) => p.id === "K2")?.hidden).toBe(true);
  });

  it("merges a duplicate into another payee", async () => {
    await tx("K2", "2026-02-01", -700);
    await deletePayee(db, "K2", "K1");
    expect(await db.select("SELECT payee_id FROM txn")).toEqual([{ payee_id: "K1" }]);
    expect(await db.select("SELECT payee_id FROM recurring")).toEqual([{ payee_id: "K1" }]);
    expect((await listPayeeDetails(db)).map((p) => p.id)).toEqual(["K1"]);
  });

  it("deletes leaving transactions without a payee", async () => {
    await tx("K1", "2026-02-01", -700);
    await deletePayee(db, "K1", null);
    expect(await db.select("SELECT payee_id FROM txn")).toEqual([{ payee_id: null }]);
  });
});
