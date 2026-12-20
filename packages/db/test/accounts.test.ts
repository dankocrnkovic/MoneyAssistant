import { beforeEach, describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import { accountDeletionInfo, deleteAccount, listAccounts, migrate, saveTransaction, type TransactionInput } from "../src/index.ts";

let db: NodeDb;

beforeEach(async () => {
  db = new NodeDb(":memory:");
  await migrate(db);
  await db.batch([
    { sql: "INSERT INTO account (id, name, type, currency, opening_balance) VALUES ('A','Tekući','bank','EUR',10000)" },
    { sql: "INSERT INTO account (id, name, type, currency, opening_balance, closed) VALUES ('OLD','Stara kartica','credit','EUR',0,1)" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('EXP',NULL,'EXPENSE','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('food','EXP','Food','expense')" },
  ]);
});

const txn = (over: Partial<TransactionInput>): TransactionInput => ({
  accountId: "OLD", date: "2020-05-01", amount: -2500, payeeId: null, payeeName: null,
  categoryId: "food", transferAccountId: null, memo: null, number: null, splits: [], ...over,
});

describe("deleteAccount", () => {
  it("deletes a closed account and keeps the other side of its transfers", async () => {
    await saveTransaction(db, txn({}));
    await saveTransaction(db, txn({
      categoryId: null, splits: [{ amount: -1000, categoryId: "food", memo: null }, { amount: -500, categoryId: "food", memo: null }], amount: -1500,
    }));
    // Paying the card from the checking account.
    await saveTransaction(db, txn({ accountId: "A", amount: -4000, categoryId: null, transferAccountId: "OLD", memo: "otplata" }));
    await db.execute(
      `INSERT INTO recurring (id, account_id, amount, frequency, anchor_date) VALUES ('R','OLD',-1000,'monthly','2020-01-01')`);

    const before = (await listAccounts(db)).find((a) => a.id === "A")!.balance;
    expect(await accountDeletionInfo(db, "OLD")).toEqual({ transactions: 3, transfers: 1, recurring: 1 });

    await deleteAccount(db, "OLD");

    const accounts = await listAccounts(db);
    expect(accounts.map((a) => a.id)).toEqual(["A"]);
    expect(accounts[0].balance).toBe(before);
    const [left] = await db.select<{ memo: string; transfer_account_id: string | null; transfer_peer_id: string | null }>(
      "SELECT memo, transfer_account_id, transfer_peer_id FROM txn");
    expect(left).toEqual({ memo: "otplata · Prijenos: Stara kartica (obrisani račun)", transfer_account_id: null, transfer_peer_id: null });
    expect(await db.select("SELECT * FROM txn_split")).toEqual([]);
    expect(await db.select("SELECT * FROM recurring")).toEqual([]);
  });

  it("refuses an open account", async () => {
    await expect(deleteAccount(db, "A")).rejects.toThrow("zatvoreni");
  });
});
