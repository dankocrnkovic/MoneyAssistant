import { isValidDate, type IsoDate } from "./dates.ts";
import { parseMoney, type Cents } from "./money.ts";
import { fixOcrName, payeeNameFromMerchant } from "./receipt.ts";
import { isPbzReservation, readPbzText } from "./statementPbz.ts";
import { readZabaTexts } from "./statementZaba.ts";
import { isXls, readXls, XlsError } from "./xls.ts";

/**
 * Reading a bank statement: the cells of the file (CSV or .xls), the bank it comes from, told by
 * the names of its columns, its rows with a fingerprint each, and what a row's description says
 * about the shop. No database here; matching with what is entered already is in statementMatch.ts.
 */

// ---------- the file ----------

/** Largest statement taken: years of an account; anything bigger is some other file. */
export const MAX_STATEMENT_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 20_000;

// TextDecoder exists in browsers and Node, but core is typed against plain ES2022 (no DOM, no Node).
type TextDecoderLike = new (label: string, options?: { fatal?: boolean }) => { decode(input: Uint8Array): string };
const Decoder = (globalThis as unknown as { TextDecoder: TextDecoderLike }).TextDecoder;

/** The text of a file: by its byte order mark, else UTF-8 when it is valid, else Windows-1250. */
export function decodeStatement(bytes: Uint8Array): string {
  const starts = (...mark: number[]) => mark.every((b, i) => bytes[i] === b);
  const decode = (encoding: string, fatal = false) => new Decoder(encoding, { fatal }).decode(bytes);
  if (starts(0xff, 0xfe)) return decode("utf-16le");
  if (starts(0xfe, 0xff)) return decode("utf-16be");
  try {
    return decode("utf-8", true);
  } catch {
    return decode("windows-1250");
  }
}

/** A record of a CSV text, or a row of a sheet. */
interface CsvRecord {
  fields: string[];
  /** Line of the file (row of the sheet) it starts on, from 1. */
  line: number;
}

/** Records of a CSV text (RFC 4180: quoted fields may hold separators, quotes and line breaks). */
export function parseCsv(text: string, separator: string): CsvRecord[] {
  const out: CsvRecord[] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  const end = () => {
    fields.push(field);
    if (fields.some((f) => f.trim())) out.push({ fields, line: start });
    fields = [];
    field = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else {
        if (c === "\n") line++;
        field += c;
      }
    } else if (c === '"' && !field.trim()) {
      field = "";
      quoted = true;
    } else if (c === separator) {
      fields.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      end();
      line++;
      start = line;
    } else field += c;
  }
  end();
  return out;
}

const SEPARATORS = [",", ";", "\t", "|"];

// ---------- rows ----------

export interface StatementRow {
  /** Place among the statement's rows. */
  index: number;
  /** Line of the file, from 1. */
  line: number;
  /** When it was made: "2026-12-01 09:05:07", or without the time when the statement has none. */
  started: string;
  /** The day it was made: the date it gets in the register. */
  date: IsoDate;
  /** The day the bank booked it. */
  booked: IsoDate;
  description: string;
  /** The part of the description that names who was paid; choices are remembered by it. */
  party: string;
  /** The statement says only when it was booked, which may be days after the payment. */
  bookedOnly: boolean;
  /** Money moved between accounts or people (or taken out in cash), not paid to a shop: only the user knows which. */
  transfer: boolean;
  /** What changed the balance: the fee is in it. */
  amount: Cents;
  /** Positive. */
  fee: Cents;
  /** Balance after this row, when the statement says it. */
  balance: Cents | null;
  /** Rounding up of a card payment into savings. */
  roundUp: boolean;
  /** The same row has the same one in any statement; the second of two equal rows ends in "|2". */
  fingerprint: string;
}

/** The bank whose form the statement has. */
export type StatementFormat = "revolut" | "zaba" | "pbz";

