import { beforeEach, describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import {
  addAttachment,
  deleteTransaction,
  getRegister,
  getTransaction,
  lastForPayee,
  listAccounts,
  listAttachments,
  migrate,
  saveTransaction,
  type TransactionInput,
} from "../src/index.ts";

let db: NodeDb;

async function seed() {
  db = new NodeDb(":memory:");
  await migrate(db);
  await db.batch([
    { sql: "INSERT INTO account (id, name, type, currency, opening_balance) VALUES ('A','Tekući','bank','EUR',10000)" },
    { sql: "INSERT INTO account (id, name, type, currency, opening_balance) VALUES ('B','Štednja','bank','EUR',0)" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('EXP',NULL,'EXPENSE','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('food','EXP','Food','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('car','EXP','Automobile','expense')" },
    { sql: "INSERT INTO payee (id, name) VALUES ('P1','Konzum')" },
  ]);
}

const base = (over: Partial<TransactionInput> = {}): TransactionInput => ({
  accountId: "A", date: "2026-12-19", amount: -2500, payeeId: "P1", payeeName: "Konzum",
  categoryId: "food", transferAccountId: null, memo: null, number: null, splits: [], ...over,
});

const balances = async () => Object.fromEntries((await listAccounts(db)).map((a) => [a.id, a.balance]));

describe("saveTransaction", () => {
  beforeEach(seed);

  it("creates and updates a normal transaction", async () => {
    const id = await saveTransaction(db, base());
    expect(await balances()).toEqual({ A: 7500, B: 0 });
    await saveTransaction(db, { ...(await getTransaction(db, id))!, amount: -1000, memo: "  kruh " });
    const t = await getTransaction(db, id);
    expect(t?.amount).toBe(-1000);
    expect(t?.memo).toBe("kruh");
    expect(await balances()).toEqual({ A: 9000, B: 0 });
  });

  it("keeps what the editor does not show when a transaction is saved again", async () => {
    await db.batch([
      { sql: "INSERT INTO payee (id, name) VALUES ('P2','Benzinska')" },
      { sql: "INSERT INTO recurring (id, account_id, amount, frequency, anchor_date) VALUES ('R','A',-2500,'monthly','2026-12-19')" },
    ]);
    const id = await saveTransaction(db, base({ categoryId: null, recurring: { id: "R", instance: 0 }, splits: [
      { categoryId: "food", amount: -1500, memo: "kruh" }, { categoryId: "car", amount: -1000, memo: null }] }));
    await db.batch([
      { sql: "UPDATE txn SET cleared_state = 2, number = '17' WHERE id = ?", params: [id] },
      { sql: "UPDATE txn_split SET payee_id = 'P2' WHERE transaction_id = ? AND category_id = 'car'", params: [id] },
      { sql: "INSERT INTO inbox_bill (id, received_at, extracted_by, status, txn_id) VALUES ('B1','2026-12-01','manual','entered',?)", params: [id] },
    ]);
    await addAttachment(db, { txnId: id, filePath: "bills/2026/a.jpg", sha256: "s", name: "a.jpg", size: 1 });
    const all = async () => ({
      txn: await db.select("SELECT * FROM txn"),
      splits: await db.select("SELECT line_no, amount, category_id, payee_id, memo FROM txn_split ORDER BY line_no"),
      bill: await db.select("SELECT txn_id FROM inbox_bill"),
      files: await listAttachments(db, "A"),
    });
    const before = await all();
    await saveTransaction(db, (await getTransaction(db, id))!);
    expect(await all()).toEqual(before);
    expect(before.txn).toMatchObject([{ recurring_id: "R", recurring_instance: 0, cleared_state: 2, number: "17" }]);
  });

  it("keeps both sides of a transfer when it is saved again", async () => {
    const id = await saveTransaction(db, base({ categoryId: null, transferAccountId: "B", memo: "štednja" }));
    await db.execute("UPDATE txn SET cleared_state = 1");
    const before = await db.select("SELECT * FROM txn ORDER BY seq");
    await saveTransaction(db, (await getTransaction(db, id))!);
    expect(await db.select("SELECT * FROM txn ORDER BY seq")).toEqual(before);
  });

  it("assigns increasing sequence numbers", async () => {
    await saveTransaction(db, base());
    await saveTransaction(db, base({ amount: -1 }));
    const reg = await getRegister(db, "A");
    expect(reg.map((r) => r.amount)).toEqual([-2500, -1]);
    expect(reg.at(-1)?.runningBalance).toBe(7499);
  });

  it("creates a new payee by name, case-insensitively reusing existing ones", async () => {
    await saveTransaction(db, base({ payeeId: null, payeeName: "konzum" }));
    await saveTransaction(db, base({ payeeId: null, payeeName: "Lidl" }));
    const names = (await db.select<{ name: string }>("SELECT name FROM payee ORDER BY name")).map((p) => p.name);
    expect(names).toEqual(["Konzum", "Lidl"]);
  });

  it("keeps both sides of a transfer in sync and removes the peer when it stops being a transfer", async () => {
    const id = await saveTransaction(db, base({ categoryId: null, transferAccountId: "B", amount: -3000 }));
    expect(await balances()).toEqual({ A: 7000, B: 3000 });
    const peerId = (await db.select<{ transfer_peer_id: string }>("SELECT transfer_peer_id FROM txn WHERE id = ?", [id]))[0].transfer_peer_id;

    // Editing from the other side updates the original too.
    await saveTransaction(db, { ...(await getTransaction(db, peerId))!, amount: 4000 });
    expect(await balances()).toEqual({ A: 6000, B: 4000 });

    await saveTransaction(db, { ...(await getTransaction(db, id))!, transferAccountId: null, categoryId: "food" });
    expect(await balances()).toEqual({ A: 6000, B: 0 });
    expect(await getTransaction(db, peerId)).toBeNull();
  });

  it("stores split lines and rejects unbalanced splits", async () => {
    const splits = [
      { categoryId: "food", amount: -2000, memo: "hrana" },
      { categoryId: "car", amount: -500, memo: null },
    ];
    const id = await saveTransaction(db, base({ categoryId: null, splits }));
    expect((await getTransaction(db, id))?.splits).toEqual(splits);
    await expect(saveTransaction(db, base({ categoryId: null, splits: [{ categoryId: "food", amount: -1, memo: null }] })))
      .rejects.toThrow(/Zbroj stavki/);
    // Turning a split back into a normal transaction removes the lines.
    await saveTransaction(db, { ...(await getTransaction(db, id))!, splits: [], categoryId: "car" });
    expect((await getTransaction(db, id))?.splits).toEqual([]);
  });

  it("deletes a transaction together with its transfer peer", async () => {
    const id = await saveTransaction(db, base({ categoryId: null, transferAccountId: "B" }));
    await deleteTransaction(db, id);
    expect(await balances()).toEqual({ A: 10000, B: 0 });
    expect(await db.select("SELECT * FROM txn")).toEqual([]);
  });

  it("is atomic: a failing statement leaves nothing behind", async () => {
    await expect(saveTransaction(db, base({ accountId: "missing" }))).rejects.toThrow();
    expect(await db.select("SELECT * FROM txn")).toEqual([]);
  });

  it("finds the last transaction of a payee for autofill", async () => {
    await saveTransaction(db, base({ date: "2026-01-01", amount: -100 }));
    await saveTransaction(db, base({ date: "2026-02-01", amount: -200, memo: "zadnja" }));
    const last = await lastForPayee(db, "P1", "A");
    expect(last?.amount).toBe(-200);
    expect(last?.memo).toBe("zadnja");
  });
});
