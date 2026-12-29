import { beforeEach, describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import {
  accountDeletionInfo, activeRecurringCount, createAccount, deleteAccount, getSetting, listAccounts, migrate, saveTransaction,
  setAccountClosed, setDefaultAccount, updateAccount, type TransactionInput,
} from "../src/index.ts";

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

describe("balance", () => {
  it("is as of today, with later transactions apart", async () => {
    await saveTransaction(db, txn({ accountId: "A", date: "2026-12-28", amount: -1000 }));
    await saveTransaction(db, txn({ accountId: "A", date: "2026-12-29", amount: -500 }));
    await saveTransaction(db, txn({ accountId: "A", date: "2026-12-30", amount: -2000 }));
    const on = async (today: string) => {
      const a = (await listAccounts(db, today)).find((x) => x.id === "A")!;
      return [a.balance, a.balanceWithFuture, a.transactionCount];
    };
    expect(await on("2026-12-29")).toEqual([8500, 6500, 3]);
    expect(await on("2026-12-30")).toEqual([6500, 6500, 3]);
    // Before the first transaction only the opening balance counts.
    expect(await on("2026-12-01")).toEqual([10000, 6500, 3]);
  });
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

const defaults = async () => (await listAccounts(db)).filter((a) => a.isDefault).map((a) => a.id);

describe("default account", () => {
  const add = (name: string) => createAccount(db, { name, type: "bank", currency: "EUR", openingBalance: 0 });

  it("is the only open account without choosing", async () => {
    expect(await defaults()).toEqual(["A"]);
    await setAccountClosed(db, "A", true);
    expect(await defaults()).toEqual([]);
  });

  it("is the first open account, or the favourite from Money, until one is chosen", async () => {
    const b = await add("Drugi");
    const c = await add("Treći");
    expect(await defaults()).toEqual(["A"]);
    await db.execute("UPDATE account SET favorite = 1 WHERE id = ?", [c]);
    expect(await defaults()).toEqual([c]);
    await setDefaultAccount(db, b);
    expect(await defaults()).toEqual([b]);
  });

  it("falls back while the chosen account is closed and returns when it is opened again", async () => {
    const b = await add("Drugi");
    await setDefaultAccount(db, b);
    await setAccountClosed(db, b, true);
    expect(await defaults()).toEqual(["A"]);
    await expect(setDefaultAccount(db, b)).rejects.toThrow("zadani");
    await setAccountClosed(db, b, false);
    expect(await defaults()).toEqual([b]);
  });

  it("forgets the choice when the account is deleted", async () => {
    const b = await add("Drugi");
    await setDefaultAccount(db, b);
    await setAccountClosed(db, b, true);
    await deleteAccount(db, b);
    expect(await defaults()).toEqual(["A"]);
    expect(await getSetting(db, "defaultAccount")).toBeNull();
  });
});

describe("account settings", () => {
  it("changes the name and type, and refuses an empty or taken name", async () => {
    await updateAccount(db, "A", { name: " Glavni ", type: "cash" });
    expect((await listAccounts(db)).find((a) => a.id === "A")).toMatchObject({ name: "Glavni", type: "cash", balance: 10000 });
    await updateAccount(db, "A", { name: "GLAVNI", type: "cash" }); // its own name in another case
    await expect(updateAccount(db, "A", { name: " ", type: "cash" })).rejects.toThrow("Upiši naziv");
    await expect(updateAccount(db, "A", { name: "stara KARTICA", type: "cash" })).rejects.toThrow("već postoji");
  });

  it("closes an account and opens it again with everything in it", async () => {
    await saveTransaction(db, txn({ accountId: "A" }));
    await db.execute("INSERT INTO recurring (id, account_id, amount, frequency, anchor_date) VALUES ('R','A',-1000,'monthly','2020-01-01')");
    expect(await activeRecurringCount(db, "A")).toBe(1);
    await setAccountClosed(db, "A", true);
    expect((await listAccounts(db)).find((a) => a.id === "A")).toMatchObject({ closed: true, balance: 7500 });
    await setAccountClosed(db, "A", false);
    expect((await listAccounts(db)).find((a) => a.id === "A")).toMatchObject({ closed: false, balance: 7500, transactionCount: 1 });
  });
});