export interface Statement {
  format: StatementFormat;
  /** Booked rows in the account's currency, in the order of the file. */
  rows: StatementRow[];
  /** Rows left out: not booked yet, cancelled, in another currency, of another product (savings). */
  left: { pending: number; reverted: number; currencies: string[]; products: string[] };
  /** Lines that could not be read. */
  unread: number[];
  /** Places where the balance does not follow from the row before: a row is missing between these days. */
  gaps: { from: IsoDate; to: IsoDate }[];
  /** First and last booking day. */
  from: IsoDate;
  to: IsoDate;
  startBalance: Cents | null;
  endBalance: Cents | null;
}

const REVOLUT = ["type", "product", "started date", "completed date", "description", "amount", "fee", "currency", "state", "balance"] as const;
/** Without these a file is not a statement of that bank. */
const REVOLUT_REQUIRED: readonly (typeof REVOLUT)[number][] = ["started date", "completed date", "description", "amount", "currency", "state"];
/** Zagrebačka banka; its file is .xls. */
const ZABA = ["datum", "referencija", "opis", "uplata", "isplata", "saldo", "valuta"] as const;
const ZABA_REQUIRED: readonly (typeof ZABA)[number][] = ["datum", "referencija", "opis", "uplata", "isplata"];
/** Privredna banka Zagreb; its file is .xls. */
const PBZ = ["datum", "vrsta transakcije", "opis plaćanja", "iznos", "valuta"] as const;

const clean = (s: string | undefined) => (s ?? "").replace(/^\uFEFF/, "").replace(/\s+/g, " ").trim();

interface Table<C extends string> {
  /** The rows below the header. */
  body: CsvRecord[];
  get: (r: CsvRecord, column: C) => string;
}

/** The rows under the header with these columns; null when there is no such header. */
function findTable<C extends string>(records: readonly CsvRecord[], columns: readonly C[], required: readonly C[]): Table<C> | null {
  // A bank may write a title and the account above the header.
  for (let at = 0; at < Math.min(records.length, 20); at++) {
    const names = records[at].fields.map((f) => clean(f).toLowerCase());
    if (!required.every((c) => names.includes(c))) continue;
    const body = records.slice(at + 1);
    if (body.length > MAX_ROWS) throw new Error("Izvod je prevelik. Preuzmi ga za kraće razdoblje.");
    const column = new Map(columns.map((c) => [c, names.indexOf(c)]));
    return { body, get: (r, c) => clean(r.fields[column.get(c) ?? -1]) };
  }
  return null;
}

/** An amount as banks and spreadsheets write it; null when it is not one, or could be read in two ways. */
export function parseStatementAmount(text: string): Cents | null {
  let s = clean(text).replace(/\s/g, "").replace(/[\u2212\u2013]/g, "-");
  const brackets = /^\((.+)\)$/.exec(s);
  if (brackets) s = `-${brackets[1]}`;
  else if (/^[^-].*-$/.test(s)) s = `-${s.slice(0, -1)}`;
  // "1.234" may be a thousand or a little over one; more than two decimals are not euros and cents.
  if (/^[+-]?\d+[.,]\d{3,}$/.test(s)) return null;
  return parseMoney(s);
}

const pad = (n: string | number) => String(n).padStart(2, "0");
const TIME = String.raw`(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?)?`;
const ISO = new RegExp(`^(\\d{4})-(\\d{1,2})-(\\d{1,2})${TIME}$`);
const DOTTED = new RegExp(`^(\\d{1,2})\\.\\s?(\\d{1,2})\\.\\s?(\\d{4})\\.?${TIME}$`);
const SLASHED = new RegExp(`^(\\d{1,2})/(\\d{1,2})/(\\d{4})${TIME}$`);

type SlashOrder = "day" | "month" | null;

/** Whether dates like 03/04/2026 start with the day: some date in the file tells; null when none does. */
function slashOrder(values: readonly string[]): SlashOrder {
  for (const v of values) {
    const m = SLASHED.exec(v);
    if (m && Number(m[1]) > 12) return "day";
    if (m && Number(m[2]) > 12) return "month";
  }
  return null;
}

