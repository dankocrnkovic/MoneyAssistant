import { beforeEach, describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import {
  deleteHoldingTxn, deleteTransaction, getHoldingEntries, getRegister, listAccounts, listHoldings, migrate, MIGRATIONS,
  portfolioValue, saveHolding, saveHoldingTxn, savePrices, saveTransaction, setSavingsBalance,
} from "../src/index.ts";

let db: NodeDb;
const balances = async () => Object.fromEntries((await listAccounts(db)).map((a) => [a.name, a.balance]));

describe("converting Money investment accounts", () => {
  it("turns trades into holdings and keeps the cash side", async () => {
    db = new NodeDb(":memory:");
    // Schema as Money's import left it (v1), then the v2 conversion.
    await db.execute("PRAGMA user_version = 0");
    for (const stmt of (MIGRATIONS[0] as string).split(/;\s*\n/)) if (stmt.trim()) await db.execute(stmt);
    await db.execute("PRAGMA user_version = 1");
    await db.batch([
      { sql: "INSERT INTO account (id, name, type, currency) VALUES ('A','Tekući','bank','EUR'), ('I','Investments','investment','EUR')" },
      { sql: "INSERT INTO security (id, name, symbol) VALUES ('nv','Nvidia',NULL), ('rf','Revolut Fund EUR',NULL), ('sx','SpaceX','US:SPCX')" },
      // buy Nvidia, buy fund, buy+sell SpaceX, each a transfer from A
      ...[
        ["1", "2024-11-18", 229896, "nv", "buy", 16.48, 139.5],
        ["2", "2026-01-01", 385101, "rf", "buy", 1, 3851.01],
        ["3", "2026-06-16", 99944, "sx", "buy", 5.81, 172.02],
        ["4", "2026-07-01", -20000, "sx", "sell", 1, 200],
      ].flatMap(([n, date, amt, sec, act, q, p]) => [
        { sql: "INSERT INTO txn (id, account_id, date, amount, transfer_account_id, transfer_peer_id, seq) VALUES (?, 'I', ?, ?, 'A', ?, ?)", params: [`i${n}`, date, amt, `a${n}`, Number(n) * 2] },
        { sql: "INSERT INTO txn (id, account_id, date, amount, transfer_account_id, transfer_peer_id, seq) VALUES (?, 'A', ?, ?, 'I', ?, ?)", params: [`a${n}`, date, -Number(amt), `i${n}`, Number(n) * 2 + 1] },
        { sql: "INSERT INTO security_trade (transaction_id, security_id, action, quantity, price) VALUES (?, ?, ?, ?, ?)", params: [`i${n}`, sec, act, q, p] },
      ]),
      { sql: "INSERT INTO security_price (security_id, date, price) VALUES ('nv','2026-10-01',170.5)" },
    ]);
    const before = (await balances())["Tekući"];
    await migrate(db);
    expect(await balances()).toEqual({ "Tekući": before });
    const hs = await listHoldings(db);
    expect(hs.map((h) => [h.name, h.kind, h.symbol])).toEqual([
      ["Nvidia", "stock", null], ["SpaceX", "stock", "SPCX"], ["Revolut Fund EUR", "savings", null],
    ]);
    const nv = hs.find((h) => h.name === "Nvidia")!;
    expect(nv).toMatchObject({ quantity: 16.48, costBasis: 229896, price: 170.5, value: Math.round(16.48 * 170.5 * 100) });
    expect(hs.find((h) => h.name === "Revolut Fund EUR")).toMatchObject({ balance: 385101, value: 385101 });
    const reg = await getRegister(db, "A");
    expect(reg.map((r) => r.category)).toEqual([
      "Portfelj: Kupnja · Nvidia", "Portfelj: Uplata · Revolut Fund EUR", "Portfelj: Kupnja · SpaceX", "Portfelj: Prodaja · SpaceX",
    ]);
    expect(reg.every((r) => r.isPortfolio && !r.isTransfer)).toBe(true);
  });
});

describe("portfolio entries", () => {
  beforeEach(async () => {
    db = new NodeDb(":memory:");
    await migrate(db);
    await db.execute("INSERT INTO account (id, name, type, currency, opening_balance) VALUES ('A','Tekući','bank','EUR',1000000)");
  });

  it("buys and sells through an account and refuses overselling", async () => {
    const id = await saveHolding(db, { kind: "stock", name: "Microsoft", symbol: "msft", institution: "Revolut", interestRate: null, notes: null });
    await saveHoldingTxn(db, { holdingId: id, date: "2026-01-10", action: "buy", quantity: 2, price: 400, fee: 100, accountId: "A" });
    const sell = await saveHoldingTxn(db, { holdingId: id, date: "2026-03-10", action: "sell", quantity: 1, price: 450, accountId: "A" });
    expect((await balances())["Tekući"]).toBe(1000000 - 80100 + 45000);
    await expect(saveHoldingTxn(db, { holdingId: id, date: "2026-04-01", action: "sell", quantity: 5, price: 450, accountId: "A" }))
      .rejects.toThrow(/više nego/);
    await savePrices(db, [{ holdingId: id, date: "2026-12-18", price: 422.4, quote: 452.15, currency: "USD", source: "Yahoo" }]);
    const [h] = await listHoldings(db);
    expect(h).toMatchObject({ symbol: "MSFT", quantity: 1, costBasis: 40050, realized: 4950, value: 42240, gain: 42240 - 40050 });
    const reg = await getRegister(db, "A");
    expect(reg[0]).toMatchObject({ payee: "Revolut", amount: -80100, isPortfolio: true });
    expect(reg[0].memo).toContain("Microsoft: kupnja 2 × 400,00 €");
    // The register refuses to edit it, deleting either side removes both.
    await expect(saveTransaction(db, { id: reg[0].id, accountId: "A", date: "2026-01-10", amount: -1, payeeId: null, payeeName: null,
      categoryId: null, transferAccountId: null, memo: null, number: null, splits: [] })).rejects.toThrow(/portfelju/);
    await deleteTransaction(db, reg[1].id);
    expect((await getHoldingEntries(db, id)).map((e) => e.action)).toEqual(["buy"]);
    void sell;
  });

  it("edits an entry by replacing it and its cash transaction", async () => {
    const id = await saveHolding(db, { kind: "stock", name: "Nvidia", symbol: "NVDA", institution: null, interestRate: null, notes: null });
    const e = await saveHoldingTxn(db, { holdingId: id, date: "2026-01-10", action: "buy", quantity: 1, price: 100, accountId: "A" });
    await saveHoldingTxn(db, { id: e, holdingId: id, date: "2026-01-11", action: "buy", quantity: 2, price: 100, accountId: "A" });
    expect((await balances())["Tekući"]).toBe(1000000 - 20000);
    expect(await db.select("SELECT id FROM txn")).toHaveLength(1);
    await deleteHoldingTxn(db, e);
    expect((await balances())["Tekući"]).toBe(1000000);
  });

  it("keeps savings: deposits, withdrawals and the stated balance as interest", async () => {
    const id = await saveHolding(db, { kind: "savings", name: "Oročena štednja", symbol: "X", institution: "PBZ", interestRate: 2.5, notes: null });
    await saveHoldingTxn(db, { holdingId: id, date: "2026-01-01", action: "deposit", amount: 500000, accountId: "A" });
    await setSavingsBalance(db, id, "2026-12-01", 510000);
    await expect(saveHoldingTxn(db, { holdingId: id, date: "2026-12-02", action: "withdraw", amount: 600000, accountId: "A" }))
      .rejects.toThrow(/veća od stanja/);
    await saveHoldingTxn(db, { holdingId: id, date: "2026-12-02", action: "withdraw", amount: 10000, accountId: "A" });
    const [h] = await listHoldings(db);
    expect(h).toMatchObject({ symbol: null, interestRate: 2.5, costBasis: 490000, interest: 10000, balance: 500000, value: 500000, gain: 10000 });
    expect((await balances())["Tekući"]).toBe(1000000 - 500000 + 10000);
  });
});

describe("portfolio history", () => {
  it("values holdings day by day at the latest known price", async () => {
    db = new NodeDb(":memory:");
    await migrate(db);
    await db.execute("INSERT INTO account (id, name, type, currency, opening_balance) VALUES ('A','Tekući','bank','EUR',1000000)");
    const { portfolioHistory } = await import("../src/index.ts");
    const s = await saveHolding(db, { kind: "stock", name: "X", symbol: "X", institution: null, interestRate: null, notes: null });
    const v = await saveHolding(db, { kind: "savings", name: "S", symbol: null, institution: null, interestRate: null, notes: null });
    await saveHoldingTxn(db, { holdingId: s, date: "2026-01-02", action: "buy", quantity: 10, price: 10, accountId: "A" });
    await saveHoldingTxn(db, { holdingId: v, date: "2026-01-03", action: "deposit", amount: 5000, accountId: "A" });
    await savePrices(db, [{ holdingId: s, date: "2026-01-04", price: 12 }]);
    const h = await portfolioHistory(db, "2026-01-01", "2026-01-05");
    expect(h.values).toEqual([0, 10000, 15000, 17000, 17000]);
    expect(h.invested).toEqual([0, 10000, 15000, 15000, 15000]);
  });
});

describe("total with an entry dated later", () => {
  it("counts the money once: in the account until that day, in the portfolio from it", async () => {
    db = new NodeDb(":memory:");
    await migrate(db);
    await db.execute("INSERT INTO account (id, name, type, currency, opening_balance) VALUES ('A','Tekući','bank','EUR',1000000)");
    const holdingId = await saveHolding(db, { kind: "savings", name: "Štednja", symbol: null, institution: null, interestRate: null, notes: null });
    await saveHoldingTxn(db, {
      holdingId, action: "deposit", date: "2027-01-10", quantity: null, price: null, amount: 200000, fee: 0, accountId: "A", memo: null,
    });
    const on = async (today: string) => [(await listAccounts(db, today))[0].balance, (await portfolioValue(db, today)).value];
    expect(await on("2027-01-09")).toEqual([1000000, 0]);
    expect(await on("2027-01-10")).toEqual([800000, 200000]);
  });
});
