import { parseMoney, type Cents } from "./money.ts";
import { isValidDate, type IsoDate } from "./dates.ts";
import { payeeWords } from "./bills.ts";
import type { Hub3 } from "./hub3.ts";

/**
 * A Croatian fiscal receipt (café, restaurant, shop) read from a photo: the QR code and the OCR
 * text. Heuristic: every field may be null.
 */

/** What the QR code of a fiscal receipt carries (Pravilnik NN 153/2025, čl. 17). */
export interface FiscalQr {
  /** Jedinstveni identifikator računa (UUID form), or null when the QR carries the ZKI. */
  jir: string | null;
  zki: string | null;
  date: IsoDate | null;
  /** "HH:MM". */
  time: string | null;
  /** Receipt total, positive cents. */
  amount: Cents | null;
}

/**
 * The QR of a fiscal receipt: "https://porezna.gov.hr/rn?jir=…&datv=20261220_1432&izn=1234". The
 * amount is in cents (whole number); older receipts wrote "12,34". Null for any other QR.
 */
export function parseFiscalQr(text: string): FiscalQr | null {
  const param = (name: string) => new RegExp(`[?&]${name}=([^&#\\s]*)`, "i").exec(text)?.[1] ?? null;
  const jir = param("jir");
  const zki = param("zki");
  const datv = param("datv");
  const izn = param("izn");
  if (!/porezna\.gov\.hr/i.test(text) && !(datv && (jir || zki))) return null;
  if (!jir && !zki && !datv && !izn) return null;

  let date: IsoDate | null = null;
  let time: string | null = null;
  const d = datv && /^(\d{4})(\d{2})(\d{2})_?(\d{2})(\d{2})/.exec(datv);
  if (d) {
    const iso = `${d[1]}-${d[2]}-${d[3]}`;
    if (isValidDate(iso)) date = iso;
    if (Number(d[4]) < 24 && Number(d[5]) < 60) time = `${d[4]}:${d[5]}`;
  }
  let amount: Cents | null = null;
  if (izn) {
    const raw = decodeURIComponent(izn).trim();
    amount = /^\d+$/.test(raw) ? Number(raw) : parseMoney(raw);
    if (amount !== null && (amount <= 0 || !Number.isSafeInteger(amount))) amount = null;
  }
  return { jir: jir?.toLowerCase() ?? null, zki: zki?.toLowerCase() ?? null, date, time, amount };
}

/** OIB check digit (ISO 7064, MOD 11,10). */
export function isValidOib(oib: string): boolean {
  if (!/^\d{11}$/.test(oib)) return false;
  let a = 10;
  for (let i = 0; i < 10; i++) {
    a = (a + Number(oib[i])) % 10;
    if (a === 0) a = 10;
    a = (a * 2) % 11;
  }
  const check = (11 - a) % 10;
  return check === Number(oib[10]);
}

export type PaymentMethod = "cash" | "card" | "transfer";

export interface ReceiptFields {
  /** The seller's name as printed (the line with a legal form, else the first header line). */
  merchant: string | null;
  /** Header lines above the receipt body: names of the company and the shop, for matching payees. */
  headerLines: string[];
  /** The seller's OIB (check digit valid; the operator's and buyer's are skipped). */
  oib: string | null;
  date: IsoDate | null;
  /** "HH:MM". */
  time: string | null;
  /** Total to pay, positive cents. */
  total: Cents | null;
  payment: PaymentMethod | null;
  receiptNumber: string | null;
  jir: string | null;
  /** Total and date read from both the QR and the text, and they differ: the QR wins. */
  conflicts: ("total" | "date")[];
  /** Set when the photo shows a payment slip (HUB3 barcode), not a fiscal receipt. */
  slip?: { payeeName: string; description: string | null };
}

/**
 * The fields of a photographed payment slip: the barcode tells the payee, the amount and what it
 * is for. The text around it (a letter, a reminder) names other sums, people and dates, so nothing
 * else is taken from it. No date: the expense is made when the slip is paid.
 */
export function slipFields(slip: Hub3, local: ReceiptFields): ReceiptFields {
  const name = slip.payee.name.trim();
  return {
    merchant: name || local.merchant,
    headerLines: name ? [name] : local.headerLines,
    oib: null, date: null, time: null,
    total: slip.amount || null,
    payment: "transfer", receiptNumber: null, jir: null, conflicts: [],
    slip: { payeeName: name, description: slip.description.trim() || null },
  };
}

