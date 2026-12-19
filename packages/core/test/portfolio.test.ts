import { describe, expect, it } from "vitest";
import { marketValue, parseEcbDaily, parseYahooChart, parseYahooSearch, position, toEur, type HoldingEntry } from "../src/index.ts";

const e = (date: string, action: HoldingEntry["action"], amount: number, quantity: number | null = null, price: number | null = null, fee = 0): HoldingEntry =>
  ({ date, action, amount, quantity, price, fee });

describe("portfolio math", () => {
  it("uses average cost for sells and tracks realized gain", () => {
    const p = position("stock", [
      e("2024-01-01", "buy", 10000, 10, 10),
      e("2024-02-01", "buy", 20000, 10, 20, 100),
      e("2024-03-01", "sell", 15000, 5, 30, 50),
      e("2024-04-01", "dividend", 300),
    ]);
    // 20 units for 301,00 → 15,05 each; 5 sold cost 75,25, proceeds 149,50.
    expect(p.quantity).toBe(15);
    expect(p.costBasis).toBe(30100 - 7525);
    expect(p.realized).toBe(14950 - 7525);
    expect(p.avgPrice).toBeCloseTo(15.05, 6);
    expect(p.dividends).toBe(300);
  });

  it("closes a position sold in full", () => {
    const p = position("stock", [e("2024-12-10", "buy", 10000, 0.247042, 404.79), e("2025-06-28", "sell", 8013, 0.247042, 324.34)]);
    expect(p).toMatchObject({ quantity: 0, costBasis: 0, realized: -1987, avgPrice: null });
  });

  it("sums savings", () => {
    const p = position("savings", [e("2024-01-01", "deposit", 100000), e("2024-06-01", "interest", 1500), e("2024-07-01", "withdraw", 20000)]);
    expect(p).toMatchObject({ costBasis: 80000, interest: 1500, balance: 81500 });
    expect(marketValue(16.48, 172.5)).toBe(284280);
  });
});

describe("price services", () => {
  it("reads a Yahoo chart response", () => {
    const q = parseYahooChart({ chart: { result: [{ meta: { symbol: "MSFT", currency: "USD", regularMarketPrice: 452.15, regularMarketTime: 1797627601, longName: "Microsoft Corporation" } }] } });
    expect(q).toEqual({ symbol: "MSFT", price: 452.15, currency: "USD", date: "2026-12-18", name: "Microsoft Corporation" });
    expect(parseYahooChart({ chart: { result: null, error: { code: "Not Found" } } })).toBeNull();
  });

  it("reads Yahoo search results, keeping securities only", () => {
    const r = parseYahooSearch({ quotes: [
      { symbol: "NVDA", quoteType: "EQUITY", longname: "NVIDIA Corporation", exchDisp: "NASDAQ", typeDisp: "Equity" },
      { symbol: "SNVDA=F", quoteType: "FUTURE", shortname: "NVIDIA future" },
    ] });
    expect(r).toEqual([{ symbol: "NVDA", name: "NVIDIA Corporation", exchange: "NASDAQ", type: "Equity" }]);
  });

  it("reads ECB rates and converts to EUR", () => {
    const xml = `<Cube><Cube time='2026-12-18'><Cube currency='USD' rate='1.0704'/><Cube currency='GBP' rate='0.83648'/></Cube></Cube>`;
    const ecb = parseEcbDaily(xml)!;
    expect(ecb.date).toBe("2026-12-18");
    expect(toEur(107.04, "USD", ecb.rates)).toBeCloseTo(100, 6);
    expect(toEur(8364.8, "GBp", ecb.rates)).toBeCloseTo(100, 6);
    expect(toEur(10, "EUR", ecb.rates)).toBe(10);
    expect(toEur(10, "XYZ", ecb.rates)).toBeNull();
  });
});