/** "2026-12-01 09:05:07" (without the seconds or the time when there are none), or null. */
function parseWhen(text: string, order: SlashOrder): string | null {
  const iso = ISO.exec(text);
  const dotted = iso ? null : DOTTED.exec(text);
  const slashed = iso || dotted ? null : SLASHED.exec(text);
  const m = iso ?? dotted ?? slashed;
  if (!m || (slashed && !order)) return null;
  const [y, mo, d] = iso ? [m[1], m[2], m[3]] : dotted || order === "day" ? [m[3], m[2], m[1]] : [m[3], m[1], m[2]];
  const date = `${y}-${pad(mo)}-${pad(d)}`;
  if (!isValidDate(date)) return null;
  if (m[4] === undefined) return date;
  if (Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6] ?? 0) > 59) return null;
  return `${date} ${pad(m[4])}:${m[5]}${m[6] === undefined ? "" : `:${m[6]}`}`;
}

const hasSeconds = (when: string) => when.length === 19;
/** Of a time with seconds. */
const seconds = (when: string): number => Date.parse(`${when.replace(" ", "T")}Z`) / 1000;

/** The order of the day and the month in the statement's dates. Throws when dates have slashes and nothing tells. */
function orderOf(dates: readonly string[]): SlashOrder {
  const order = slashOrder(dates);
  if (!order && dates.some((d) => SLASHED.test(d))) {
    throw new Error("Iz datuma na izvodu nije jasno što je dan, a što mjesec. Preuzmi izvod ponovno iz banke i ne spremaj ga u tabličnom programu.");
  }
  return order;
}

/**
 * Reads the file of a statement; which bank it is from is told by its content, not by its name.
 * `currency` is the account's. Throws, with a message for the user, when it is not a statement
 * that can be read.
 */
export function readStatementFile(bytes: Uint8Array, currency: string): Statement {
  if (!isXls(bytes)) return readStatement(decodeStatement(bytes), currency);
  try {
    return readTables(readXls(bytes), currency);
  } catch (e) {
    throw e instanceof XlsError ? new Error(UNKNOWN) : e;
  }
}

/** The same from the text of a CSV file. */
export const readStatement = (text: string, currency: string): Statement =>
  readTables(SEPARATORS.map((separator) => parseCsv(text, separator)), currency);

const UNKNOWN = "Ova datoteka nije izvod koji aplikacija zna čitati. Za sada čita izvode Revoluta (CSV), Zagrebačke banke (XLS) i PBZ-a (XLS).";

function readTables(tables: readonly CsvRecord[][], currency: string): Statement {
  for (const records of tables) {
    const revolut = findTable(records, REVOLUT, REVOLUT_REQUIRED);
    if (revolut) return readRevolut(revolut, currency.toUpperCase());
    const zaba = findTable(records, ZABA, ZABA_REQUIRED);
    if (zaba) return readZaba(zaba, currency.toUpperCase());
    const pbz = findTable(records, PBZ, PBZ);
    if (pbz) return readPbz(pbz, currency.toUpperCase());
  }
  throw new Error(UNKNOWN);
}

/** Says why there is nothing to import. */
function nothingBooked(left: Statement["left"], unread: readonly number[], own: string): Error {
  return left.currencies.length && !left.pending && !unread.length
    ? new Error(`Izvod je u valuti ${left.currencies.join(", ")}, a račun u ${own}.`)
    : new Error("Na izvodu nema proknjiženih stavki.");
}

/** Marks the second and later rows with the same fingerprint. */
function countPrints(): (print: string) => string {
  const seen = new Map<string, number>();
  return (print) => {
    const n = (seen.get(print) ?? 0) + 1;
    seen.set(print, n);
    return n > 1 ? `${print}|${n}` : print;
  };
}

