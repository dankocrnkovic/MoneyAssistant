import {
  addDays,
  isValidDate,
  marketValue,
  position,
  todayIso,
  type Cents,
  type HoldingAction,
  type HoldingEntry,
  type HoldingKind,
  type IsoDate,
  type Position,
} from "@money/core";
import type { Db, Statement } from "./driver.ts";
import { newId, resolvePayee } from "./write.ts";

/**
 * Portfolio: holdings (stocks and funds with a quote symbol, or savings) and their entries.
 * Buying, selling, depositing and withdrawing move money to or from a normal account through
 * an ordinary transaction (cash_txn_id) that has no category, so it is not income or spending.
 */
export const PORTFOLIO_SCHEMA: readonly string[] = [
  `CREATE TABLE holding (
     id            TEXT PRIMARY KEY,
     kind          TEXT NOT NULL CHECK (kind IN ('stock','savings')),
     name          TEXT NOT NULL,
     symbol        TEXT,
     institution   TEXT,
     interest_rate REAL,
     closed        INTEGER NOT NULL DEFAULT 0,
     notes         TEXT,
     legacy_id     INTEGER
   )`,
  `CREATE TABLE holding_txn (
     id          TEXT PRIMARY KEY,
     holding_id  TEXT NOT NULL REFERENCES holding(id),
     date        TEXT NOT NULL,
     action      TEXT NOT NULL CHECK (action IN ('buy','sell','dividend','deposit','withdraw','interest')),
     quantity    REAL,
     price       REAL,
     amount      INTEGER NOT NULL,
     fee         INTEGER NOT NULL DEFAULT 0,
     cash_txn_id TEXT REFERENCES txn(id),
     memo        TEXT
   )`,
  "CREATE INDEX holding_txn_holding ON holding_txn(holding_id, date)",
  "CREATE INDEX holding_txn_cash ON holding_txn(cash_txn_id)",
  `CREATE TABLE holding_price (
     holding_id TEXT NOT NULL REFERENCES holding(id),
     date       TEXT NOT NULL,
     price      REAL NOT NULL,
     quote      REAL,
     currency   TEXT,
     source     TEXT,
     PRIMARY KEY (holding_id, date)
   )`,
];

/** SQL label for a cash transaction that belongs to the portfolio (needs `ht`, `h` joins). */
export const PORTFOLIO_LABEL = `
  CASE ht.action WHEN 'buy' THEN 'Kupnja' WHEN 'sell' THEN 'Prodaja' WHEN 'dividend' THEN 'Dividenda'
                 WHEN 'deposit' THEN 'Uplata' WHEN 'withdraw' THEN 'Isplata' ELSE 'Portfelj' END || ' · ' || h.name`;
export const PORTFOLIO_JOIN = `
  LEFT JOIN holding_txn ht ON ht.cash_txn_id = t.id
  LEFT JOIN holding h ON h.id = ht.holding_id`;

const SAVINGS_NAME = /fund|fond|štednj|stedn|savings|depozit|deposit/i;

/**
 * Statements that turn investment accounts (Money's model) into holdings: each traded security
 * becomes a holding (named funds without a symbol become savings), each trade an entry linked
 * to the transfer's other side in the cash account, which stays as an uncategorized
 * transaction. Other money kept in the account becomes a savings holding. The account is
 * removed (or only closed when recurring items still use it). Balances of the cash accounts
 * do not change.
 */
