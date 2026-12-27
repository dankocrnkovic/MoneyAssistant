import { beforeAll, describe, expect, it } from "vitest";
import { parseHub3, readReceipt, slipFields, type ReceiptFields } from "@money/core";
import { NodeDb } from "../src/node.ts";
import { listReceiptPayees, migrate, rememberReceiptPayee, saveTransaction, suggestReceiptExpense } from "../src/index.ts";

let db: NodeDb;
const tx = (accountId: string, date: string, amount: number, categoryId: string | null, payeeName: string, extra = {}) =>
  saveTransaction(db, { accountId, date, amount, payeeId: null, payeeName, categoryId,
    transferAccountId: null, memo: null, number: null, splits: [], ...extra });

beforeAll(async () => {
  db = new NodeDb(":memory:");
  await migrate(db);
  await db.batch([
    { sql: "INSERT INTO account (id, name, type, currency) VALUES ('A','Tekući','bank','EUR')" },
    { sql: "INSERT INTO account (id, name, type, currency) VALUES ('K','Kreditna','credit','EUR')" },
    { sql: "INSERT INTO account (id, name, type, currency) VALUES ('G','Gotovina','cash','EUR')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('EXP',NULL,'EXPENSE','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('food','EXP','Hrana','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('home','EXP','Kućanstvo','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('cafe','EXP','Kafići','expense')" },
  ]);
  await tx("K", "2026-11-02", -3000, "food", "Konzum");
  await tx("K", "2026-11-09", -2000, "home", "Konzum");
  await tx("K", "2026-11-16", -4000, "food", "Konzum");
  await tx("A", "2026-11-20", -1000, null, "Lidl", { splits: [
    { categoryId: "food", amount: -700, memo: null }, { categoryId: "home", amount: -300, memo: null }] });
  await tx("A", "2026-12-20", -1434, "food", "Spar");
});

const receipt = (over: Partial<ReceiptFields>): ReceiptFields => ({
  ...readReceipt(""), date: "2026-12-18", total: 1250, ...over,
});

describe("suggestReceiptExpense", () => {
  it("takes the payee, its usual category and its last account", async () => {
    const s = await suggestReceiptExpense(db, receipt({ headerLines: ["KONZUM plus d.o.o."], merchant: "KONZUM plus d.o.o.",
      payment: "card", time: "14:32", receiptNumber: "12/PJ1/3" }), { accountId: "A", today: "2026-12-20" });
    expect(s.payee).toEqual({ kind: "existing", name: "Konzum", via: "name" });
    expect(s.input).toMatchObject({ accountId: "K", date: "2026-12-18", amount: -1250, categoryId: "food",
      payeeName: "Konzum", memo: "14:32 · račun 12/PJ1/3", splits: [] });
    expect(s.input.payeeId).toBeTruthy();
    expect(s.categoryFrom).toBe("history");
    expect(s.duplicate).toBeNull();
  });

  it("repeats a payee's usual split with the largest line taking the difference", async () => {
    const s = await suggestReceiptExpense(db, receipt({ headerLines: ["LIDL HRVATSKA d.o.o. k.d."] }), { accountId: "A", today: "2026-12-20" });
    expect(s.input.categoryId).toBeNull();
    expect(s.input.splits).toEqual([{ categoryId: "food", amount: -950, memo: null }, { categoryId: "home", amount: -300, memo: null }]);
  });

  it("suggests a new payee and pays cash from the cash account", async () => {
    const s = await suggestReceiptExpense(db, receipt({ headerLines: ["Caffe bar Ribica"], merchant: "Ribica, obrt, vl. Ivan Horvat",
      payment: "cash" }), { accountId: "A", today: "2026-12-20" });
    expect(s.payee).toEqual({ kind: "new", name: "Ribica" });
    expect(s.shop).toBe("dining");
    // No history: the category is guessed from the kind of shop (a café → "Kafići").
    expect(s.input).toMatchObject({ accountId: "G", payeeId: null, payeeName: "Ribica", categoryId: "cafe" });
    expect(s.categoryFrom).toBe("shop");
  });

  it("warns about a transaction with the same amount a day apart", async () => {
    const s = await suggestReceiptExpense(db, receipt({ date: "2026-12-19", total: 1434 }), { accountId: "A", today: "2026-12-20" });
    expect(s.duplicate).toEqual({ date: "2026-12-20", amount: -1434, account: "Tekući", payee: "Spar" });
    expect(s.payee.kind).toBe("none");
  });

  it("takes the user's catch-all payee for a kind of shop, by its name or by its share of the category", async () => {
    await tx("A", "2026-10-01", -2500, "food", "Prehrana");
    await tx("A", "2026-10-02", -2500, "food", "Prehrana");
    await tx("A", "2026-10-03", -2500, "food", "Prehrana posao");
    const s = await suggestReceiptExpense(db, receipt({ headerLines: ["PLODINE d.d."], merchant: "PLODINE d.d." }), { accountId: "A", today: "2026-12-20" });
    expect(s.payee).toEqual({ kind: "existing", name: "Prehrana", via: "kind" });
    expect(s.input).toMatchObject({ payeeName: "Prehrana", categoryId: "food" });
    expect(s.categoryFrom).toBe("history");
  });

  it("remembers the payee chosen for a seller, by OIB and by name", async () => {
    const fields = receipt({ headerLines: ["Caffe bar Sidro"], merchant: "Sidro j.d.o.o.", oib: "12345678903" });
    const id = await tx("A", "2026-12-18", -350, "cafe", "Kava s ekipom");
    await rememberReceiptPayee(db, fields, id);
    const byOib = await suggestReceiptExpense(db, receipt({ headerLines: ["SIDRO"], merchant: null, oib: "12345678903" }), { accountId: "A", today: "2026-12-20" });
    expect(byOib.payee).toEqual({ kind: "existing", name: "Kava s ekipom", via: "learned" });
    expect(byOib.input.categoryId).toBe("cafe");
    const byName = await suggestReceiptExpense(db, receipt({ headerLines: [], merchant: "SIDRO j.d.o.o." }), { accountId: "A", today: "2026-12-20" });
    expect(byName.payee.name).toBe("Kava s ekipom");
  });
});

