import type { Cents } from "./money.ts";

/**
 * HUB3 payment slip data, as stored in the PDF417 barcode on Croatian payment slips
 * (HUB, "Format zapisa 2D barkoda prema HUB-3 standardu", obrazac HUB 3A, verzija 6, rujan 2022).
 *
 * The record is 14 fields in UTF-8, each followed by LF (0x0A):
 *  1 header "HRVHUB30" (8th character reserved)   8 payee street (25)
 *  2 currency, ISO 4217 (3)                        9 payee postcode and place (27)
 *  3 amount in cents, 15 digits, zero-padded      10 payee IBAN (21)
 *  4 payer name (30)                              11 reference model, "HR" + 2 digits (4)
 *  5 payer street (27)                            12 reference number (22)
 *  6 payer postcode and place (27)                13 purpose code, ISO 20022 (4)
 *  7 payee name (25)                              14 description (35)
 * Lengths are maximum characters, not bytes; only the amount is padded.
 */
export interface Hub3Party {
  name: string;
  street: string;
  place: string;
}

export interface Hub3 {
  currency: string;
  /** Positive amount in cents (0 when the slip leaves the amount open). */
  amount: Cents;
  payer: Hub3Party;
  payee: Hub3Party;
  /** Payee IBAN without spaces, upper case. */
  iban: string;
  /** Reference model, e.g. "HR01"; empty when absent. */
  model: string;
  /** Reference number ("poziv na broj"), e.g. "7269-68499637766-00019". */
  reference: string;
  /** ISO 20022 purpose code, e.g. "COST"; empty when absent. */
  purpose: string;
  description: string;
  /**
   * Deviations from the standard that did not stop parsing (Croatian, shown in the UI).
   * Real slips are not always exact, so these are informative; the raw record is what gets paid.
   */
  warnings: string[];
}

const HEADER = /^HRVHUB3\d$/;
const FIELD_COUNT = 14;
/** Maximum length per field, in characters, indexed like the record (0 = header). */
const MAX_LENGTH = [8, 3, 15, 30, 27, 27, 25, 25, 27, 21, 4, 22, 4, 35];
const FIELD_LABEL = [
  "zaglavlje", "valuta", "iznos", "platitelj", "adresa platitelja", "mjesto platitelja", "primatelj",
  "adresa primatelja", "mjesto primatelja", "IBAN", "model", "poziv na broj", "šifra namjene", "opis plaćanja",
];

/**
 * Parses the text of a HUB3 barcode. Lenient about what real issuers produce (CR LF, a missing
 * final LF, padding spaces, missing trailing fields, a longer description), strict about what a
 * payment needs: the header and a numeric amount. Returns null when the text is not a HUB3 record.
 */
export function parseHub3(raw: string): Hub3 | null {
  const text = raw.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");
  // The standard ends every field with LF, so a final empty element is expected.
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const header = lines[0]?.trim() ?? "";
  if (!HEADER.test(header)) return null;

  const warnings: string[] = [];
  if (header !== "HRVHUB30") warnings.push(`Nepoznata inačica zapisa: ${header}.`);
  if (lines.length < FIELD_COUNT) warnings.push(`Zapis ima ${lines.length} od ${FIELD_COUNT} polja.`);
  if (lines.length > FIELD_COUNT) {
    // A multi-line description; keep it whole rather than drop text.
    lines.splice(FIELD_COUNT - 1, lines.length, lines.slice(FIELD_COUNT - 1).map((l) => l.trim()).join(" "));
    warnings.push("Opis plaćanja je u više redaka.");
  }
  const f = Array.from({ length: FIELD_COUNT }, (_, i) => (lines[i] ?? "").trim());
  f.forEach((v, i) => {
    // The IBAN is checked after removing spaces, below.
    if (i !== 9 && [...v].length > MAX_LENGTH[i]) {
      warnings.push(`Polje „${FIELD_LABEL[i]}” je dulje od ${MAX_LENGTH[i]} ${characters(MAX_LENGTH[i])}.`);
    }
  });

  const amountText = f[2];
  if (!/^\d{1,15}$/.test(amountText)) return null;
  if (amountText.length !== 15) warnings.push("Iznos nije zapisan s 15 znamenki.");

  const currency = f[1].toUpperCase();
  if (currency !== "EUR") warnings.push(currency ? `Valuta nije EUR nego ${currency}.` : "Nedostaje valuta.");

  const iban = f[9].replace(/\s+/g, "").toUpperCase();
  if (!iban) warnings.push("Nedostaje IBAN primatelja.");
  else if (!isValidIban(iban)) warnings.push(`IBAN primatelja ${iban} nije ispravan.`);

  let model = f[10].replace(/\s+/g, "").toUpperCase();
  if (/^\d{2}$/.test(model)) {
    model = `HR${model}`;
    warnings.push("Model je zapisan bez oznake HR.");
  } else if (model && !/^HR\d{2}$/.test(model)) {
    warnings.push(`Neispravan model: ${model}.`);
  }

  const purpose = f[12].toUpperCase();
  if (purpose && !/^[A-Z]{4}$/.test(purpose)) warnings.push(`Neispravna šifra namjene: ${purpose}.`);

  return {
    currency,
    amount: Number(amountText),
    payer: { name: f[3], street: f[4], place: f[5] },
    payee: { name: f[6], street: f[7], place: f[8] },
    iban,
    model,
    reference: f[11],
    purpose,
    description: f[13],
    warnings,
  };
}

/** "znaka" or "znakova" after "od N" (genitive): od 4 znaka, od 21 znaka, od 30 znakova. */
function characters(n: number): string {
  const last = n % 10;
  const teen = n % 100 >= 11 && n % 100 <= 14;
  return !teen && last >= 1 && last <= 4 ? "znaka" : "znakova";
}

/**
 * Decodes the raw bytes of a barcode into text. HUB3 prescribes UTF-8; some older issuers
 * wrote ISO 8859-2, which is used when the bytes are not valid UTF-8.
 */
export function decodeHub3Bytes(bytes: Uint8Array): string {
  try {
    return new Decoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new Decoder("iso-8859-2").decode(bytes);
  }
}

// TextDecoder exists in browsers and Node, but core is typed against plain ES2022 (no DOM, no Node).
type TextDecoderLike = new (label: string, options?: { fatal?: boolean }) => { decode(input: Uint8Array): string };
const Decoder = (globalThis as unknown as { TextDecoder: TextDecoderLike }).TextDecoder;

/** IBAN check (ISO 13616, mod 97), with the Croatian length (21) enforced for HR. */
export function isValidIban(input: string): boolean {
  const iban = input.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  if (iban.startsWith("HR") && iban.length !== 21) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let rest = 0;
  for (const ch of rearranged) {
    const n = ch >= "A" ? ch.charCodeAt(0) - 55 : ch.charCodeAt(0) - 48;
    rest = n > 9 ? (rest * 100 + n) % 97 : (rest * 10 + n) % 97;
  }
  return rest === 1;
}

/** Model and reference as printed on a slip, e.g. "HR01 7269-68499637766-00019". */
export function formatHub3Reference(h: Pick<Hub3, "model" | "reference">): string {
  return [h.model, h.reference].filter(Boolean).join(" ");
}