export async function convertInvestmentAccounts(db: Db): Promise<Statement[]> {
  const accounts = await db.select<{ id: string; name: string; opening_balance: number }>(
    "SELECT id, name, opening_balance FROM account WHERE type = 'investment'");
  const stmts: Statement[] = [];
  if (!accounts.length) return stmts;

  const holdings = new Map<string, { id: string; kind: HoldingKind }>();
  const holdingFor = (key: string, kind: HoldingKind, name: string, symbol: string | null, legacy: number | null) => {
    let h = holdings.get(key);
    if (!h) {
      h = { id: newId(), kind };
      holdings.set(key, h);
      stmts.push({
        sql: "INSERT INTO holding (id, kind, name, symbol, legacy_id) VALUES (?, ?, ?, ?, ?)",
        params: [h.id, kind, name, symbol, legacy],
      });
    }
    return h;
  };

  for (const acct of accounts) {
    const txns = await db.select<{
      id: string; date: string; amount: number; memo: string | null; transfer_peer_id: string | null;
      category_kind: string | null; security_id: string | null; sec_name: string | null; symbol: string | null;
      sec_legacy: number | null; action: "buy" | "sell" | null; quantity: number | null; price: number | null;
    }>(
      `SELECT t.id, t.date, t.amount, t.memo, t.transfer_peer_id, c.kind AS category_kind,
              st.security_id, s.name AS sec_name, s.symbol, s.legacy_id AS sec_legacy, st.action, st.quantity, st.price
         FROM txn t
         LEFT JOIN security_trade st ON st.transaction_id = t.id
         LEFT JOIN security s ON s.id = st.security_id
         LEFT JOIN category c ON c.id = t.category_id
        WHERE t.account_id = ?
        ORDER BY t.date, t.seq`, [acct.id]);

    // Which securities are savings: named like a fund/savings product and without a symbol.
    for (const t of txns) {
      let holding: { id: string; kind: HoldingKind };
      let action: HoldingAction;
      let quantity: number | null = null;
      let price: number | null = null;
      let amount = Math.abs(t.amount);
      if (t.security_id) {
        // Money symbols look like "US:LEU"; the quote service wants "LEU".
        const symbol = t.symbol && !t.symbol.startsWith("$") ? t.symbol.replace(/^[A-Z]{2}:/, "") : null;
        const kind: HoldingKind = !symbol && SAVINGS_NAME.test(t.sec_name ?? "") ? "savings" : "stock";
        holding = holdingFor(`s:${t.security_id}`, kind, t.sec_name ?? "?", symbol, t.sec_legacy);
        if (holding.kind === "savings") {
          action = t.action === "sell" ? "withdraw" : "deposit";
        } else {
          action = t.action ?? (t.amount >= 0 ? "buy" : "sell");
          quantity = t.quantity;
          price = t.price;
        }
      } else {
        // Cash in the investment account itself.
        holding = holdingFor(`c:${acct.id}`, "savings", `${acct.name} (gotovina)`, null, null);
        action = t.transfer_peer_id ? (t.amount >= 0 ? "deposit" : "withdraw") : "interest";
        amount = action === "interest" ? t.amount : Math.abs(t.amount);
      }
      stmts.push({
        sql: `INSERT INTO holding_txn (id, holding_id, date, action, quantity, price, amount, fee, cash_txn_id, memo)
              VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
        params: [newId(), holding.id, t.date, action, quantity, price, amount, t.transfer_peer_id, t.memo],
      });
      if (t.transfer_peer_id) {
        stmts.push({
          sql: "UPDATE txn SET transfer_account_id = NULL, transfer_peer_id = NULL, category_id = NULL WHERE id = ?",
          params: [t.transfer_peer_id],
        });
      }
      stmts.push({ sql: "DELETE FROM security_trade WHERE transaction_id = ?", params: [t.id] });
      stmts.push({ sql: "DELETE FROM txn_split WHERE transaction_id = ?", params: [t.id] });
      stmts.push({ sql: "DELETE FROM txn WHERE id = ?", params: [t.id] });
    }

    if (acct.opening_balance) {
      const h = holdingFor(`c:${acct.id}`, "savings", `${acct.name} (gotovina)`, null, null);
      stmts.push({
        sql: "INSERT INTO holding_txn (id, holding_id, date, action, amount, fee) VALUES (?, ?, ?, 'interest', ?, 0)",
        params: [newId(), h.id, txns[0]?.date ?? "2000-01-01", acct.opening_balance],
      });
    }

    const [{ used }] = await db.select<{ used: number }>(
      "SELECT count(*) AS used FROM recurring WHERE account_id = ? OR transfer_account_id = ?", [acct.id, acct.id]);
    stmts.push(used
      ? { sql: "UPDATE account SET closed = 1, opening_balance = 0 WHERE id = ?", params: [acct.id] }
      : { sql: "DELETE FROM account WHERE id = ?", params: [acct.id] });
  }

  // Price history of the converted securities.
  for (const [key, h] of holdings) {
    if (!key.startsWith("s:") || h.kind !== "stock") continue;
    stmts.push({
      sql: `INSERT OR IGNORE INTO holding_price (holding_id, date, price, currency, source)
            SELECT ?, date, price, 'EUR', 'Money' FROM security_price WHERE security_id = ?`,
      params: [h.id, key.slice(2)],
    });
  }
  return stmts;
}

// ---------- reading ----------

export interface HoldingSummary extends Position {
  id: string;
  kind: HoldingKind;
  name: string;
  symbol: string | null;
  institution: string | null;
  interestRate: number | null;
  closed: boolean;
  notes: string | null;
  /** Latest known price per unit in EUR (stocks). */
  price: number | null;
  priceDate: IsoDate | null;
  /** The quote behind the price, in its own currency. */
  quote: number | null;
  quoteCurrency: string | null;
  priceSource: string | null;
  /** Price before the latest one (for the change since then). */
  prevPrice: number | null;
  prevPriceDate: IsoDate | null;
  /** Current value in cents: units × latest price, or the savings balance; null without a price. */
  value: Cents | null;
  /** Unrealized gain (stocks: value − cost) or interest earned (savings). */
  gain: Cents | null;
  entries: number;
  firstDate: IsoDate | null;
}

interface EntryRow {
  id: string; holding_id: string; date: string; action: HoldingAction; quantity: number | null; price: number | null;
  amount: number; fee: number; cash_txn_id: string | null; memo: string | null; account_id: string | null; account: string | null;
}

const toEntry = (r: EntryRow): HoldingEntry => ({
  date: r.date, action: r.action, quantity: r.quantity, price: r.price, amount: r.amount, fee: r.fee,
});

/** All holdings; with `until`, as they were on that day (at the latest prices). */
export async function listHoldings(db: Db, until?: IsoDate): Promise<HoldingSummary[]> {
  const rows = await db.select<{
    id: string; kind: HoldingKind; name: string; symbol: string | null; institution: string | null;
    interest_rate: number | null; closed: number; notes: string | null;
  }>("SELECT id, kind, name, symbol, institution, interest_rate, closed, notes FROM holding ORDER BY closed, kind = 'savings', name COLLATE NOCASE");
  const entries = await db.select<EntryRow>(
    "SELECT ht.*, NULL AS account_id, NULL AS account FROM holding_txn ht ORDER BY date, rowid");
  const prices = await db.select<{
    holding_id: string; date: string; price: number; quote: number | null; currency: string | null; source: string | null; rn: number;
  }>(
    `SELECT * FROM (
       SELECT holding_id, date, price, quote, currency, source,
              row_number() OVER (PARTITION BY holding_id ORDER BY date DESC) AS rn
         FROM holding_price) WHERE rn <= 2`);
  const byHolding = new Map<string, EntryRow[]>();
  for (const e of entries) {
    if (!until || e.date <= until) byHolding.set(e.holding_id, [...(byHolding.get(e.holding_id) ?? []), e]);
  }

  return rows.map((h) => {
    const list = byHolding.get(h.id) ?? [];
    const pos = position(h.kind, list.map(toEntry));
    const last = prices.find((p) => p.holding_id === h.id && p.rn === 1);
    const prev = prices.find((p) => p.holding_id === h.id && p.rn === 2);
    const value = h.kind === "savings" ? pos.balance : pos.quantity > 0 ? (last ? marketValue(pos.quantity, last.price) : null) : 0;
    const gain = h.kind === "savings" ? pos.interest : value === null ? null : value - pos.costBasis;
    return {
      ...pos,
      id: h.id, kind: h.kind, name: h.name, symbol: h.symbol, institution: h.institution, interestRate: h.interest_rate,
      closed: !!h.closed, notes: h.notes,
      price: last?.price ?? null, priceDate: last?.date ?? null, quote: last?.quote ?? null,
      quoteCurrency: last?.currency ?? null, priceSource: last?.source ?? null,
      prevPrice: prev?.price ?? null, prevPriceDate: prev?.date ?? null,
      value, gain, entries: list.length, firstDate: list[0]?.date ?? null,
    };
  });
}

export interface HoldingTxnRow {
  id: string;
  holdingId: string;
  date: IsoDate;
  action: HoldingAction;
  quantity: number | null;
  price: number | null;
  amount: Cents;
  fee: Cents;
  cashTxnId: string | null;
  accountId: string | null;
  account: string | null;
  memo: string | null;
}

export async function getHoldingEntries(db: Db, holdingId: string): Promise<HoldingTxnRow[]> {
  const rows = await db.select<EntryRow>(
    `SELECT ht.*, t.account_id, a.name AS account
       FROM holding_txn ht
       LEFT JOIN txn t ON t.id = ht.cash_txn_id
       LEFT JOIN account a ON a.id = t.account_id
      WHERE ht.holding_id = ?
      ORDER BY ht.date DESC, ht.rowid DESC`, [holdingId]);
  return rows.map((r) => ({
    id: r.id, holdingId: r.holding_id, date: r.date, action: r.action, quantity: r.quantity, price: r.price,
    amount: r.amount, fee: r.fee, cashTxnId: r.cash_txn_id, accountId: r.account_id, account: r.account, memo: r.memo,
  }));
}

// ---------- holdings ----------

export interface HoldingInput {
  id?: string;
  kind: HoldingKind;
  name: string;
  symbol: string | null;
  institution: string | null;
  interestRate: number | null;
  notes: string | null;
  closed?: boolean;
}

export async function saveHolding(db: Db, h: HoldingInput): Promise<string> {
  const name = h.name.trim();
  if (!name) throw new Error("Upiši naziv.");
  if (h.kind !== "stock" && h.kind !== "savings") throw new Error("Neispravna vrsta.");
  if (h.interestRate !== null && !(h.interestRate >= -100 && h.interestRate <= 100)) throw new Error("Neispravna kamatna stopa.");
  const symbol = h.kind === "stock" ? h.symbol?.trim().toUpperCase() || null : null;
  const id = h.id ?? newId();
  if (h.id) {
    const [cur] = await db.select<{ kind: string; n: number }>(
      "SELECT kind, (SELECT count(*) FROM holding_txn WHERE holding_id = h.id) AS n FROM holding h WHERE id = ?", [h.id]);
    if (!cur) throw new Error("Stavka portfelja više ne postoji.");
    if (cur.kind !== h.kind && cur.n > 0) throw new Error("Vrsta se ne može mijenjati kad stavka ima transakcije.");
    await db.execute(
      `UPDATE holding SET kind = ?, name = ?, symbol = ?, institution = ?, interest_rate = ?, notes = ?, closed = ? WHERE id = ?`,
      [h.kind, name, symbol, h.institution?.trim() || null, h.interestRate, h.notes?.trim() || null, h.closed ? 1 : 0, id]);
  } else {
    await db.execute(
      `INSERT INTO holding (id, kind, name, symbol, institution, interest_rate, notes, closed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, h.kind, name, symbol, h.institution?.trim() || null, h.interestRate, h.notes?.trim() || null, h.closed ? 1 : 0]);
  }
  return id;
}

/** Deletes a holding that has no entries (otherwise close it instead). */
export async function deleteHolding(db: Db, id: string): Promise<void> {
  const [{ n }] = await db.select<{ n: number }>("SELECT count(*) AS n FROM holding_txn WHERE holding_id = ?", [id]);
  if (n) throw new Error("Stavka ima transakcije: obriši ih ili je zatvori.");
  await db.batch([
    { sql: "DELETE FROM holding_price WHERE holding_id = ?", params: [id] },
    { sql: "DELETE FROM holding WHERE id = ?", params: [id] },
  ]);
}

// ---------- entries ----------

export interface HoldingTxnInput {
  /** Set when editing an entry. */
  id?: string;
  holdingId: string;
  date: IsoDate;
  action: HoldingAction;
  /** Stocks: units and price per unit in EUR; the amount follows from them. */
  quantity?: number | null;
  price?: number | null;
  /** Savings and dividends: amount in cents (interest may be negative). */
  amount?: Cents;
  fee?: Cents;
  /** Account the money comes from or goes to; null = outside the tracked accounts. */
  accountId: string | null;
  memo?: string | null;
}

const STOCK_ACTIONS: HoldingAction[] = ["buy", "sell", "dividend"];
const SAVINGS_ACTIONS: HoldingAction[] = ["deposit", "withdraw", "interest"];
const ACTION_WORD: Record<HoldingAction, string> = {
  buy: "kupnja", sell: "prodaja", dividend: "dividenda", deposit: "uplata", withdraw: "isplata", interest: "kamate",
};

/** Cash effect on the account (cents) of an entry. */
function cashAmount(action: HoldingAction, amount: number, fee: number): number {
  switch (action) {
    case "buy": return -(amount + fee);
    case "sell": return amount - fee;
    case "dividend": return amount;
    case "deposit": return -amount;
    case "withdraw": return amount;
    case "interest": return 0;
  }
}

const fmtQty = (q: number) => q.toLocaleString("hr-HR", { maximumFractionDigits: 6 });
const fmtPrice = (p: number) => p.toLocaleString("hr-HR", { minimumFractionDigits: 2, maximumFractionDigits: 4 });

/**
 * Records (or replaces) a portfolio entry and its transaction in the chosen account, atomically.
 * Selling more units than held or withdrawing more than the balance is refused.
 */
export async function saveHoldingTxn(db: Db, t: HoldingTxnInput): Promise<string> {
  const [h] = await db.select<{ kind: HoldingKind; name: string; institution: string | null }>(
    "SELECT kind, name, institution FROM holding WHERE id = ?", [t.holdingId]);
  if (!h) throw new Error("Stavka portfelja ne postoji.");
  const errors: string[] = [];
  if (!isValidDate(t.date)) errors.push("Neispravan datum.");
  if (!(h.kind === "stock" ? STOCK_ACTIONS : SAVINGS_ACTIONS).includes(t.action)) errors.push("Radnja ne odgovara vrsti stavke.");
  const fee = Math.round(t.fee ?? 0);
  if (!Number.isSafeInteger(fee) || fee < 0) errors.push("Neispravna naknada.");
  let quantity: number | null = null;
  let price: number | null = null;
  let amount = Math.round(t.amount ?? 0);
  if (t.action === "buy" || t.action === "sell") {
    quantity = t.quantity ?? 0;
    price = t.price ?? 0;
    if (!(quantity > 0)) errors.push("Upiši količinu.");
    if (!(price > 0)) errors.push("Upiši cijenu.");
    amount = marketValue(quantity, price);
  } else if (t.action === "interest") {
    if (!Number.isSafeInteger(amount) || amount === 0) errors.push("Upiši iznos.");
  } else if (!Number.isSafeInteger(amount) || amount <= 0) {
    errors.push("Upiši iznos.");
  }
  if (t.action !== "interest" && t.action !== "dividend" && !t.accountId) errors.push("Odaberi račun.");
  if (errors.length) throw new Error(errors.join(" "));

  // Holdings after this entry must not go negative.
  if (t.action === "sell" || t.action === "withdraw") {
    const others = await db.select<EntryRow>(
      "SELECT *, NULL AS account_id, NULL AS account FROM holding_txn WHERE holding_id = ? AND id <> ?", [t.holdingId, t.id ?? ""]);
    const pos = position(h.kind, [...others.map(toEntry), { date: t.date, action: t.action, quantity, price, amount, fee }]);
    if (h.kind === "stock" && pos.quantity < -1e-7) errors.push("Ne možeš prodati više nego što imaš.");
    if (h.kind === "savings" && pos.balance < 0) errors.push("Isplata je veća od stanja.");
    if (errors.length) throw new Error(errors.join(" "));
  }

  const stmts: Statement[] = [];
  if (t.id) {
    const [old] = await db.select<{ cash_txn_id: string | null }>("SELECT cash_txn_id FROM holding_txn WHERE id = ?", [t.id]);
    if (!old) throw new Error("Transakcija portfelja više ne postoji.");
    stmts.push({ sql: "DELETE FROM holding_txn WHERE id = ?", params: [t.id] });
    if (old.cash_txn_id) stmts.push({ sql: "DELETE FROM txn WHERE id = ?", params: [old.cash_txn_id] });
  }
  const id = t.id ?? newId();
  const cash = cashAmount(t.action, amount, fee);
  let cashId: string | null = null;
  if (t.accountId && cash !== 0) {
    cashId = newId();
    const payeeId = h.institution ? await resolvePayee(db, { payeeId: null, payeeName: h.institution }, stmts) : null;
    const detail = quantity !== null && price !== null ? ` ${fmtQty(quantity)} × ${fmtPrice(price)} €` : "";
    stmts.push({
      sql: `INSERT INTO txn (id, account_id, date, amount, payee_id, category_id, memo, cleared_state, seq)
            VALUES (?, ?, ?, ?, ?, NULL, ?, 0, (SELECT coalesce(max(seq), 0) + 1 FROM txn))`,
      params: [cashId, t.accountId, t.date, cash, payeeId, t.memo?.trim() || `${h.name}: ${ACTION_WORD[t.action]}${detail}`],
    });
  }
  stmts.push({
    sql: `INSERT INTO holding_txn (id, holding_id, date, action, quantity, price, amount, fee, cash_txn_id, memo)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [id, t.holdingId, t.date, t.action, quantity, price, amount, fee, cashId, t.memo?.trim() || null],
  });
  await db.batch(stmts);
  return id;
}

/** Deletes a portfolio entry together with its transaction in the account. */
export async function deleteHoldingTxn(db: Db, id: string): Promise<void> {
  const [row] = await db.select<{ cash_txn_id: string | null }>("SELECT cash_txn_id FROM holding_txn WHERE id = ?", [id]);
  if (!row) return;
  const stmts: Statement[] = [{ sql: "DELETE FROM holding_txn WHERE id = ?", params: [id] }];
  if (row.cash_txn_id) stmts.push({ sql: "DELETE FROM txn WHERE id = ?", params: [row.cash_txn_id] });
  await db.batch(stmts);
}

/** Savings: records the difference to the stated balance as interest (or a loss). */
export async function setSavingsBalance(db: Db, holdingId: string, date: IsoDate, balance: Cents): Promise<void> {
  const [h] = await db.select<{ kind: HoldingKind }>("SELECT kind FROM holding WHERE id = ?", [holdingId]);
  if (!h || h.kind !== "savings") throw new Error("Stanje se upisuje samo za štednju.");
  const entries = await db.select<EntryRow>(
    "SELECT *, NULL AS account_id, NULL AS account FROM holding_txn WHERE holding_id = ?", [holdingId]);
  const diff = balance - position("savings", entries.map(toEntry)).balance;
  if (diff === 0) return;
  await saveHoldingTxn(db, { holdingId, date, action: "interest", amount: diff, accountId: null, memo: "Usklađenje stanja" });
}

// ---------- prices ----------

export interface PriceInput {
  holdingId: string;
  date: IsoDate;
  /** EUR per unit. */
  price: number;
  quote?: number | null;
  currency?: string | null;
  source?: string | null;
}

/** Stores prices, replacing any price already stored for the same holding and day. */
export async function savePrices(db: Db, prices: PriceInput[]): Promise<void> {
  if (!prices.length) return;
  await db.batch(prices.map((p) => ({
    sql: `INSERT INTO holding_price (holding_id, date, price, quote, currency, source) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT (holding_id, date) DO UPDATE SET price = excluded.price, quote = excluded.quote,
            currency = excluded.currency, source = excluded.source`,
    params: [p.holdingId, p.date, p.price, p.quote ?? null, p.currency ?? null, p.source ?? null],
  })));
}

/** Price history of a holding, oldest first. */
export async function getPriceHistory(db: Db, holdingId: string): Promise<{ date: IsoDate; price: number }[]> {
  return db.select("SELECT date, price FROM holding_price WHERE holding_id = ? ORDER BY date", [holdingId]);
}

export async function getSetting(db: Db, key: string): Promise<string | null> {
  const [r] = await db.select<{ value: string | null }>("SELECT value FROM setting WHERE key = ?", [key]);
  return r?.value ?? null;
}

export async function setSetting(db: Db, key: string, value: string | null): Promise<void> {
  await db.execute(
    "INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [key, value]);
}

/**
 * Total value of the open holdings today (cents); holdings without a price are left out. Entries
 * with a later date do not count yet, like in the balances of the accounts they are paid from.
 */
export async function portfolioValue(db: Db, today: IsoDate = todayIso()): Promise<{ value: Cents; cost: Cents; missingPrices: number }> {
  const list = (await listHoldings(db, today)).filter((h) => !h.closed);
  return {
    value: list.reduce((s, h) => s + (h.value ?? 0), 0),
    cost: list.reduce((s, h) => s + h.costBasis, 0),
    missingPrices: list.filter((h) => h.value === null).length,
  };
}

export interface PortfolioHistory {
  from: IsoDate;
  /** Value at the end of every day from `from` to `to` (cents). */
  values: Cents[];
  /** What the holdings held that day cost (cents): purchases at average cost and savings deposits. */
  invested: Cents[];
}

/**
 * Daily value of the portfolio. A stock is valued at its latest stored price on or before the
 * day, before the first stored price at its latest trade price; savings at their balance.
 * Between stored prices the value stays flat, so older history is coarse.
 */
export async function portfolioHistory(db: Db, from: IsoDate, to: IsoDate): Promise<PortfolioHistory> {
  const holdings = await db.select<{ id: string; kind: HoldingKind }>("SELECT id, kind FROM holding");
  const entries = await db.select<EntryRow>(
    "SELECT *, NULL AS account_id, NULL AS account FROM holding_txn ORDER BY date, rowid");
  const prices = await db.select<{ holding_id: string; date: string; price: number }>(
    "SELECT holding_id, date, price FROM holding_price ORDER BY date");
  const per = holdings.map((h) => ({
    ...h,
    entries: entries.filter((e) => e.holding_id === h.id),
    prices: prices.filter((p) => p.holding_id === h.id),
  }));
  const values: Cents[] = [];
  const invested: Cents[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    let value = 0;
    let cost = 0;
    for (const h of per) {
      const upto = h.entries.filter((e) => e.date <= d);
      if (!upto.length) continue;
      const pos = position(h.kind, upto.map(toEntry));
      if (h.kind === "savings") {
        value += pos.balance;
        cost += pos.costBasis;
        continue;
      }
      if (pos.quantity <= 0) continue;
      let price: number | null = null;
      for (const p of h.prices) {
        if (p.date > d) break;
        price = p.price;
      }
      if (price === null) price = [...upto].reverse().find((e) => e.price)?.price ?? null;
      value += price === null ? pos.costBasis : marketValue(pos.quantity, price);
      cost += pos.costBasis;
    }
    values.push(value);
    invested.push(cost);
  }
  return { from, values, invested };
}

/** Date of the first portfolio entry, or null when the portfolio is empty. */
export async function portfolioStart(db: Db): Promise<IsoDate | null> {
  const [r] = await db.select<{ d: string | null }>("SELECT min(date) AS d FROM holding_txn");
  return r?.d ?? null;
}