/** Zagrebačka banka: money in and out in columns of their own, and a reference that no other row has. */
function readZaba({ body, get }: Table<(typeof ZABA)[number]>, own: string): Statement {
  const order = orderOf(body.map((r) => get(r, "datum")));
  const left: Statement["left"] = { pending: 0, reverted: 0, currencies: [], products: [] };
  const unread: number[] = [];
  const texts = readZabaTexts(body.map((r) => get(r, "opis")));
  const print = countPrints();
  const rows: StatementRow[] = [];
  body.forEach((r, i) => {
    const rowCurrency = get(r, "valuta").toUpperCase();
    if (rowCurrency && rowCurrency !== own) {
      if (!left.currencies.includes(rowCurrency)) left.currencies.push(rowCurrency);
      return;
    }
    const date = parseWhen(get(r, "datum"), order)?.slice(0, 10);
    const [into, out] = [get(r, "uplata"), get(r, "isplata")].map((x) => (x ? parseStatementAmount(x) : 0));
    // A line under the rows (a total, a note) has no date and no reference.
    if (!date && !get(r, "referencija")) return;
    if (!date || into === null || out === null || !(into - out)) {
      unread.push(r.line);
      return;
    }
    const amount = into - out;
    const { party, description, transfer } = texts[i];
    rows.push({
      index: rows.length, line: r.line, started: date, date, booked: date, description, party, bookedOnly: true, transfer, amount, fee: 0,
      balance: parseStatementAmount(get(r, "saldo")), roundUp: false,
      fingerprint: print(`zaba|${get(r, "referencija") || `${date}|${merchantKey(party)}`}|${amount}`),
    });
  });
  if (!rows.length) throw nothingBooked(left, unread, own);
  return { format: "zaba", rows, left, unread, ...balances(rows) };
}

/** Privredna banka Zagreb: neither a reference nor a balance; payments not booked yet are marked in the text. */
function readPbz({ body, get }: Table<(typeof PBZ)[number]>, own: string): Statement {
  const order = orderOf(body.map((r) => get(r, "datum")));
  const left: Statement["left"] = { pending: 0, reverted: 0, currencies: [], products: [] };
  const unread: number[] = [];
  const print = countPrints();
  const rows: StatementRow[] = [];
  for (const r of body) {
    const rowCurrency = get(r, "valuta").toUpperCase();
    if (rowCurrency && rowCurrency !== own) {
      if (!left.currencies.includes(rowCurrency)) left.currencies.push(rowCurrency);
      continue;
    }
    const [kind, text] = [get(r, "vrsta transakcije"), get(r, "opis plaćanja")];
    const date = parseWhen(get(r, "datum"), order)?.slice(0, 10);
    // A line under the rows (a total, a note).
    if (!date && !kind) continue;
    if (isPbzReservation(text)) {
      left.pending++;
      continue;
    }
    const amount = parseStatementAmount(get(r, "iznos"));
    if (!date || !amount) {
      unread.push(r.line);
      continue;
    }
    rows.push({
      index: rows.length, line: r.line, started: date, date, booked: date, ...readPbzText(kind, text), bookedOnly: true, amount, fee: 0,
      balance: null, roundUp: false, fingerprint: print(`pbz|${date}|${(text || kind).toLowerCase()}|${amount}`),
    });
  }
  if (!rows.length) throw nothingBooked(left, unread, own);
  return { format: "pbz", rows, left, unread, ...balances(rows) };
}

/**
 * The form Revolut exports, also when it was opened and saved again in a spreadsheet (which drops
 * zeros: "0:25:29", "-90").
 */