/** Labels before the total, most specific first. */
const TOTAL_LABELS = [
  "ukupno za platiti", "ukupno za plaćanje", "za platiti", "za plaćanje", "ukupno eur", "ukupno €", "ukupan iznos",
  "iznos računa", "sveukupno", "ukupno", "total",
];
/** Lines with one of these hold a tax or discount total, not the receipt total. */
const NOT_TOTAL = /pdv|porez|osnovic|popust|povrat|primljeno|uplaćeno|ostatak/i;
const MONEY_G = /\d{1,3}(?:[.\s]\d{3})*[,.]\d{2}(?!\d)|\d+[,.]\d{2}(?!\d)/g;
const DATE_TIME = /(\d{1,2})\s?\.\s?(\d{1,2})\s?\.\s?(\d{4})\.?(?:\s*(?:u\s*)?(\d{1,2})\s?[:.]\s?(\d{2})(?:\s?:\s?\d{2})?)?/;

const CASH = /gotovin|novčanic|novcanic|\bcash\b/i;
const CARD = /kartic|maestro|\bvisa\b|master\s?card|diners|amex|american express|\bcard\b|debitn|kreditn/i;
const TRANSFER = /transakcijsk|virman|\bvirmanom\b/i;

/** Lines of the header that are not names: address, contacts, registry numbers. */
const NOT_NAME = new RegExp(
  [
    String.raw`\boib\b|\bmbs?\b|iban|\btel\b|\bfax\b|www\.|@|http|račun|datum|blagajn|operater`,
    // Addresses: a postal code, a street word, or a name ending in a house number ("Ilica 1a").
    String.raw`\d{5}\s+\p{L}|ul\.|ulica|cesta|trg\b|avenija|\bbr\.\s?\d|\p{L}{3,}\s+\d{1,3}[a-z]?\s*$`,
    // A shop of a chain ("PJ 1234", "Prodavaonica 12").
    String.raw`\bpj\b|poslovnica|prodavaonica|prodajno mjesto`,
  ].join("|"),
  "iu",
);
const LEGAL_FORM = /\b(d\.\s?o\.\s?o\.?|j\.\s?d\.\s?o\.\s?o\.?|d\.\s?d\.?|obrt|vl\.|k\.\s?d\.?|j\.\s?t\.\s?d\.?)(?=\s|,|$)/i;

