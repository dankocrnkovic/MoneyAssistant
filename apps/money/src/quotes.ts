import { invoke } from "@tauri-apps/api/core";
import {
  parseEcbDaily,
  parseYahooChart,
  parseYahooSearch,
  toEur,
  type Quote,
  type SymbolMatch,
} from "@money/core";
import { AUTO_SETTINGS, getSetting, listHoldings, QUOTE_SOURCE, savePrices, setSetting, type Db } from "@money/db";
import { inTauri } from "./db.ts";

/**
 * Price quotes from Yahoo Finance (free, no key; US and European exchanges, funds, ETFs) and
 * the ECB's daily reference rates for converting them to EUR. Only the ticker symbols are sent.
 * Error messages and names are written in Croatian (the last result is stored) and translated on
 * display with tx() / tError(); their English is in i18n/en/portfolio.ts.
 */
async function getText(url: string): Promise<string> {
  if (inTauri) return invoke<string>("http_get", { url });
  const r = await fetch(`/__dev_fetch?url=${encodeURIComponent(url)}`, { headers: { "X-Money-Dev": "1" } });
  const text = await r.text();
  if (!r.ok) throw new Error(r.status === 404 ? "Simbol nije pronađen." : `HTTP ${r.status}: ${text.slice(0, 120)}`);
  return text;
}

export async function searchSymbols(query: string): Promise<SymbolMatch[]> {
  const q = query.trim();
  if (!q) return [];
  const json = JSON.parse(await getText(
    `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0`));
  return parseYahooSearch(json);
}

export async function fetchQuote(symbol: string): Promise<Quote> {
  let text: string;
  try {
    text = await getText(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`);
  } catch (e) {
    throw new Error(String(e).includes("404") ? "Simbol nije pronađen." : e instanceof Error ? e.message : String(e));
  }
  const q = parseYahooChart(JSON.parse(text));
  if (!q) throw new Error("Simbol nije pronađen.");
  return q;
}

export async function fetchEcbRates(): Promise<{ date: string; rates: Record<string, number> }> {
  const r = parseEcbDaily(await getText("https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"));
  if (!r) throw new Error("Tečajna lista ECB-a nije dostupna.");
  return r;
}

export interface RefreshResult {
  updated: number;
  errors: { name: string; message: string }[];
  at: string;
  ratesDate: string | null;
}

const KEY_AT = AUTO_SETTINGS.pricesRefreshedAt;
const KEY_RESULT = AUTO_SETTINGS.pricesLastResult;

/** Fetches today's price for every open stock holding with a symbol and stores it in EUR. */
export async function refreshPrices(db: Db): Promise<RefreshResult> {
  const holdings = (await listHoldings(db)).filter((h) => h.kind === "stock" && !h.closed && h.symbol && h.quantity > 0);
  const result: RefreshResult = { updated: 0, errors: [], at: new Date().toISOString(), ratesDate: null };
  if (holdings.length) {
    let rates: Record<string, number> = { EUR: 1 };
    try {
      const ecb = await fetchEcbRates();
      rates = ecb.rates;
      result.ratesDate = ecb.date;
    } catch (e) {
      result.errors.push({ name: "Tečaj ECB", message: e instanceof Error ? e.message : String(e) });
    }
    const prices = [];
    for (const h of holdings) {
      try {
        const q = await fetchQuote(h.symbol!);
        const eur = toEur(q.price, q.currency, rates);
        if (eur === null) throw new Error(`Nema tečaja za ${q.currency}.`);
        prices.push({ holdingId: h.id, date: q.date, price: eur, quote: q.price, currency: q.currency, source: QUOTE_SOURCE });
      } catch (e) {
        result.errors.push({ name: `${h.name} (${h.symbol})`, message: e instanceof Error ? e.message : String(e) });
      }
    }
    await savePrices(db, prices);
    result.updated = prices.length;
  }
  await setSetting(db, KEY_AT, result.at);
  await setSetting(db, KEY_RESULT, JSON.stringify(result));
  return result;
}

export async function lastRefresh(db: Db): Promise<RefreshResult | null> {
  const s = await getSetting(db, KEY_RESULT);
  try {
    return s ? (JSON.parse(s) as RefreshResult) : null;
  } catch {
    return null;
  }
}

/** Refreshes when the last refresh is older than `maxAgeMinutes` (used when the app opens). */
export async function refreshPricesIfStale(db: Db, maxAgeMinutes = 60): Promise<RefreshResult | null> {
  const at = await getSetting(db, KEY_AT);
  if (at && Date.now() - Date.parse(at) < maxAgeMinutes * 60000) return null;
  return refreshPrices(db);
}