function readRevolut({ body, get }: Table<(typeof REVOLUT)[number]>, own: string): Statement {
  const order = orderOf(body.flatMap((r) => [get(r, "started date"), get(r, "completed date")]));

  const left: Statement["left"] = { pending: 0, reverted: 0, currencies: [], products: [] };
  const unread: number[] = [];
  const add = (list: string[], v: string) => { if (!list.includes(v)) list.push(v); };
  type Raw = Omit<StatementRow, "index" | "roundUp" | "fingerprint"> & { card: boolean };
  const booked: Raw[] = [];
  /** Card payments not booked yet: their rounding up is booked at once. */
  const waiting: Raw[] = [];
  // Savings have a balance of their own, so only one product is read: the current account.
  const products = [...new Set(body.map((r) => get(r, "product")))];
  const product = products.find((p) => /^current$/i.test(p)) ?? products[0] ?? "";

  for (const r of body) {
    const [state, rowCurrency] = [get(r, "state").toUpperCase(), get(r, "currency").toUpperCase()];
    if (get(r, "product") !== product) {
      add(left.products, get(r, "product"));
      continue;
    }
    if (rowCurrency && rowCurrency !== own) {
      add(left.currencies, rowCurrency);
      continue;
    }
    const started = parseWhen(get(r, "started date"), order);
    const completed = parseWhen(get(r, "completed date"), order);
    const net = parseStatementAmount(get(r, "amount"));
    const feeText = get(r, "fee");
    const fee = feeText ? parseStatementAmount(feeText) : 0;
    const balanceText = get(r, "balance");
    const type = get(r, "type").toLowerCase();
    if (!started || net === null || fee === null || !rowCurrency || !state || (state === "COMPLETED" && !completed)) {
      unread.push(r.line);
      continue;
    }
    const row: Raw = {
      line: r.line, started, date: started.slice(0, 10), booked: (completed ?? started).slice(0, 10),
      description: get(r, "description"), party: get(r, "description"), bookedOnly: false,
      transfer: /transfer|deposit|top.?up|exchange|^atm|cash withdrawal/.test(type), card: /card/.test(type),
      amount: net - fee, fee, balance: balanceText ? parseStatementAmount(balanceText) : null,
    };
    if (state === "COMPLETED") booked.push(row);
    else if (state === "REVERTED") left.reverted++;
    else {
      left.pending++;
      waiting.push(row);
    }
  }
  if (!booked.length) throw nothingBooked(left, unread, own);

  const rounding = roundUps(booked, waiting);
  const print = countPrints();
  const rows = booked.map(({ card: _card, ...r }, index): StatementRow => {
    // The second tells rows apart by itself, and unlike the description it is the same in every language.
    const fingerprint = print(hasSeconds(r.started)
      ? `${r.started}|${r.amount}` : `${r.started}|${r.amount}|${merchantKey(r.description)}`);
    return { ...r, index, roundUp: rounding.has(index), fingerprint };
  });
  return { format: "revolut", rows, left, unread, ...balances(rows) };
}

/**
 * Which rows are the rounding up of a card payment to a whole euro, or a multiple of it, booked
 * within two seconds of the payment. Once one is found, small ones with the same description are
 * too: their payment may be on another statement.
 */
function roundUps(rows: readonly { started: string; amount: Cents; description: string; transfer: boolean; card: boolean }[],
  waiting: readonly { started: string; amount: Cents; card: boolean }[]): Set<number> {
  const cards = [...rows, ...waiting].filter((r) => r.card && r.amount < 0 && hasSeconds(r.started));
  const up = (amount: Cents) => 100 - (-amount % 100);
  const candidate = (r: (typeof rows)[number]) => r.transfer && r.amount < 0 && hasSeconds(r.started);
  const names = new Set<string>();
  const found = new Set<number>();
  rows.forEach((r, i) => {
    if (!candidate(r)) return;
    const paid = cards.some((c) => {
      const after = seconds(r.started) - seconds(c.started);
      return after >= 0 && after <= 2 && -r.amount % up(c.amount) === 0 && -r.amount <= 10 * up(c.amount);
    });
    if (!paid) return;
    found.add(i);
    names.add(r.description);
  });
  rows.forEach((r, i) => {
    if (candidate(r) && names.has(r.description) && -r.amount <= 100) found.add(i);
  });
  return found;
}

/** The first and last balance and booking day, and the places where the balances do not add up. */
function balances(rows: readonly StatementRow[]): Pick<Statement, "gaps" | "from" | "to" | "startBalance" | "endBalance"> {
  const days = rows.map((r) => r.booked).sort();
  const span = { from: days[0], to: days[days.length - 1] };
  if (rows.some((r) => r.balance === null)) return { ...span, gaps: [], startBalance: null, endBalance: null };
  const gapsOf = (list: readonly StatementRow[]) => list.slice(1).flatMap((r, i) =>
    (list[i].balance! + r.amount === r.balance ? [] : [{ from: list[i].booked, to: r.booked }]));
  // Oldest first, or the other way round: the order in which the balances follow.
  const back = [...rows].reverse();
  const [a, b] = [gapsOf(rows), gapsOf(back)];
  const [list, gaps] = b.length < a.length ? [back, b] : [rows, a];
  if (gaps.length) {
    // Rows of one day may stand in another order than their balances: they still make one chain when
    // every balance but the first is left by another row.
    const open = new Map<Cents, number>();
    const count = (v: Cents, by: number) => { if (open.set(v, (open.get(v) ?? 0) + by).get(v) === 0) open.delete(v); };
    for (const r of rows) {
      count(r.balance! - r.amount, 1);
      count(r.balance!, -1);
    }
    const [start, end] = [1, -1].map((side) => [...open].filter(([, n]) => n === side));
    if (open.size === 2 && start.length === 1 && end.length === 1) return { ...span, gaps: [], startBalance: start[0][0], endBalance: end[0][0] };
  }
  return { ...span, gaps, startBalance: list[0].balance! - list[0].amount, endBalance: list[list.length - 1].balance };
}

