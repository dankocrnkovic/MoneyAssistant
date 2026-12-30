import { beforeEach, describe, expect, it } from "vitest";
import { readStatement } from "@money/core";
import { NodeDb } from "../src/node.ts";
import {
  addAttachment, addInboxBill, defaultChoice, deleteAccount, deleteCategory, deletePayee, deleteTransaction, forgetStatementRule, getInboxBill, getTransaction, importStatement,
  linkBill, listStatementImports, migrate, newChoice, reviewStatement, saveRecurring, saveTransaction, setAccountClosed, statementBalance,
  statementDescriptions, undoPreview, undoStatementImport, type ImportOptions, type RecurringInput, type ReviewRow, type StatementChoice,
  type StatementReview, type TransactionInput,
} from "../src/index.ts";

// Every statement, shop and person here is made up.
const TODAY = "2026-12-31";
const HEAD = "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance";
type Line = [at: string, description: string, amount: string, type?: string];

/** A statement with a running balance; a card payment is booked a day later. */
function statement(lines: Line[], start = 1000) {
  let balance = Math.round(start * 100);
  return readStatement([HEAD, ...lines.map(([at, text, amount, type = "Card Payment"]) => {
    balance += Math.round(Number(amount) * 100);
    const day = new Date(Date.parse(`${at.slice(0, 10)}T00:00:00Z`) + (type === "Card Payment" ? 86_400_000 : 0)).toISOString().slice(0, 10);
    return `${type},Current,${at},${day}${at.slice(10)},"${text}",${amount},0.00,EUR,COMPLETED,${(balance / 100).toFixed(2)}`;
  })].join("\n"), "EUR");
}

