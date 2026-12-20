import { beforeEach, describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import { budgetItemTransactions, deleteBudgetItem, getBudgetMonth, listBudgetGroups, migrate, saveBudgetItem } from "../src/index.ts";

let db: NodeDb;

beforeEach(async () => {
  db = new NodeDb(":memory:");
  await migrate(db);
  await db.batch([
    { sql: "INSERT INTO account (id, name, type, currency) VALUES ('A','Tekući','bank','EUR')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('EXP',NULL,'EXPENSE','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('INC',NULL,'INCOME','income')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('food','EXP','Food','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('fun','EXP','Fun','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('salary','INC','Salary','income')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('gift','INC','Gifts','income')" },
    { sql: "INSERT INTO budget (id, name, active) VALUES ('B','Budžet',1)" },
    { sql: "INSERT INTO budget_group (id, budget_id, name, kind) VALUES ('gi','B','Income','income')" },
    { sql: "INSERT INTO budget_group (id, budget_id, name, kind) VALUES ('ge','B','Food','expense')" },
    // Money-style free-named income item on the INCOME root, and one expense item.
    { sql: "INSERT INTO budget_item (id, budget_id, group_id, category_id, name, amount, frequency) VALUES ('i1','B','gi','INC','Income 1',200000,'monthly')" },
    { sql: "INSERT INTO budget_item (id, budget_id, group_id, category_id, amount, frequency) VALUES ('e1','B','ge','food',-30000,'monthly')" },
    { sql: "INSERT INTO txn (id, account_id, date, amount, category_id, seq) VALUES ('t1','A','2026-11-10',210000,'salary',1)" },
    { sql: "INSERT INTO txn (id, account_id, date, amount, category_id, seq) VALUES ('t2','A','2026-11-11',5000,'gift',2)" },
    { sql: "INSERT INTO txn (id, account_id, date, amount, category_id, seq) VALUES ('t3','A','2026-11-12',-25000,'food',3)" },
    { sql: "INSERT INTO txn (id, account_id, date, amount, category_id, seq) VALUES ('t4','A','2026-11-13',-4000,'fun',4)" },
    { sql: "INSERT INTO txn (id, account_id, date, amount, category_id, seq) VALUES ('t5','A','2026-12-01',-999,'food',5)" },
  ]);
});

describe("budget", () => {
  it("reports actual income even when income items have no category", async () => {
    const m = await getBudgetMonth(db, "2026-11");
    expect(m.lines.find((l) => l.itemId === "i1")).toMatchObject({ kind: "income", actual: null, monthlyBudget: 200000 });
    expect(m.lines.find((l) => l.itemId === "e1")).toMatchObject({ kind: "expense", actual: -25000, amount: 30000 });
    expect(m.income).toEqual({ plan: 200000, actual: 215000, covered: 0, other: 215000 });
    expect(m.expense).toEqual({ plan: -30000, actual: -29000, covered: -25000, other: -4000 });
  });

  it("adds, edits and deletes items", async () => {
    const id = await saveBudgetItem(db, {
      kind: "expense", categoryId: "fun", name: null, groupId: "ge", amount: 120000, frequency: "yearly",
    });
    let m = await getBudgetMonth(db, "2026-11");
    expect(m.lines.find((l) => l.itemId === id)).toMatchObject({ name: "Fun", monthlyBudget: -10000, actual: -4000 });
    expect(m.expense.other).toBe(0);

    // Tie the free-named income item to the salary category.
    await saveBudgetItem(db, { id: "i1", kind: "income", categoryId: "salary", name: "Plaća", groupId: "gi", amount: 200000, frequency: "monthly" });
    m = await getBudgetMonth(db, "2026-11");
    expect(m.lines.find((l) => l.itemId === "i1")).toMatchObject({ name: "Plaća", actual: 210000 });
    expect(m.income.other).toBe(5000);

    await deleteBudgetItem(db, id);
    expect((await getBudgetMonth(db, "2026-11")).lines.map((l) => l.itemId).sort()).toEqual(["e1", "i1"]);
  });

  it("keeps a free-named item's root category when renamed", async () => {
    await saveBudgetItem(db, { id: "i1", kind: "income", categoryId: null, name: "Plaća", groupId: "gi", amount: 1, frequency: "monthly" });
    expect((await db.select("SELECT category_id FROM budget_item WHERE id = 'i1'"))[0]).toEqual({ category_id: "INC" });
  });

  it("validates items", async () => {
    const bad = { kind: "expense" as const, name: null, groupId: null, amount: 100, frequency: "monthly" as const };
    await expect(saveBudgetItem(db, { ...bad, categoryId: null })).rejects.toThrow(/kategoriju ili upiši naziv/);
    await expect(saveBudgetItem(db, { ...bad, categoryId: "food" })).rejects.toThrow(/već postoji/);
    await expect(saveBudgetItem(db, { ...bad, categoryId: "salary" })).rejects.toThrow(/rashoda/);
    await expect(saveBudgetItem(db, { ...bad, categoryId: "fun", groupId: "gi" })).rejects.toThrow(/Grupa/);
    expect((await listBudgetGroups(db)).map((g) => g.id).sort()).toEqual(["ge", "gi"]);
  });

  it("creates a budget when there is none", async () => {
    await db.batch([{ sql: "DELETE FROM budget_item" }, { sql: "DELETE FROM budget_group" }, { sql: "DELETE FROM budget" }]);
    await saveBudgetItem(db, { kind: "expense", categoryId: "food", name: null, groupId: null, amount: 100, frequency: "monthly" });
    expect((await getBudgetMonth(db, "2026-11")).lines).toHaveLength(1);
  });

  it("lists the lines behind an item's actual amount in the month", async () => {
    await db.batch([
      { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('snacks','food','Snacks','expense')" },
      { sql: "INSERT INTO payee (id, name) VALUES ('p1','Konzum')" },
      { sql: "INSERT INTO txn (id, account_id, date, amount, category_id, payee_id, seq) VALUES ('t6','A','2026-11-20',-700,'snacks','p1',6)" },
      // A split: one line in Food, one in Fun (not covered by the Food item).
      { sql: "INSERT INTO txn (id, account_id, date, amount, payee_id, memo, seq) VALUES ('t7','A','2026-11-21',-3000,'p1','weekly',7)" },
      { sql: "INSERT INTO txn_split (id, transaction_id, line_no, amount, category_id) VALUES ('s1','t7',1,-2000,'food')" },
      { sql: "INSERT INTO txn_split (id, transaction_id, line_no, amount, category_id) VALUES ('s2','t7',2,-1000,'fun')" },
    ]);
    const lines = await budgetItemTransactions(db, "e1", "2026-11");
    expect(lines.map((l) => [l.txnId, l.category, l.amount, l.payee])).toEqual([
      ["t7", "Food", -2000, "Konzum"],
      ["t6", "Snacks", -700, "Konzum"],
      ["t3", "Food", -25000, null],
    ]);
    expect(lines[0].memo).toBe("weekly");
    // The same total as the budget month.
    const month = await getBudgetMonth(db, "2026-11");
    expect(month.lines.find((l) => l.itemId === "e1")?.actual).toBe(lines.reduce((s, l) => s + l.amount, 0));
    // An item on a root category measures nothing.
    expect(await budgetItemTransactions(db, "i1", "2026-11")).toEqual([]);
  });
});