// ---------- descriptions ----------

const LEGAL_FORMS = /(^|[\s,])(d\.?\s?o\.?\s?o\.?|j\.?\s?d\.?\s?o\.?\s?o\.?|d\.?\s?d\.?|obrt|gmbh|ltd|inc|llc)(?=[\s,.]|$)\.?/gi;
/** Payment services written before the shop's own name: "PAYPAL *SHOP". */
const SERVICES = new Set(["paypal", "sumup", "zettle", "izettle", "sq", "sp", "google", "stripe", "adyen", "mollie"]);
/** Words that say how it was paid, not to whom. */
const NO_SHOP = new Set(["transfer", "payment", "card", "to", "from", "by", "topup", "top", "up", "atm", "pos", "eur", "deposit", "purchase",
  "kupnja", "uplata", "isplata", "prijenos", "withpay"]);

const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d");
/** Letters and digits mixed in one longer word (an order's code), or only digits (a branch, a terminal). */
const isCode = (word: string) => /^\d+$/.test(word) || (/\d/.test(word) && /\p{L}/u.test(word) && word.length >= 6 && !word.includes("."));

/** The part of a description that names the shop: "Shop*SHOP ZAQWXPL*City" → "Shop", "PAYPAL *SHOP" → "SHOP". */
function shopPart(description: string): string {
  const parts = description.split("*").map((p) => p.trim()).filter(Boolean);
  return (parts.length > 1 && SERVICES.has(plain(parts[0]).split(/\s+/)[0]) ? parts[1] : parts[0]) ?? "";
}

/** The digits of a card ("Top-up by *0000"): they tell which account the money came from. */
const CARD_DIGITS = /\*\s?\d{4}(?!\d)/;

/**
 * What a payment is recognized by: its description without order codes, branch numbers, the city
 * and the legal form. The same for a payment read from anywhere, not only from a statement. Empty
 * when nothing in it names anyone.
 */
export function merchantKey(description: string): string {
  if (CARD_DIGITS.test(description)) return plain(description).replace(/\*\s/g, "*").replace(/\s+/g, " ").trim();
  return plain(shopPart(description).replace(LEGAL_FORMS, "$1")).split(/[^a-z0-9.]+/)
    .map((w) => w.replace(/^\.+|\.+$/g, "")).filter((w) => w && !isCode(w)).join(" ");
}

/** Whether a key tells enough to remember a choice for it. */
export const isTellingKey = (key: string): boolean =>
  // Of two letters only an abbreviation: "dm".
  CARD_DIGITS.test(key) || key.split(" ").some((w) => (w.length >= 3 || /^[bcdfghjklmnpqrstvwxz]{2}$/.test(w)) && !NO_SHOP.has(w) && !SERVICES.has(w));

/** The name of who was paid, for a new payee: "TRGOVINA PRIMJER 0123 d.o.o." → "Trgovina Primjer". Null when there is none. */
export function merchantName(description: string): string | null {
  if (CARD_DIGITS.test(description)) return null;
  const part = fixOcrName(shopPart(description)).replace(/^((transfer|payment|money)\s+)?(to|from)\s+(?=\S)/i, "");
  return payeeNameFromMerchant(part.split(/\s+/).filter((w) => !isCode(w)).join(" "));
}
