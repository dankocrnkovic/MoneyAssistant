import { isValidIban } from "./hub3.ts";
import { parseMoney, type Cents } from "./money.ts";
import type { IsoDate } from "./dates.ts";

/**
 * Payment details read from the text of a bill PDF (docs/05-pametni-racuni.md). Used for the
 * due date, which a HUB3 barcode does not carry, and as a fallback for bills without a barcode.
 * Heuristic: Croatian bills label these values in many ways, so every field may be null.
 */
export interface BillTextFields {
  /** First valid Croatian IBAN in the text. */
  iban: string | null;
  model: string | null;
  reference: string | null;
  /** Amount to pay, positive cents. */
  amount: Cents | null;
  dueDate: IsoDate | null;
}

/** Labels before the amount to pay, most specific first. */
const AMOUNT_LABELS = [
  "ukupno za platiti", "ukupno za plaćanje", "iznos za plaćanje", "iznos za platiti", "ukupno za uplatu",
  "za uplatu", "za platiti", "za plaćanje", "iznos računa", "ukupan iznos", "sveukupno", "ukupno",
];
/** Labels before the due date. "Valuta" is Croatian bill jargon for the due date. */
const DUE_LABELS = [
  "rok plaćanja", "rok za plaćanje", "datum dospijeća", "rok dospijeća", "dospijeće", "dospijeva", "platiti do",
  "valuta plaćanja", "valuta",
];

const MONEY = /(\d{1,3}(?:[.\s]\d{3})*,\d{2}|\d+,\d{2})/;
const DATE = /(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})/;

/**
 * Text normalized for searching: one space between words, and a letter with a diacritic that a
 * PDF drew apart ("dospije ć a", "ZAGREBA Č KI") joined back into its word.
 */
function normalize(text: string): string {
  return text
    .replace(/\u00a0/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/(\p{Ll}) ([čćžšđ]) ?(?=\p{Ll})/gu, "$1$2")
    .replace(/(\p{Lu}) ([ČĆŽŠĐ]) ?(?=\p{Lu})/gu, "$1$2");
}

/** The first match of `value` within `window` characters after any of the labels (in label order). */
function afterLabel(text: string, labels: readonly string[], value: RegExp, window = 60): RegExpExecArray | null {
  const lower = text.toLowerCase();
  for (const label of labels) {
    let from = 0;
    for (;;) {
      const i = lower.indexOf(label, from);
      if (i < 0) break;
      const m = value.exec(text.slice(i + label.length, i + label.length + window));
      if (m) return m;
      from = i + label.length;
    }
  }
  return null;
}

export function extractBillText(raw: string): BillTextFields {
  const text = normalize(raw);

  let iban: string | null = null;
  for (const m of text.matchAll(/\bHR\s?\d{2}(?:\s?\d{4}){4}\s?\d\b/g)) {
    const candidate = m[0].replace(/\s/g, "");
    if (isValidIban(candidate)) {
      iban = candidate;
      break;
    }
  }

  let model: string | null = null;
  let reference: string | null = null;
  const ref = afterLabel(text, ["poziv na broj primatelja", "poziv na broj odobrenja", "poziv na broj"],
    /(?:(HR\s?\d{2})\s*[:\s]?\s*)?(\d+(?:-\d+)*)/);
  if (ref) {
    model = ref[1]?.replace(/\s/g, "") ?? null;
    reference = ref[2];
  }
  if (!model) model = afterLabel(text, ["model"], /\b(HR\s?\d{2})\b/, 20)?.[1].replace(/\s/g, "") ?? null;

  const amountMatch = afterLabel(text, AMOUNT_LABELS, MONEY);
  const amount = amountMatch ? parseMoney(amountMatch[1].replace(/\s/g, "")) : null;

  const due = afterLabel(text, DUE_LABELS, DATE, 40);
  const dueDate = due ? isoDate(due) : null;

  return { iban, model, reference, amount: amount !== null && amount > 0 ? amount : null, dueDate };
}

/** True when the text alone holds enough to pay: a payee IBAN and an amount. */
export const isPayableText = (f: BillTextFields): boolean => f.iban !== null && f.amount !== null;

/**
 * The due date written after a payment slip's description, for PDFs with several slips (gas
 * installments: "Akontacijska rata za 11.2026. Dospijeće 06.12.2026."). Null when the
 * description is not in the text or no due date follows it closely.
 */
export function dueDateNear(raw: string, description: string | null): IsoDate | null {
  const anchor = description?.trim();
  if (!anchor) return null;
  const text = normalize(raw);
  const i = text.toLowerCase().indexOf(normalize(anchor).toLowerCase());
  if (i >= 0) {
    const after = text.slice(i + anchor.length, i + anchor.length + 120);
    const m = afterLabel(after, DUE_LABELS, DATE, 40);
    if (m) return isoDate(m);
  }
  return dueDateNearLoose(raw, anchor);
}

/** HUB3 limits the description to 35 characters, so a longer one was cut, often mid-word. */
const HUB3_DESCRIPTION_MAX = 35;

/**
 * dueDateNear for text from OCR (photos of paper slips): spaces and punctuation come out
 * differently ("5 70 EUR" for "5,70 EUR"), labels lose letters ("latiti do"), and a description
 * cut by the barcode ends in a broken word. Compares letters and digits only, without the cut
 * last word, and takes the first date after the description when no label is recognized.
 */
function dueDateNearLoose(raw: string, anchor: string): IsoDate | null {
  const words = anchor.split(/\s+/);
  if (anchor.length >= HUB3_DESCRIPTION_MAX && words.length > 2) words.pop();
  const key = skeleton(words.join(" ")).chars;
  if (key.length < 8) return null;
  const text = skeleton(raw);
  for (let i = text.chars.indexOf(key); i >= 0; i = text.chars.indexOf(key, i + 1)) {
    const end = text.at[i + key.length - 1] + 1;
    const after = raw.slice(end, end + 120);
    const m = afterLabel(after, DUE_LABELS, DATE, 40) ?? DATE.exec(after.slice(0, 60));
    const iso = m ? isoDate(m) : null;
    if (iso) return iso;
  }
  return null;
}

/** Letters and digits of `text` in lower case, and where in `text` each one is. */
function skeleton(text: string): { chars: string; at: number[] } {
  let chars = "";
  const at: number[] = [];
  for (const m of text.matchAll(/[\p{L}\p{N}]/gu)) {
    chars += m[0].toLowerCase();
    at.push(m.index);
  }
  return { chars, at };
}

function isoDate(m: RegExpExecArray): IsoDate | null {
  const [, d, mo, y] = m;
  const iso = `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const check = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(check.getTime()) && check.toISOString().slice(0, 10) === iso ? iso : null;
}