describe("suggestReceiptExpense with an AI's choice", () => {
  const konzum = async () => (await listReceiptPayees(db)).find((p) => p.name === "Konzum")!.id;
  const at = { accountId: "A", today: "2026-12-20" };

  it("splits by the AI's lines as negative amounts that add up to the total", async () => {
    const s = await suggestReceiptExpense(db, receipt({}), { ...at, ai: { payeeId: await konzum(), lines: [
      { categoryId: "food", amount: 1000, memo: "Kruh" }, { categoryId: "home", amount: 250, memo: null }] } });
    expect(s.payee).toMatchObject({ kind: "existing", name: "Konzum", via: "ai" });
    expect(s.input).toMatchObject({ amount: -1250, categoryId: null, splits: [
      { categoryId: "food", amount: -1000, memo: "Kruh" }, { categoryId: "home", amount: -250, memo: null }] });
    expect(s.categoryFrom).toBe("ai");
    expect(await saveTransaction(db, s.input)).toBeTruthy();
  });

  it("makes no split of one category, which wins over the payee's history", async () => {
    const s = await suggestReceiptExpense(db, receipt({}), { ...at, ai: { payeeId: await konzum(), lines: [{ categoryId: "home", amount: 1250, memo: null }] } });
    expect(s.input).toMatchObject({ categoryId: "home", splits: [] });
  });

  it("puts the AI's note before the time and the receipt number in the memo", async () => {
    const memo = async (note: string | null, r = receipt({ time: "14:32", receiptNumber: "12/PJ1/3" })) =>
      (await suggestReceiptExpense(db, r, { ...at, ai: { payeeId: null, lines: [], note } })).input.memo;
    expect(await memo("kava i kroasan")).toBe("kava i kroasan · 14:32 · račun 12/PJ1/3");
    expect(await memo(null)).toBe("14:32 · račun 12/PJ1/3");
    expect(await memo("kava", receipt({ time: null, receiptNumber: null }))).toBe("kava");
  });

  it("falls back to the payee's history and to the name on the receipt", async () => {
    const s = await suggestReceiptExpense(db, receipt({ headerLines: ["Konzum"], merchant: "Konzum" }), { ...at, ai: { payeeId: "gone", lines: [] } });
    expect(s.payee).toMatchObject({ name: "Konzum", via: "name" });
    expect(s.categoryFrom).toBe("history");
  });

  it("keeps the payee the user chose for this seller before", async () => {
    const fields = receipt({ headerLines: ["Točka"], merchant: "Točka d.o.o." });
    await rememberReceiptPayee(db, fields, await tx("A", "2026-12-01", -100, "food", "Moj dućan"));
    const s = await suggestReceiptExpense(db, fields, { ...at, ai: { payeeId: await konzum(), lines: [] } });
    expect(s.payee).toMatchObject({ name: "Moj dućan", via: "learned" });
  });

  it("offers only payees of expenses, the most used first", async () => {
    await tx("A", "2026-12-02", 100000, null, "Poslodavac");
    const names = (await listReceiptPayees(db)).map((p) => p.name);
    expect(names[0]).toBe("Konzum");
    expect(names).not.toContain("Poslodavac");
  });

  it("fills in a payment slip and remembers its payee, also when the AI writes the whole name", async () => {
    const slip = parseHub3(["HRVHUB30", "EUR", "000000000004250", "", "", "", "PRIMJER ZAVOD ZA OSIGURAN", "", "", "HR1210010051863000160", "HR63", "1-2", "", "Premija za prosinac"].join("\n"))!;
    const fields = slipFields(slip, readReceipt(""));
    const first = await suggestReceiptExpense(db, fields, { accountId: "A", today: "2026-12-20" });
    expect(first.payee.kind).toBe("new");
    expect(first.input).toMatchObject({ accountId: "A", date: "2026-12-20", amount: -4250, memo: "Premija za prosinac" });
    await rememberReceiptPayee(db, fields, await tx("A", "2026-11-12", -6000, "home", "Osiguranje"));
    const next = await suggestReceiptExpense(db, { ...fields, merchant: "Primjer zavod za osiguranje" }, { ...at, today: "2026-12-20" });
    expect(next).toMatchObject({ payee: { name: "Osiguranje", via: "learned" }, input: { categoryId: "home" } });
  });
});
