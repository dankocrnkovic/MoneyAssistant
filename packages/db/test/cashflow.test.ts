import { beforeEach, describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import { balanceHistory, cashFlowForecast, migrate, recentTransactions, type ForecastOptions } from "../src/index.ts";

let db: NodeDb;

async function addRecurring(id: string, over: Record<string, string | number | null> = {}) {
  const r = {
    id, account_id: "A", payee_id: null, category_id: "bills", transfer_account_id: null, amount: -5000,
    memo: null, frequency: "monthly", interval: 1, anchor_date: "2026-12-25", anchor_instance: 0,
    next_instance: 0, end_date: null, max_count: null, auto_enter_days: null, finished: 0, ...over,
  };
  const cols = Object.keys(r);
  await db.execute(`INSERT INTO recurring (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, Object.values(r));
}

beforeEach(async () => {
  db = new NodeDb(":memory:");
  await migrate(db);
  await db.batch([
    { sql: "INSERT INTO account (id, name, type, currency, opening_balance) VALUES ('A','Tekući','bank','EUR',100000)" },
    { sql: "INSERT INTO account (id, name, type, currency, opening_balance) VALUES ('S','Štednja','bank','EUR',0)" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('EXP',NULL,'EXPENSE','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('INC',NULL,'INCOME','income')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('bills','EXP','Bills','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('food','EXP','Food','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('salary','INC','Salary','income')" },
    // Past: food 300/month for 3 months; bills are scheduled so they are not estimated.
    { sql: "INSERT INTO txn (id, account_id, date, amount, category_id, seq) VALUES ('f1','A','2026-09-10',-30000,'food',1)" },
    { sql: "INSERT INTO txn (id, account_id, date, amount, category_id, seq) VALUES ('f2','A','2026-10-10',-30000,'food',2)" },
    { sql: "INSERT INTO txn (id, account_id, date, amount, category_id, seq) VALUES ('f3','A','2026-11-10',-30000,'food',3)" },
    { sql: "INSERT INTO txn (id, account_id, date, amount, category_id, seq) VALUES ('b1','A','2026-11-25',-5000,'bills',4)" },
    // Entered ahead of time.
    { sql: "INSERT INTO txn (id, account_id, date, amount, category_id, seq) VALUES ('fut','A','2026-12-28',-1000,'food',5)" },
  ]);
  await addRecurring("BILL");
  await addRecurring("PAY", { category_id: "salary", amount: 200000, anchor_date: "2027-01-10" });
  await addRecurring("OLD", { anchor_date: "2026-12-01", amount: -700 }); // overdue
  await addRecurring("SAVE", { category_id: null, transfer_account_id: "S", amount: -20000, anchor_date: "2027-01-15" });
});

const opts: ForecastOptions = {
  accountIds: ["A"], today: "2026-12-16", until: "2027-01-31", includeOverdue: true, trendMonths: 0,
};

describe("cash flow forecast", () => {
  it("projects the balance from entered, scheduled and overdue items", async () => {
    const f = await cashFlowForecast(db, opts);
    expect(f.startBalance).toBe(100000 - 95000);
    expect(f.items.map((i) => `${i.date} ${i.amount}${i.overdue ? " overdue" : ""}`)).toEqual([
      "2026-12-16 -700 overdue",
      "2026-12-25 -5000", "2026-12-28 -1000",
      "2027-01-01 -700",
      "2027-01-10 200000", "2027-01-15 -20000", "2027-01-25 -5000",
    ]);
    expect(f.items.find((i) => i.recurringId === "SAVE")?.category).toBe("[Štednja]");
    expect(f.endBalance).toBe(5000 - 700 - 5000 - 1000 - 700 + 200000 - 20000 - 5000);
    expect(f.lowest).toEqual({ date: "2027-01-01", balance: 5000 - 700 - 5000 - 1000 - 700 });
    expect(f.months.map((m) => [m.month, m.inflow, m.outflow, m.endBalance])).toEqual([
      ["2026-12", 0, -6700, -1700],
      ["2027-01", 200000, -25700, 172600],
    ]);
    expect(f.daily).toHaveLength(47);
    expect(f.items.find((i) => i.recurringId === "BILL")?.isNext).toBe(true);
  });

  it("leaves out overdue items and transfers between selected accounts on request", async () => {
    const f = await cashFlowForecast(db, { ...opts, accountIds: ["A", "S"], includeOverdue: false });
    expect(f.items.some((i) => i.overdue)).toBe(false);
    expect(f.items.some((i) => i.recurringId === "SAVE")).toBe(false);
    const s = await cashFlowForecast(db, { ...opts, accountIds: ["S"] });
    expect(s.items.map((i) => [i.recurringId, i.amount, i.category])).toEqual([["SAVE", 20000, "[Tekući]"]]);
  });

  it("estimates unscheduled spending from past months", async () => {
    const f = await cashFlowForecast(db, { ...opts, trendMonths: 3 });
    const est = f.items.filter((i) => i.source === "estimate");
    // 300/month for food; 15 of 31 days of December remain.
    expect(est.map((e) => `${e.date} ${e.amount}`)).toEqual(["2026-12-16 -14516", "2027-01-01 -30000"]);
    expect(est[0].details).toEqual([{ category: "Food", amount: -30000 }]);
  });
});

describe("balance history", () => {
  it("rebuilds daily balances and monthly flows from the register", async () => {
    await db.batch([
      { sql: "INSERT INTO txn (id, account_id, date, amount, transfer_account_id, transfer_peer_id, seq) VALUES ('x1','A','2026-11-20',-10000,'S','x2',10)" },
      { sql: "INSERT INTO txn (id, account_id, date, amount, transfer_account_id, transfer_peer_id, seq) VALUES ('x2','S','2026-11-20',10000,'A','x1',11)" },
    ]);
    const h = await balanceHistory(db, ["A", "S"], "2026-10-01", "2026-11-30");
    expect(h.startBalance).toBe(100000 - 30000);
    expect(h.daily).toHaveLength(61);
    expect(h.daily[h.daily.length - 1]).toBe(100000 - 95000);
    // The transfer between the two selected accounts is neither inflow nor outflow.
    expect(h.months).toEqual([
      { month: "2026-10", inflow: 0, outflow: -30000, endBalance: 40000 },
      { month: "2026-11", inflow: 0, outflow: -35000, endBalance: 5000 },
    ]);
    expect(h.events.map((e) => e.amount)).toEqual([-30000, -30000, -5000]);
    const a = await balanceHistory(db, ["A"], "2026-11-01", "2026-11-30");
    expect(a.months[0].outflow).toBe(-45000);
  });
});

describe("recent transactions", () => {
  it("lists the latest transactions up to today, newest first", async () => {
    const r = await recentTransactions(db, "2026-12-16", 3);
    expect(r.map((t) => t.id)).toEqual(["b1", "f3", "f2"]);
    expect(r[0]).toMatchObject({ account: "Tekući", category: "Bills", amount: -5000 });
  });
});
