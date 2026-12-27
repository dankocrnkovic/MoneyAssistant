import { beforeAll, describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import { analyticsBreakdown, analyticsSeries, analyticsTransactions, migrate, saveTransaction } from "../src/index.ts";

let db: NodeDb;
const tx = (date: string, amount: number, categoryId: string | null, payeeName: string | null, extra = {}) =>
  saveTransaction(db, { accountId: "A", date, amount, payeeId: null, payeeName, categoryId,
    transferAccountId: null, memo: null, number: null, splits: [], ...extra });

beforeAll(async () => {
  db = new NodeDb(":memory:");
  await migrate(db);
  await db.batch([
    { sql: "INSERT INTO account (id, name, type, currency) VALUES ('A','Tekući','bank','EUR')" },
    { sql: "INSERT INTO account (id, name, type, currency) VALUES ('B','Štednja','bank','EUR')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('EXP',NULL,'EXPENSE','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('INC',NULL,'INCOME','income')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('auto','EXP','Automobile','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('fuel','auto','Gasoline','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('food','EXP','Food','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('sal','INC','Salary','income')" },
  ]);
  await tx("2026-01-05", -5000, "fuel", "INA");
  await tx("2026-01-20", -1000, "auto", "Servis");
  await tx("2026-02-03", -3000, "fuel", "INA");
  await tx("2026-02-10", 500, "fuel", "INA"); // refund reduces spending
  await tx("2025-02-10", -2000, "fuel", "INA");
  await tx("2026-02-15", -4000, null, "Konzum", { splits: [
    { categoryId: "food", amount: -3000, memo: null }, { categoryId: "fuel", amount: -1000, memo: null }] });
  await tx("2026-02-28", 300000, "sal", "Firma");
  await tx("2026-02-28", -10000, null, null, { transferAccountId: "B" }); // transfers are ignored
});

const year2026 = { kind: "expense" as const, from: "2026-01-01", to: "2026-12-31" };

describe("analytics", () => {
  it("sums spending per month with splits and refunds, ignoring transfers and income", async () => {
    expect(await analyticsSeries(db, year2026, "month")).toEqual([
      { period: "2026-01", value: 6000, count: 2 },
      { period: "2026-02", value: 6500, count: 3 },
    ]);
    expect(await analyticsSeries(db, { ...year2026, kind: "income" }, "year")).toEqual([{ period: "2026", value: 300000, count: 1 }]);
  });

  it("filters a top-level category including subcategories, and by payee", async () => {
    const auto = await analyticsSeries(db, { ...year2026, categoryId: "auto" }, "year");
    expect(auto).toEqual([{ period: "2026", value: 9500, count: 5 }]);
    const ina = await analyticsSeries(db, { kind: "expense", from: "2025-01-01", to: "2026-12-31", payeeId: await payee("INA") }, "year");
    expect(ina.map((p) => [p.period, p.value])).toEqual([["2025", 2000], ["2026", 7500]]);
  });

  it("breaks down by top-level category, by subcategory and by payee", async () => {
    const top = await analyticsBreakdown(db, year2026, "category");
    expect(top.map((r) => [r.name, r.value])).toEqual([["Automobile", 9500], ["Food", 3000]]);
    expect(top[0].periods).toEqual({ "2026-01": 6000, "2026-02": 3500 });
    const sub = await analyticsBreakdown(db, { ...year2026, categoryId: "auto" }, "category");
    expect(sub.map((r) => [r.name, r.value])).toEqual([["Gasoline", 8500], ["Automobile (izravno)", 1000]]);
    const payees = await analyticsBreakdown(db, year2026, "payee");
    expect(payees.map((r) => [r.name, r.value])).toEqual([["INA", 7500], ["Konzum", 4000], ["Servis", 1000]]);
  });

  it("goes down three levels, each with everything below it", async () => {
    await db.batch([
      { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('diesel','fuel','Diesel','expense')" },
      { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('winter','fuel','Winter diesel','expense')" },
    ]);
    await tx("2024-03-01", -700, "diesel", "INA");
    await tx("2024-03-02", -200, "winter", "INA");
    await tx("2024-03-03", -100, "fuel", "INA");
    await tx("2024-03-04", -50, "auto", "Servis");
    const y = { kind: "expense" as const, from: "2024-01-01", to: "2024-12-31" };
    const down = async (categoryId?: string) => (await analyticsBreakdown(db, { ...y, categoryId }, "category")).map((r) => [r.id, r.name, r.value]);
    expect(await down()).toEqual([["auto", "Automobile", 1050]]);
    expect(await down("auto")).toEqual([["fuel", "Gasoline", 1000], ["auto", "Automobile (izravno)", 50]]);
    expect(await down("fuel")).toEqual([["diesel", "Diesel", 700], ["winter", "Winter diesel", 200], ["fuel", "Gasoline (izravno)", 100]]);
    expect(await analyticsSeries(db, { ...y, categoryId: "fuel" }, "year")).toEqual([{ period: "2024", value: 1000, count: 3 }]);
    expect((await analyticsTransactions(db, { ...y, categoryId: "auto" }, 10)).map((r) => r.category)).toEqual([
      "Automobile", "Automobile : Gasoline", "Automobile : Gasoline : Winter diesel", "Automobile : Gasoline : Diesel"]);
  });

  it("gives values per day for a short period", async () => {
    const feb = { kind: "expense" as const, from: "2026-02-01", to: "2026-02-28" };
    expect((await analyticsSeries(db, feb, "day")).map((p) => [p.period, p.value])).toEqual([
      ["2026-02-03", 3000], ["2026-02-10", -500], ["2026-02-15", 4000]]);
    const [auto] = await analyticsBreakdown(db, feb, "category", "day");
    expect(auto).toMatchObject({ value: 3500, periods: { "2026-02-03": 3000, "2026-02-10": -500, "2026-02-15": 1000 } });
  });

  it("lists the lines behind a filter, newest first", async () => {
    const rows = await analyticsTransactions(db, { ...year2026, categoryId: "food" });
    expect(rows.map((r) => [r.date, r.category, r.value])).toEqual([["2026-02-15", "Food", 3000]]);
  });
});

async function payee(name: string): Promise<string> {
  return (await db.select<{ id: string }>("SELECT id FROM payee WHERE name = ?", [name]))[0].id;
}