let db: NodeDb;
beforeEach(async () => {
  db = new NodeDb(":memory:");
  await migrate(db);
  await db.batch([
    { sql: "INSERT INTO account (id, name, type, currency, opening_balance) VALUES ('A','Tekući','bank','EUR',100000)" },
    { sql: "INSERT INTO account (id, name, type, currency) VALUES ('S','Štednja','savings','EUR')" },
    { sql: "INSERT INTO account (id, name, type, currency) VALUES ('B','Drugi','bank','EUR')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('EXP',NULL,'EXPENSE','expense')" },
    ...["food:Hrana", "home:Kućanstvo", "power:Struja", "fuel:Gorivo"].map((c) => {
      const [id, name] = c.split(":");
      return { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES (?,'EXP',?,'expense')", params: [id, name] };
    }),
  ]);
});

const tx = (date: string, amount: number, payeeName: string | null, over: Partial<TransactionInput> = {}) =>
  saveTransaction(db, { accountId: "A", date, amount, payeeId: null, payeeName, categoryId: "food", transferAccountId: null, memo: null, number: null, splits: [], ...over });
const review = (s: ReturnType<typeof statement>, accountId = "A") => reviewStatement(db, s, accountId, TODAY);
const defaults = (r: StatementReview) => new Map(r.rows.flatMap((x): [number, StatementChoice][] => {
  const c = defaultChoice(x);
  return c ? [[x.row.index, c]] : [];
}));
/** Reviews and imports, with choices for some rows on top of the ones chosen by themselves. */
async function bring(s: ReturnType<typeof statement>, over: Record<number, StatementChoice | null> = {}, opts: ImportOptions = {}, accountId = "A") {
  const r = await review(s, accountId);
  const choices = defaults(r);
  for (const [i, c] of Object.entries(over)) if (c) choices.set(Number(i), c); else choices.delete(Number(i));
  return { ...await importStatement(db, s, r, choices, opts), review: r, balance: statementBalance(s, r, choices) };
}
const states = (r: { rows: ReviewRow[] }) => r.rows.map((x) => x.state);
const register = (accountId = "A") => db.select<{ date: string; amount: number; payee: string | null; category_id: string | null }>(
  "SELECT t.date, t.amount, p.name AS payee, t.category_id FROM txn t LEFT JOIN payee p ON p.id = t.payee_id WHERE t.account_id = ? ORDER BY t.date, t.seq", [accountId]);
const as = (r: ReviewRow, over: Partial<StatementChoice & { kind: "new" }>) => ({ ...newChoice(r), ...over });
/** Everything the user's data is made of, for comparing before and after. */
async function content() {
  const out: Record<string, unknown> = {};
  for (const [table, cols, by] of [
    ["account", "id, opening_balance", "id"], ["payee", "id, name", "id"], ["setting", "*", "key"], ["recurring", "*", "id"], ["recurring_instance", "*", "recurring_id, instance"],
    ["txn", "*", "id"], ["txn_split", "transaction_id, line_no, amount, category_id, memo", "transaction_id, line_no"],
    ["inbox_bill", "id, status, recurring_id, instance, txn_id", "id"],
  ]) out[table] = await db.select(`SELECT ${cols} FROM ${table} ORDER BY ${by}`);
  return out;
}

const SHOPS: Line[] = [
  ["2026-12-01 08:00:00", "Kiosk Primjer", "-9.00"],
  ["2026-12-02 09:00:00", "Dostavko*DOSTAVKO ZAQWX1PLM*Zagreb", "-21.40"],
  ["2026-12-05 09:00:00", "Dostavko*DOSTAVKO QQWEX7PLM*Zagreb", "-15.00"],
];

describe("importing a statement", () => {
  it("enters new rows on the day of the payment, with one new payee for equal shops", async () => {
    const { written, balance } = await bring(statement(SHOPS));
    expect(written).toBe(3);
    expect(await register()).toEqual([
      { date: "2026-12-01", amount: -900, payee: "Kiosk Primjer", category_id: null },
      { date: "2026-12-02", amount: -2140, payee: "Dostavko", category_id: null },
      { date: "2026-12-05", amount: -1500, payee: "Dostavko", category_id: null },
    ]);
    expect(await db.select("SELECT name FROM payee ORDER BY name")).toEqual([{ name: "Dostavko" }, { name: "Kiosk Primjer" }]);
    expect(balance).toMatchObject({ app: 95460, bank: 95460, difference: 0 });
  });

  it("brings nothing new from the same file, and only the new rows of an overlapping one", async () => {
    await bring(statement(SHOPS));
    const again = await review(statement(SHOPS));
    expect(states(again)).toEqual(["imported", "imported", "imported"]);
    expect(statementBalance(statement(SHOPS), again, new Map())).toMatchObject({ difference: 0 });
    const next = statement([...SHOPS.slice(1), ["2026-12-09 09:00:00", "Knjižara", "-12.00"]], 991);
    const { written, balance } = await bring(next);
    expect(written).toBe(1);
    expect(balance).toMatchObject({ difference: 0, before: 0 });
  });

  it("counts equal rows: the third is new when two were imported", async () => {
    // Dates without a time, so nothing else tells them apart.
    const same = (n: number) => readStatement([HEAD, ...Array(n).fill("Card Payment,Current,2026-12-01,2026-12-01,Kiosk,-2,0,EUR,COMPLETED,")].join("\n"), "EUR");
    await bring(same(2));
    expect(states(await review(same(3)))).toEqual(["imported", "imported", "new"]);
  });

  it("recognizes what was entered by hand, without changing it", async () => {
    const id = await tx("2026-12-01", -900, "Kiosk");
    await tx("2026-12-02", -2140, "Večera");
    const s = statement(SHOPS);
    const r = await review(s);
    expect(states(r)).toEqual(["entered", "maybe", "new"]);
    expect(r.rows[1].txn).toMatchObject({ payee: "Večera", category: "Hrana", amount: -2140 });
    const before = await getTransaction(db, id);
    const { written, matched } = await bring(s);
    // The one that is asked about waits, and comes again.
    expect([written, matched]).toEqual([1, 1]);
    expect(await getTransaction(db, id)).toEqual(before);
    expect(states(await review(s))).toEqual(["imported", "maybe", "imported"]);
  });

  it("does not offer again what was left out, or deleted after it was imported", async () => {
    const s = statement(SHOPS);
    await bring(s, { 0: { kind: "skip" } });
    const [first] = await db.select<{ id: string }>("SELECT id FROM txn WHERE amount = -2140");
    await deleteTransaction(db, first.id);
    const r = await review(s);
    expect(states(r)).toEqual(["skipped", "skipped", "imported"]);
    expect(defaultChoice(r.rows[0])).toBeNull();
    // Unless the user wants it after all.
    await bring(s, { 0: newChoice(r.rows[0]) });
    expect(states(await review(s))).toEqual(["imported", "skipped", "imported"]);
  });

  it("writes nothing when a part of it fails", async () => {
    const s = statement(SHOPS);
    const r = await review(s);
    const before = await content();
    const choices = defaults(r);
    choices.set(2, as(r.rows[2], { categoryId: "no-such-category" }));
    await expect(importStatement(db, s, r, choices)).rejects.toThrow();
    expect(await content()).toEqual(before);
  });

  it("refuses when the account changed since the review", async () => {
    const s = statement(SHOPS);
    const r = await review(s);
    await tx("2026-12-01", -900, "Kiosk");
    await expect(importStatement(db, s, r, defaults(r))).rejects.toThrow(/međuvremenu/);
    await expect(importStatement(db, s, await review(s), new Map())).rejects.toThrow(/Nijedna/);
  });

  it("sets the opening balance of an account without transactions only", async () => {
    const s = statement(SHOPS, 50);
    const { importId } = await bring(s, {}, { openingBalance: 5000 }, "B");
    expect(await db.select("SELECT opening_balance FROM account WHERE id = 'B'")).toEqual([{ opening_balance: 5000 }]);
    await undoStatementImport(db, importId, { keepChanged: false });
    expect(await db.select("SELECT opening_balance FROM account WHERE id = 'B'")).toEqual([{ opening_balance: 0 }]);
    await tx("2026-12-01", -900, "Kiosk", { accountId: "B" });
    await expect(bring(s, {}, { openingBalance: 5000 }, "B")).rejects.toThrow(/bez transakcija/);
  });

  it("keeps the bank's description with the transaction", async () => {
    await bring(statement(SHOPS));
    expect([...(await statementDescriptions(db, "A")).values()]).toEqual(SHOPS.map((l) => l[1]));
  });
});

describe("the balance", () => {
  it("tells what is not on the statement and what is not entered", async () => {
    await tx("2026-11-20", -500, "Staro");
    await tx("2026-12-03", -700, "Kiosk Drugi");
    const s = statement(SHOPS);
    const r = await review(s);
    const choices = defaults(r);
    choices.delete(1);
    expect(statementBalance(s, r, choices)).toMatchObject({ before: -500, unwritten: -2140, amounts: 0, missing: [{ amount: -700 }], difference: -500 - 700 + 2140 });
  });
});

describe("what is remembered", () => {
  const later = statement([["2027-01-02 10:00:00", "Dostavko*DOSTAVKO ABCDE5FGH*Split", "-30.00"], ["2027-01-03 10:00:00", "Dostavko*REFUND", "5.00", "Card Refund"]]);

  it("suggests the payee and category chosen for the same description", async () => {
    const s = statement(SHOPS);
    const r = await review(s);
    await bring(s, { 1: as(r.rows[1], { payeeName: "Dostava", categoryId: "food" }), 2: as(r.rows[2], { payeeName: "Dostava", categoryId: "food" }) });
    const next = (await review(later)).rows;
    expect(next[0].suggestion).toMatchObject({ payeeName: "Dostava", categoryId: "food", from: "rule" });
    // A refund: the payee and the category of the purchases.
    expect(next[1].suggestion).toMatchObject({ payeeName: "Dostava", categoryId: "food", from: "history" });
    await forgetStatementRule(db, next[0].ruleKey!);
    expect((await review(later)).rows[0].suggestion).toMatchObject({ payeeId: null, payeeName: "Dostavko", from: null });
  });

  it("remembers only the payee when the categories differ, and nothing when told so", async () => {
    const s = statement(SHOPS);
    const r = await review(s);
    await bring(s, {
      0: as(r.rows[0], { categoryId: "home", remember: false }),
      1: as(r.rows[1], { categoryId: "food" }), 2: as(r.rows[2], { categoryId: "home" }),
    });
    const rules = await db.select<{ key: string; value: string }>("SELECT key, value FROM setting WHERE key LIKE 'statementRule:%'");
    expect(rules.map((x) => x.key)).toEqual(["statementRule:-:dostavko"]);
    expect(JSON.parse(rules[0].value)).toMatchObject({ categoryId: null, split: null });
  });

  it("repeats a split, the largest line taking the difference, and asks when it cannot", async () => {
    const s = statement(SHOPS);
    const r = await review(s);
    await bring(s, { 1: as(r.rows[1], { splits: [{ categoryId: "food", amount: -1500, memo: null }, { categoryId: "home", amount: -640, memo: null }] }), 2: null });
    expect((await review(later)).rows[0].suggestion.splits.map((l) => l.amount)).toEqual([-2360, -640]);
    const small = (await review(statement([["2027-01-02 10:00:00", "Dostavko", "-6.00"]]))).rows[0];
    expect(small.suggestion).toMatchObject({ splits: [], needsSplit: true });
    expect(defaultChoice(small)).toBeNull();
  });

  it("learns the payee from a transaction the user recognized", async () => {
    const id = await tx("2026-12-10", -3800, "Gorivo", { categoryId: "fuel" });
    await bring(statement([["2026-12-10 08:00:00", "Pumpa Primjer 012", "-38.00"]]), { 0: { kind: "match", txnId: id, takeAmount: false } });
    const [next] = (await review(statement([["2027-01-10 08:00:00", "PUMPA PRIMJER 034", "-41.00"]]))).rows;
    expect(next.suggestion).toMatchObject({ payeeName: "Gorivo", categoryId: "fuel", from: "rule" });
  });

  it("does not take a person for another one with the same surname", async () => {
    await saveTransaction(db, { accountId: "A", date: "2026-10-01", amount: -500, payeeId: null, payeeName: "Iva Primjerić", categoryId: "food", transferAccountId: null, memo: null, number: null, splits: [] });
    const r = await review(statement([["2026-12-01 08:00:00", "To Ana Primjerić", "-20.00", "Transfer"], ["2026-12-02 08:00:00", "To Iva Primjerić", "-30.00", "Transfer"]]));
    expect(r.rows.map((x) => x.suggestion.payeeName)).toEqual(["Ana Primjerić", "Iva Primjerić"]);
    expect(r.rows.map((x) => !!x.suggestion.payeeId)).toEqual([false, true]);
  });
  it("follows a deleted payee, category and account", async () => {
    const s = statement([...SHOPS, ["2026-12-06 08:00:00", "Top-up by *0000", "50.00", "Transfer"]]);
    const r = await review(s);
    await bring(s, { 1: as(r.rows[1], { categoryId: "food" }), 2: as(r.rows[2], { categoryId: "food" }), 3: as(r.rows[3], { payeeName: null, transferAccountId: "B" }) });
    const rule = async (key: string) => {
      const [x] = await db.select<{ value: string }>("SELECT value FROM setting WHERE key = ?", [`statementRule:${key}`]);
      return x ? JSON.parse(x.value) as { payeeId: string; categoryId: string } : null;
    };
    const [{ id: other }] = await db.select<{ id: string }>("SELECT id FROM payee WHERE name = 'Kiosk Primjer'");
    await deletePayee(db, (await rule("-:dostavko"))!.payeeId, other);
    await deleteCategory(db, "food", "home");
    expect(await rule("-:dostavko")).toMatchObject({ payeeId: other, categoryId: "home" });
    expect(await rule("+:top-up by *0000")).toMatchObject({ transferAccountId: "B" });
    await setAccountClosed(db, "B", true);
    await deleteAccount(db, "B");
    expect(await rule("+:top-up by *0000")).toBeNull();
    expect(await listStatementImports(db, "A")).toHaveLength(1);
  });
});

describe("transfers", () => {
  const out = statement([["2026-12-06 08:00:00", "Transfer to Ana Primjer", "-50.00", "Transfer"]]);

  it("asks who the other side is, then knows it", async () => {
    const r = await review(out);
    expect(states(r)).toEqual(["new"]);
    expect(defaultChoice(r.rows[0])).toBeNull();
    await bring(out, { 0: as(r.rows[0], { payeeName: null, transferAccountId: "B" }) });
    expect(await register("B")).toMatchObject([{ date: "2026-12-06", amount: 5000 }]);
    const next = await review(statement([["2027-01-06 08:00:00", "Transfer to Ana Primjer", "-70.00", "Transfer"]]));
    expect(defaultChoice(next.rows[0])).toMatchObject({ kind: "new", transferAccountId: "B" });
  });

  it("finds its other side entered already when that account's statement comes", async () => {
    const r = await review(out);
    await bring(out, { 0: as(r.rows[0], { payeeName: null, transferAccountId: "B" }) });
    const other = statement([["2026-12-06 08:00:01", "Uplata s računa", "50.00", "Transfer"]]);
    expect(states(await review(other, "B"))).toEqual(["entered"]);
    await bring(other, {}, {}, "B");
    expect(await register("B")).toHaveLength(1);
  });
});

describe("rounding up", () => {
  const SAVE = "To EUR Savings Primjer";
  const lines: Line[] = [
    ["2026-11-29 08:00:00", "Kiosk", "-9.40"], ["2026-11-29 08:00:01", SAVE, "-0.60", "Transfer"],
    ["2026-12-01 08:00:00", "Kiosk", "-9.30"], ["2026-12-01 08:00:01", SAVE, "-0.70", "Transfer"],
    ["2026-12-03 08:00:00", "Kiosk", "-9.00"], ["2026-12-03 08:00:01", SAVE, "-1.00", "Transfer"],
  ];
  const more: Line[] = [["2026-12-09 08:00:00", "Kiosk", "-9.80"], ["2026-12-09 08:00:01", SAVE, "-0.20", "Transfer"]];

  it("is one transfer a month, which grows with the next statement, and shrinks when that is undone", async () => {
    const s = statement(lines);
    const r = await review(s);
    expect(r.roundUpAccountId).toBeNull();
    const round = Object.fromEntries(r.rows.filter((x) => x.state === "roundUp").map((x) => [x.row.index, { kind: "round" } as const]));
    await expect(bring(s, round)).rejects.toThrow(/zaokruživanje/);
    const { written, balance } = await bring(s, round, { roundUpAccountId: "S", roundUpMemo: "Zaokruživanje" });
    expect(written).toBe(5);
    expect(balance!.difference).toBe(0);
    expect(await register("S")).toMatchObject([{ date: "2026-11-29", amount: 60 }, { date: "2026-12-03", amount: 170 }]);

    const s2 = statement([...lines.slice(2), ...more], 990);
    const r2 = await review(s2);
    expect(r2.roundUpAccountId).toBe("S");
    const before = await register("S");
    const { importId, balance: b2 } = await bring(s2, {}, { roundUpAccountId: "S" });
    expect(b2).toMatchObject({ difference: 0, before: 0, amounts: 0 });
    expect(await register("S")).toMatchObject([{ amount: 60 }, { date: "2026-12-09", amount: 190 }]);
    expect(await undoPreview(db, importId)).toMatchObject({ created: 2, changed: [] });
    await undoStatementImport(db, importId, { keepChanged: false });
    expect((await register("S")).map((x) => x.amount)).toEqual(before.map((x) => x.amount));
  });
});

const monthly = (over: Partial<RecurringInput> = {}): RecurringInput => ({
  accountId: "A", payeeId: null, payeeName: "Struja", categoryId: "power", transferAccountId: null, amount: -4500, memo: "Ugovor 1", splits: [],
  frequency: "monthly", interval: 1, nextDate: "2026-12-10", endDate: null, remaining: null, autoEnterDays: null, ...over,
});
const power = (amount: string, at = "2026-12-12 07:00:00"): Line => [at, "STRUJA d.o.o.", amount];

describe("upcoming items", () => {
  const nextOf = async (id: string) => (await db.select<{ next_instance: number }>("SELECT next_instance FROM recurring WHERE id = ?", [id]))[0].next_instance;

  it("enters one with the same amount by itself, and asks about another amount", async () => {
    const id = await saveRecurring(db, monthly());
    const r = await review(statement([power("-51.20")]));
    expect(r.rows[0]).toMatchObject({ state: "due", sure: false, due: { payee: "Struja", amount: -4500, dueDate: "2026-12-10" } });
    expect(defaultChoice(r.rows[0])).toBeNull();
    await bring(statement([power("-45.00")]));
    expect(await register()).toEqual([{ date: "2026-12-12", amount: -4500, payee: "Struja", category_id: "power" }]);
    expect(await nextOf(id)).toBe(1);
  });

  it("fits the item's split to the amount, or asks for one", async () => {
    const id = await saveRecurring(db, monthly({ categoryId: null, splits: [{ categoryId: "power", amount: -4000, memo: null }, { categoryId: "home", amount: -500, memo: null }] }));
    const low = statement([power("-18.00")]);
    expect((await review(low)).rows[0].due).toMatchObject({ needsSplit: false });
    await saveRecurring(db, { ...monthly({ categoryId: null, splits: [{ categoryId: "power", amount: -2500, memo: null }, { categoryId: "home", amount: -2000, memo: null }] }), id });
    expect((await review(low)).rows[0].due).toMatchObject({ needsSplit: true });
    await expect(bring(low, { 0: { kind: "due", recurringId: id, splits: null } })).rejects.toThrow(/splita/);
    await bring(low, { 0: { kind: "due", recurringId: id, splits: [{ categoryId: "power", amount: -1000, memo: null }, { categoryId: "home", amount: -800, memo: null }] } });
    expect(await nextOf(id)).toBe(1);
  });

  it("enters two overdue instances of one item, oldest first, and takes them back", async () => {
    const id = await saveRecurring(db, monthly({ nextDate: "2026-11-10" }));
    const before = await content();
    const { importId } = await bring(statement([power("-45.00", "2026-11-11 07:00:00"), power("-45.00")]));
    expect(await db.select("SELECT date, recurring_instance AS n FROM txn ORDER BY date")).toEqual([{ date: "2026-11-11", n: 0 }, { date: "2026-12-12", n: 1 }]);
    expect(await nextOf(id)).toBe(2);
    await undoStatementImport(db, importId, { keepChanged: false });
    expect(await content()).toEqual(before);
  });

  it("pays the bill linked to the instance, and takes that back too", async () => {
    const id = await saveRecurring(db, monthly());
    const bill = (await addInboxBill(db, {
      receivedAt: "2026-12-05", sender: "racuni@struja.example", subject: null, filePath: null, fileSha256: null, hub3Raw: null, payeeName: "STRUJA D.O.O.", iban: null,
      model: "HR01", reference: "123-456", description: null, amount: 5120, dueDate: "2026-12-15", extractedBy: "manual",
    }))!;
    await linkBill(db, bill.id, id);
    const before = await content();
    const s = statement([power("-51.20")]);
    expect((await review(s)).rows[0]).toMatchObject({ state: "due", sure: true, due: { amount: -5120 } });
    const { importId } = await bring(s);
    expect(await db.select("SELECT amount, memo FROM txn")).toEqual([{ amount: -5120, memo: "Ugovor 1 · HR01 123-456" }]);
    expect(await getInboxBill(db, bill.id)).toMatchObject({ status: "entered" });
    await undoStatementImport(db, importId, { keepChanged: false });
    expect(await content()).toEqual(before);
  });

  it("corrects the amount of one that was entered by itself, when told to", async () => {
    const id = await saveRecurring(db, monthly());
    const t = await tx("2026-12-10", -4500, "Struja", { categoryId: "power", recurring: { id, instance: 0 } });
    const s = statement([power("-61.20")]);
    const r = await review(s);
    expect(r.rows[0]).toMatchObject({ state: "maybe", canTakeAmount: true, txn: { id: t } });
    const before = await content();
    const { importId, balance } = await bring(s, { 0: { kind: "match", txnId: t, takeAmount: true } });
    expect(balance!.difference).toBe(0);
    expect((await getTransaction(db, t))!.amount).toBe(-6120);
    await undoStatementImport(db, importId, { keepChanged: false });
    expect(await content()).toEqual(before);
  });

  it("does not open an instance again when the next one is entered", async () => {
    const id = await saveRecurring(db, monthly());
    const { importId } = await bring(statement([power("-45.00")]));
    await tx("2027-01-10", -4500, "Struja", { recurring: { id, instance: 1 } });
    await undoStatementImport(db, importId, { keepChanged: false });
    expect(await nextOf(id)).toBe(2);
    expect(await register()).toHaveLength(1);
  });
});

describe("undoing", () => {
  it("leaves everything as it was before the import", async () => {
    await tx("2026-12-01", -900, "Kiosk");
    await bring(statement([["2026-11-15 08:00:00", "Dostavko", "-5.00"]]));
    const before = await content();
    const s = statement([...SHOPS, ["2026-12-06 08:00:00", "Transfer to Ana Primjer", "-50.00", "Transfer"]]);
    const r = await review(s);
    const { importId } = await bring(s, {
      1: as(r.rows[1], { categoryId: "food" }), 2: as(r.rows[2], { categoryId: "food" }), 3: as(r.rows[3], { payeeName: null, transferAccountId: "B" }),
    });
    expect(await content()).not.toEqual(before);
    expect(await undoPreview(db, importId)).toEqual({ created: 3, changed: [] });
    await undoStatementImport(db, importId, { keepChanged: false });
    expect(await content()).toEqual(before);
    expect(states(await review(s))).toEqual(["entered", "new", "new", "new"]);
  });

  it("names what was changed since or has a photo, and can leave it", async () => {
    const { importId } = await bring(statement(SHOPS));
    const [a, b] = await db.select<{ id: string }>("SELECT id FROM txn ORDER BY date");
    await saveTransaction(db, { ...(await getTransaction(db, a.id))!, memo: "poklon" });
    await addAttachment(db, { txnId: b.id, filePath: "bills/2026/x.jpg", sha256: "0".repeat(64), name: "x.jpg", size: 1 });
    expect((await undoPreview(db, importId)).changed.map((t) => t.id)).toEqual([a.id, b.id]);
    await undoStatementImport(db, importId, { keepChanged: true });
    expect((await db.select<{ id: string }>("SELECT id FROM txn ORDER BY date")).map((t) => t.id)).toEqual([a.id, b.id]);
    // Their payees stay with them.
    expect(await db.select("SELECT name FROM payee ORDER BY name")).toEqual([{ name: "Dostavko" }, { name: "Kiosk Primjer" }]);
    expect(await listStatementImports(db, "A")).toEqual([]);
  });

  it("keeps a rule that was changed since", async () => {
    const s = statement(SHOPS);
    const { importId } = await bring(s);
    await db.execute("UPDATE setting SET value = '{\"v\":1}' WHERE key = 'statementRule:-:dostavko'");
    await undoStatementImport(db, importId, { keepChanged: false });
    expect(await db.select("SELECT key FROM setting WHERE key LIKE 'statement%'")).toEqual([{ key: "statementRule:-:dostavko" }]);
  });
});
