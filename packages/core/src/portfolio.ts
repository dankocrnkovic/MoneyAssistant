import type { Cents } from "./money.ts";

export type HoldingKind = "stock" | "savings";
/**
 * stock: buy / sell (quantity × price), dividend (paid out to an account).
 * savings: deposit / withdraw (to or from an account), interest (credited to the balance;
 * negative for a loss, e.g. a fund's value going down).
 */
export type HoldingAction = "buy" | "sell" | "dividend" | "deposit" | "withdraw" | "interest";

export interface HoldingEntry {
  date: string;
  action: HoldingAction;
  /** Units bought or sold (stocks). */
  quantity: number | null;
  /** Price per unit in EUR (stocks). */
  price: number | null;
  /** Gross amount in cents: quantity × price for trades; signed only for interest. */
  amount: Cents;
  /** Broker fee in cents (trades). */
  fee: Cents;
}

export interface Position {
  /** Units held (stocks). */
  quantity: number;
  /** What the units still held cost, fees included (average cost method); savings: deposits − withdrawals. */
  costBasis: Cents;
  /** Average cost per unit held, EUR (stocks). */
  avgPrice: number | null;
  /** Gain or loss on units sold. */
  realized: Cents;
  dividends: Cents;
  interest: Cents;
  /** Savings: current balance (principal + interest). */
  balance: Cents;
}

const EPS = 1e-9;

/**
 * Position from the entries, oldest first. Selling uses the average cost of the units held,
 * which is how brokers such as Revolut report it.
 */
export function position(kind: HoldingKind, entries: readonly HoldingEntry[]): Position {
  let quantity = 0;
  let cost = 0;
  let realized = 0;
  let dividends = 0;
  let interest = 0;
  let principal = 0;
  const sorted = [...entries].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const e of sorted) {
    switch (e.action) {
      case "buy":
        quantity += e.quantity ?? 0;
        cost += e.amount + e.fee;
        break;
      case "sell": {
        const q = e.quantity ?? 0;
        const costSold = quantity > EPS ? Math.round((cost * Math.min(q, quantity)) / quantity) : 0;
        realized += e.amount - e.fee - costSold;
        cost -= costSold;
        quantity -= q;
        if (Math.abs(quantity) < 1e-7) {
          quantity = 0;
          cost = 0;
        }
        break;
      }
      case "dividend":
        dividends += e.amount;
        break;
      case "deposit":
        principal += e.amount;
        break;
      case "withdraw":
        principal -= e.amount;
        break;
      case "interest":
        interest += e.amount;
        break;
    }
  }
  if (kind === "savings") {
    return { quantity: 0, costBasis: principal, avgPrice: null, realized: 0, dividends: 0, interest, balance: principal + interest };
  }
  return {
    quantity, costBasis: cost, avgPrice: quantity > EPS ? cost / 100 / quantity : null,
    realized, dividends, interest: 0, balance: 0,
  };
}

/** Market value in cents of `quantity` units at `price` EUR. */
export function marketValue(quantity: number, price: number): Cents {
  return Math.round(quantity * price * 100);
}

// ---------- price services ----------

export interface Quote {
  symbol: string;
  price: number;
  currency: string;
  /** ISO date of the quote (exchange time). */
  date: string;
  name?: string;
}

/** Yahoo Finance chart API (`/v8/finance/chart/<symbol>`) response → last price. */
export function parseYahooChart(json: unknown): Quote | null {
  const meta = (json as { chart?: { result?: { meta?: Record<string, unknown> }[] } })?.chart?.result?.[0]?.meta;
  if (!meta || typeof meta.regularMarketPrice !== "number" || typeof meta.currency !== "string") return null;
  const t = typeof meta.regularMarketTime === "number" ? new Date(meta.regularMarketTime * 1000) : new Date();
  return {
    symbol: String(meta.symbol ?? ""),
    price: meta.regularMarketPrice,
    currency: meta.currency,
    date: t.toISOString().slice(0, 10),
    name: typeof meta.longName === "string" ? meta.longName : typeof meta.shortName === "string" ? meta.shortName : undefined,
  };
}

export interface SymbolMatch {
  symbol: string;
  name: string;
  exchange: string;
  type: string;
}

/** Yahoo Finance search (`/v1/finance/search`) response → equities, funds and ETFs. */
export function parseYahooSearch(json: unknown): SymbolMatch[] {
  const quotes = (json as { quotes?: Record<string, unknown>[] })?.quotes ?? [];
  return quotes
    .filter((q) => typeof q.symbol === "string" && ["EQUITY", "ETF", "MUTUALFUND", "INDEX", "CRYPTOCURRENCY"].includes(String(q.quoteType)))
    .map((q) => ({
      symbol: String(q.symbol),
      name: String(q.longname ?? q.shortname ?? q.symbol),
      exchange: String(q.exchDisp ?? q.exchange ?? ""),
      type: String(q.typeDisp ?? q.quoteType ?? ""),
    }));
}

/** ECB daily reference rates XML → { date, rates: units of currency per 1 EUR }. */
export function parseEcbDaily(xml: string): { date: string; rates: Record<string, number> } | null {
  const date = /time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
  if (!date) return null;
  const rates: Record<string, number> = { EUR: 1 };
  for (const m of xml.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)) rates[m[1]] = Number(m[2]);
  return { date, rates };
}

/**
 * Converts a quote to EUR with ECB rates (units per EUR). Quotes in pence (GBp, GBX) and
 * other minor units are scaled first. Null when the currency has no rate.
 */
export function toEur(price: number, currency: string, rates: Record<string, number>): number | null {
  let p = price;
  let cur = currency;
  if (cur === "GBp" || cur === "GBX") {
    p /= 100;
    cur = "GBP";
  } else if (cur === "ZAc" || cur === "ILA") {
    p /= 100;
    cur = cur === "ZAc" ? "ZAR" : "ILS";
  }
  const rate = rates[cur.toUpperCase()];
  return rate ? p / rate : null;
}
