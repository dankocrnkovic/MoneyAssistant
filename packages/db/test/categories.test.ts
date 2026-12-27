import { beforeEach, describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import {
  createCategory,
  deleteCategory,
  listCategoryOptions,
  listCategoryTree,
  migrate,
  moveCategory, repairCategoryRoots,
  renameCategory,
  saveTransaction,
  setCategoryHidden,
} from "../src/index.ts";

let db: NodeDb;

beforeEach(async () => {
  db = new NodeDb(":memory:");
  await migrate(db);
  await db.batch([
    { sql: "INSERT INTO account (id, name, type, currency) VALUES ('A','Tekući','bank','EUR')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('EXP',NULL,'EXPENSE','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('INC',NULL,'INCOME','income')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('auto','EXP','Automobile','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('fuel','auto','Gasoline','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('food','EXP','Food','expense')" },
    { sql: "INSERT INTO budget (id, name, active) VALUES ('B', 'Budžet', 1)" },
    { sql: "INSERT INTO budget_item (id, budget_id, category_id, amount, frequency) VALUES ('bi1','B','fuel',-100,'monthly')" },
    { sql: "INSERT INTO budget_item (id, budget_id, category_id, amount, frequency) VALUES ('bi2','B','food',-300,'monthly')" },
  ]);
});

const tx = (categoryId: string) => saveTransaction(db, {
  accountId: "A", date: "2026-12-01", amount: -500, payeeId: null, payeeName: null, categoryId,
  transferAccountId: null, memo: null, number: null, splits: [],
});

describe("category editing", () => {
  it("lists the tree with depth and usage", async () => {
    await tx("fuel");
    const tree = await listCategoryTree(db);
    expect(tree.map((n) => `${n.depth}:${n.name}`)).toEqual(["0:EXPENSE", "1:Automobile", "2:Gasoline", "1:Food", "0:INCOME"]);
    expect(tree.find((n) => n.id === "fuel")).toMatchObject({ usage: 1, references: 1 });
  });

  it("creates, renames and rejects duplicates and a fourth level", async () => {
    const id = await createCategory(db, "auto", "Parking");
    await renameCategory(db, id, "Parking i garaža");
    expect((await listCategoryTree(db)).find((n) => n.id === id)).toMatchObject({ depth: 2, kind: "expense", name: "Parking i garaža" });
    await expect(createCategory(db, "auto", "gasoline")).rejects.toThrow(/već postoji/);
    const diesel = await createCategory(db, "fuel", "Dizel");
    expect((await listCategoryOptions(db)).find((c) => c.id === diesel)).toMatchObject({ depth: 3, path: "Automobile : Gasoline : Dizel" });
    await expect(createCategory(db, diesel, "Premium")).rejects.toThrow(/tri razine/);
  });

  it("moves categories, switching income/expense with the root", async () => {
    await moveCategory(db, "fuel", "food");
    expect((await listCategoryOptions(db)).find((c) => c.id === "fuel")?.path).toBe("Food : Gasoline");
    await moveCategory(db, "auto", "INC");
    expect((await listCategoryTree(db)).find((n) => n.id === "auto")?.kind).toBe("income");
    await moveCategory(db, "fuel", "EXP");
  });

  it("moves a category with everything below it, within three levels", async () => {
    const bakery = await createCategory(db, "food", "Pekara");
    await moveCategory(db, "food", "auto");
    expect((await listCategoryOptions(db)).map((c) => c.path)).toEqual([
      "Automobile", "Automobile : Food", "Automobile : Food : Pekara", "Automobile : Gasoline"]);
    await expect(moveCategory(db, "food", "fuel")).rejects.toThrow(/tri razine/);
    await expect(moveCategory(db, "food", bakery)).rejects.toThrow(/vlastitu/);
    await moveCategory(db, "auto", "INC");
    expect((await listCategoryTree(db)).find((n) => n.id === bakery)).toMatchObject({ kind: "income", depth: 3 });
  });

  it("hides categories from the picker", async () => {
    await setCategoryHidden(db, "auto", true);
    const ids = (await listCategoryOptions(db)).map((c) => c.id);
    expect(ids).not.toContain("auto");
    expect(ids).not.toContain("fuel"); // children of a hidden category are hidden too
    const diesel = await createCategory(db, "fuel", "Dizel");
    expect((await listCategoryOptions(db)).map((c) => c.id)).not.toContain(diesel);
  });

  it("deletes with reassignment, merging budget lines", async () => {
    await tx("fuel");
    await expect(deleteCategory(db, "fuel", null)).rejects.toThrow(/koristi/);
    await expect(deleteCategory(db, "auto", "food")).rejects.toThrow(/potkategorije/);
    await deleteCategory(db, "fuel", "food");
    expect(await db.select("SELECT category_id FROM txn")).toEqual([{ category_id: "food" }]);
    expect(await db.select("SELECT id FROM budget_item ORDER BY id")).toEqual([{ id: "bi2" }]);
    expect((await listCategoryTree(db)).some((n) => n.id === "fuel")).toBe(false);
  });

  it("deletes an unused category without a replacement", async () => {
    const id = await createCategory(db, "EXP", "Prazno");
    await deleteCategory(db, id, null);
    expect((await listCategoryTree(db)).some((n) => n.id === id)).toBe(false);
  });

  it("puts a category without a parent below its main group and lists nothing twice", async () => {
    await db.execute("UPDATE category SET parent_id = NULL WHERE id = 'fuel'");
    const broken = await listCategoryTree(db);
    expect(new Set(broken.map((n) => n.id)).size).toBe(broken.length);
    expect(await repairCategoryRoots(db)).toBe(1);
    expect((await listCategoryTree(db)).find((n) => n.id === "fuel")).toMatchObject({ parentId: "EXP", depth: 1 });
    expect(await repairCategoryRoots(db)).toBe(0);
  });

  it("repairs a circle and a fourth level that two devices can make together", async () => {
    // One moved Automobile below Food, the other Food below Automobile.
    await db.batch([
      { sql: "UPDATE category SET parent_id = 'food' WHERE id = 'auto'" },
      { sql: "UPDATE category SET parent_id = 'auto' WHERE id = 'food'" },
    ]);
    const broken = await listCategoryTree(db);
    expect(broken.map((n) => n.id).sort()).toEqual(["EXP", "INC", "auto", "food", "fuel"]);
    expect(await repairCategoryRoots(db)).toBe(1);
    const at = async (id: string) => (await listCategoryTree(db)).find((n) => n.id === id);
    expect(await at("auto")).toMatchObject({ parentId: "EXP", depth: 1 });
    expect(await at("food")).toMatchObject({ parentId: "auto", depth: 2 });
    // A chain of five: the two below the third level become its neighbours.
    await db.batch(["x1:fuel", "x2:x1", "x3:x2"].map((x) => x.split(":")).map(([id, parent]) => (
      { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES (?, ?, ?, 'expense')", params: [id, parent, id] })));
    expect(await repairCategoryRoots(db)).toBe(2);
    for (const id of ["x1", "x2", "x3"]) expect(await at(id)).toMatchObject({ parentId: "fuel", depth: 3 });
    expect(await repairCategoryRoots(db)).toBe(0);
  });

  it("joins a whole second tree without another level", async () => {
    await db.batch([
      { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('0R', NULL, 'Stara grupa', 'expense')" },
      { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('0a', '0R', 'Kuća', 'expense')" },
      { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('0b', '0a', 'Struja', 'expense')" },
    ]);
    expect(await repairCategoryRoots(db)).toBe(1);
    const tree = await listCategoryTree(db);
    const at = (id: string) => tree.find((n) => n.id === id);
    expect([at("0R")?.parentId, at("0a")?.parentId, at("0b")?.parentId]).toEqual(["EXP", "EXP", "0a"]);
  });
});