const linesOf = (text: string) => text.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
const toIso = (d: string, m: string, y: string): IsoDate | null => {
  const iso = `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  return isValidDate(iso) ? iso : null;
};

function findTotal(lines: string[]): Cents | null {
  const lower = lines.map((l) => l.toLowerCase());
  for (const label of TOTAL_LABELS) {
    for (let i = 0; i < lines.length; i++) {
      if (!lower[i].includes(label) || NOT_TOTAL.test(lower[i])) continue;
      // The amount is on the label's line (last one: "UKUPNO 3 kom 12,34"), else on the next.
      const after = lines[i].slice(lower[i].indexOf(label) + label.length);
      const here = after.match(MONEY_G);
      const next = lines[i + 1] && !NOT_TOTAL.test(lines[i + 1]) ? lines[i + 1].match(MONEY_G) : null;
      const value = here?.[here.length - 1] ?? next?.[0];
      const cents = value ? parseMoney(value.replace(/\s/g, "")) : null;
      if (cents !== null && cents > 0) return cents;
    }
  }
  return null;
}

function findOib(lines: string[]): string | null {
  const candidates: { oib: string; labelled: boolean }[] = [];
  for (const line of lines) {
    if (/operater|blagajn|kupc|kupac|naručitelj/i.test(line)) continue;
    for (const m of line.matchAll(/(?<!\d)(\d(?:\s?\d){10})(?!\d)/g)) {
      const oib = m[1].replace(/\s/g, "");
      if (isValidOib(oib)) candidates.push({ oib, labelled: /oib/i.test(line) });
    }
  }
  return (candidates.find((c) => c.labelled) ?? candidates[0])?.oib ?? null;
}

function findPayment(lines: string[]): PaymentMethod | null {
  const test = (l: string): PaymentMethod | null =>
    CARD.test(l) ? "card" : CASH.test(l) ? "cash" : TRANSFER.test(l) ? "transfer" : null;
  const i = lines.findIndex((l) => /način\s+plaćanja|nacin\s+placanja|plaćeno|placeno/i.test(l));
  if (i >= 0) {
    const found = test(lines[i]) ?? (lines[i + 1] ? test(lines[i + 1]) : null);
    if (found) return found;
  }
  for (const l of lines) {
    const found = test(l);
    if (found) return found;
  }
  return null;
}

/** Header: the lines above the first line of the receipt body (date, receipt number, OIB…). */
function header(lines: string[]): string[] {
  const end = lines.findIndex((l, i) => i > 0 && (DATE_TIME.test(l) || /račun|racun|\bbr\.|blagajn|artikl|naziv/i.test(l)));
  return lines
    .slice(0, Math.min(end < 0 ? 8 : end, 8))
    .filter((l) => /\p{L}{3}/u.test(l) && !NOT_NAME.test(l));
}

/**
 * A name line with the letters OCR tends to read as symbols put back: a "D" in bold print read as
 * "[)" or "|)" ("Beyon[)" → "Beyond"), and a zero in a word in capitals ("K0NZUM" → "KONZUM").
 * Only for names: amounts and numbers keep their digits.
 */
export function fixOcrName(line: string): string {
  return line
    .replace(/(\p{Ll})[[|(]\)/gu, "$1d")
    .replace(/(\p{Lu})[[|(]\)/gu, "$1D")
    .replace(/(^|[\s,.\-"„])[[|]\)(?=\p{L})/gu, "$1D")
    .split(" ")
    .map((w) => (/^[\p{Lu}0]+$/u.test(w) && w.includes("0") && (w.match(/\p{Lu}/gu)?.length ?? 0) >= 2 ? w.replace(/0/g, "O") : w))
    .join(" ");
}

export function readReceipt(text: string, qr: FiscalQr | null = null): ReceiptFields {
  const lines = linesOf(text);
  const headerLines = header(lines).map(fixOcrName);
  const merchant = headerLines.find((l) => LEGAL_FORM.test(l)) ?? headerLines[0] ?? null;

  let date: IsoDate | null = null;
  let time: string | null = null;
  for (const line of lines) {
    const m = DATE_TIME.exec(line);
    const iso = m && toIso(m[1], m[2], m[3]);
    if (!m || !iso) continue;
    if (!date || (m[4] && !time)) {
      date = iso;
      time = m[4] && Number(m[4]) < 24 ? `${m[4].padStart(2, "0")}:${m[5]}` : time;
    }
    if (time) break;
  }

  const total = findTotal(lines);
  const number = lines.map((l) => /račun\s*(?:br\.?|broj)?\s*:?\s*([0-9]+(?:[/-][0-9A-Za-z]+){1,3})/i.exec(l)?.[1]).find(Boolean) ?? null;
  const jirText = /\bjir\b\s*:?\s*([0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12})/i.exec(text)?.[1] ?? null;

  const conflicts: ReceiptFields["conflicts"] = [];
  if (qr?.amount != null && total !== null && qr.amount !== total) conflicts.push("total");
  if (qr?.date && date && qr.date !== date) conflicts.push("date");

  return {
    merchant,
    headerLines,
    oib: findOib(lines),
    date: qr?.date ?? date,
    time: qr?.time ?? time,
    total: qr?.amount ?? total,
    payment: findPayment(lines),
    receiptNumber: number,
    jir: qr?.jir ?? jirText?.toLowerCase() ?? null,
    conflicts,
  };
}

/** Words of a seller's name that many sellers share: alone they do not tell one payee from another. */
const GENERIC_WORDS = new Set([
  "caffe", "cafe", "kafic", "bar", "bistro", "restoran", "konoba", "pizzeria", "pivnica", "slasticarnica", "pekara",
  "trgovina", "market", "supermarket", "hipermarket", "ducan", "prodavaonica", "ljekarna", "ugostiteljstvo",
  "ugostiteljski", "ugostiteljska", "usluge", "usluga", "trgovacko", "drustvo", "hrvatska", "zagreb", "split", "rijeka",
  "osijek", "zadar", "centar", "plus",
]);

/**
 * The payee a receipt's header names: the payee whose meaningful words (without legal forms and
 * generic words like "caffe bar") all appear in the header; failing that, half of them. Ties go
 * to the payee used most. Null when none does.
 */
export function matchPayee<P extends { name: string; usage: number }>(headerLines: readonly string[], payees: readonly P[]): P | null {
  const words = new Set(headerLines.flatMap((l) => [...payeeWords(l)]));
  let best: { payee: P; score: number; matched: number } | null = null;
  for (const payee of payees) {
    const own = [...payeeWords(payee.name)].filter((w) => !GENERIC_WORDS.has(w));
    if (!own.length) continue;
    const matched = own.filter((w) => words.has(w)).length;
    const score = matched / own.length;
    if (!matched || score < 0.5) continue;
    if (!best || score > best.score || (score === best.score && (matched > best.matched
      || (matched === best.matched && payee.usage > best.payee.usage)))) best = { payee, score, matched };
  }
  return best?.payee ?? null;
}

/** Kinds of shop a receipt can tell apart by its seller's name, for a payee and category never seen. */
export type ShopKind = "groceries" | "fuel" | "dining" | "pharmacy" | "press";

interface KindHints {
  /** Words of a seller's name (without diacritics) that mark the kind: chains and trades. */
  seller: string[];
  /** Words of a catch-all payee the user may keep for the kind ("Prehrana", "Gorivo"). */
  payee: string[];
  /** Words of the category it goes to, in the order to try (Microsoft Money's English names too). */
  category: string[];
}

export const SHOP_KINDS: Record<ShopKind, KindHints> = {
  groceries: {
    seller: ["konzum", "lidl", "spar", "interspar", "kaufland", "plodine", "tommy", "studenac", "eurospin", "billa", "ktc",
      "ntl", "ribola", "boso", "supermarket", "hipermarket", "pekara", "mesnica"],
    payee: ["prehrana", "namirnice", "hrana", "ducan", "trgovina"],
    category: ["groceries", "namirnice", "prehrana", "hrana", "food"],
  },
  fuel: {
    seller: ["ina", "petrol", "tifon", "crodux", "mol", "lukoil", "shell", "benzinska", "benzinski"],
    payee: ["gorivo", "benzinska", "benzin"],
    category: ["gasoline", "gorivo", "fuel", "benzin"],
  },
  dining: {
    seller: ["caffe", "cafe", "kafic", "bar", "restoran", "pizzeria", "bistro", "konoba", "pivnica", "slasticarnica",
      "ugostiteljstvo", "ugostiteljski", "ugostiteljska", "mcdonald", "burger"],
    payee: ["kafic", "kava", "restoran", "izlasci"],
    category: ["dining", "restoran", "izlasci", "kafic", "ugostitelj"],
  },
  pharmacy: {
    seller: ["ljekarna", "ljekarne", "farmacia"],
    payee: ["ljekarna", "lijekovi"],
    category: ["prescriptions", "lijekovi", "ljekarna", "healthcare", "zdravlje"],
  },
  press: {
    seller: ["tisak", "inovine", "kiosk"],
    payee: ["tisak", "novine"],
    category: ["magazines", "novine", "tisak"],
  },
};

/** The kind of shop the receipt's header names (its first match in SHOP_KINDS order), or null. */
export function shopKind(headerLines: readonly string[], merchant: string | null = null): ShopKind | null {
  const words = new Set([...headerLines, merchant ?? ""].flatMap((l) => [...plainWords(l)]));
  for (const [kind, hints] of Object.entries(SHOP_KINDS) as [ShopKind, KindHints][]) {
    if (hints.seller.some((w) => words.has(w))) return kind;
  }
  return null;
}

/** Words of a text, lower case, without diacritics (short ones kept, unlike payeeWords). */
export function plainWords(text: string): Set<string> {
  return new Set(
    text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").split(/[^a-z0-9]+/).filter(Boolean),
  );
}

/**
 * Keys under which the payee chosen for a seller is remembered: its OIB, and its cleaned name. A
 * slip's payee also by the name in the barcode, which is cut to 25 characters but always the same.
 */
export function sellerKeys(r: Pick<ReceiptFields, "oib" | "merchant" | "slip">): string[] {
  const keys: string[] = [];
  if (r.oib) keys.push(`oib:${r.oib}`);
  for (const merchant of [r.slip?.payeeName ?? null, r.merchant]) {
    const name = [...plainWords(payeeNameFromMerchant(merchant) ?? "")].join(" ");
    if (name && !keys.includes(`name:${name}`)) keys.push(`name:${name}`);
  }
  return keys;
}

/**
 * A payee name from a seller's printed name: without the legal form and the owner ("vl. …"),
 * words in capitals as names ("KONZUM plus d.o.o." → "Konzum plus"); short acronyms stay.
 */
export function payeeNameFromMerchant(merchant: string | null): string | null {
  if (!merchant) return null;
  let name = fixOcrName(merchant)
    // Symbols a name does not have (OCR noise): only letters, digits and & ' . - + stay.
    .replace(/[^\p{L}\p{N}\s&'.,+\-–]/gu, "")
    .replace(/,?\s*vl\..*$/i, "")
    .replace(new RegExp(`[,\\s]*${LEGAL_FORM.source}.*$`, "i"), "")
    .replace(/[,;:\-–\s]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!name) return null;
  name = name
    .split(" ")
    .map((w) => (w.length > 3 && w === w.toUpperCase() && /\p{Lu}/u.test(w) ? w[0] + w.slice(1).toLowerCase() : w))
    .join(" ");
  return name;
}
