import { describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import { createAccount, listAccounts, listCategoryOptions, migrate, seedNewDatabase } from "../src/index.ts";

describe("new database", () => {
  it("gets roots, starter categories and accounts", async () => {
    const db = new NodeDb(":memory:");
    await migrate(db);
    expect(await seedNewDatabase(db, { income: "INCOME", expense: "EXPENSE" }, [
      { kind: "expense", name: "Food", children: ["Groceries", "Restaurants"] },
      { kind: "income", name: "Salary" },
    ])).toBe(true);
    expect(await seedNewDatabase(db, { income: "I", expense: "E" }, [])).toBe(false);
    expect((await listCategoryOptions(db)).map((c) => c.path)).toEqual(["Food", "Food : Groceries", "Food : Restaurants", "Salary"]);
    await createAccount(db, { name: "Checking", type: "bank", currency: "eur", openingBalance: 12345 });
    await expect(createAccount(db, { name: "checking", type: "bank", currency: "EUR", openingBalance: 0 })).rejects.toThrow(/već postoji/);
    expect(await listAccounts(db)).toMatchObject([{ name: "Checking", currency: "EUR", balance: 12345 }]);
  });
});
