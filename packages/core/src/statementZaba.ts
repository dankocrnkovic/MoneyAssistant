import { titled, type StatementText } from "./statementText.ts";

/**
 * The descriptions on a statement of Zagrebačka banka. Everything is in one text in small
 * letters: how it was paid, who was paid, the city, the card's holder, the IBAN, the reference and
 * the purpose. Here it is taken apart, so that the same shop reads the same each time.
 */

const LEGAL_FORM = /(^|[\s,])(j\.?\s?)?d\.?\s?(o\.?\s?o|d)\.?(?=[\s,.\-]|$)|(^|\s)(obrt|gmbh|ltd|inc|llc)(?=[\s,.]|$)/i;
/** How it was paid, written before the party. */
const HOW = [
  /^kreditni transfer .*?bankarstvom(?: \([^)]*\))?/,
  /^izvršenje trajnog naloga(?: br\. ?\d+)?/,
  /^izvršenje izravnog terećenja(?:.*? br\. ?\d+)?/,
  /^osobno primanje isplaćeno (?:u cijelosti|djelomično)/,
  /^(?:božićnica, uskrsnica|božićnica|uskrsnica|regres)/,
];
const PURPOSE_CODE = "(?:cost|othr|sala|bonu|pens|bene|ssbe|taxs|divi|inte|gove|supp|gdds|elec|gasb|wter|phon|nwch|nwcm|loan|rent|scve)";
/** The IBAN, or a reference where the bank hides the IBAN; what stands before it is the party. */
const ACCOUNT = /\s(?:([a-z]{2}\d{2}[a-z0-9]{11,30})|(?=hr\d{2}\s))(?=\s|$|hr\d{2}\s)/;
/** After the IBAN: a code of the purpose, the reference with its model, the purpose. */
const REFERENCE = new RegExp(`^(?:(?:${PURPOSE_CODE}\\s+)?(hr\\d{2})(?:\\s+(\\d\\S*))?(?=\\s|$)|${PURPOSE_CODE}(?=\\s|$))\\s*`);

const words = (s: string) => s.split(/\s+/).filter(Boolean);

/** The country before the card's holder: "hr", or "00hr". */
const COUNTRY = /^(?:00)?[a-z]{2}$/;

/** The first two words of the holder's name: what most often follows a country in the card payments. */
function cardHolder(payments: readonly string[][]): string | null {
  const counts = new Map<string, number>();
  let best: string | null = null;
  for (const w of payments) {
    for (let i = 1; i + 2 < w.length; i++) {
      if (!COUNTRY.test(w[i])) continue;
      const name = `${w[i + 1]} ${w[i + 2]}`;
      const n = (counts.get(name) ?? 0) + 1;
      counts.set(name, n);
      if (n >= (counts.get(best ?? "") ?? 0)) best = name;
    }
  }
  return best;
}

/** Longest name of a shop that card payments carry; the city stands right after a name cut to it. */
const SHOP_LENGTH = 22;

/** The shop of a card payment, without the city, the country, the holder and the branch. */
function shopOf(w: readonly string[], holder: string | null): string {
  let end = -1;
  for (let i = 1; i + 1 < w.length && end < 0; i++) {
    if (COUNTRY.test(w[i]) && holder === `${w[i + 1]} ${w[i + 2] ?? ""}`) end = i;
  }
  // The card of someone else: the last country with a name after it.
  for (let i = w.length - 3; i >= 1 && end < 0; i--) if (COUNTRY.test(w[i])) end = i;
  let shop = w.slice(0, end < 0 ? w.length : end).join(" ");
  if (end >= 0) {
    if (shop[SHOP_LENGTH] === " ") shop = shop.slice(0, SHOP_LENGTH);
    else {
      const rest = words(shop);
      // "dublin 4"
      while (rest.length > 2 && /^\d+$/.test(rest[rest.length - 1])) rest.pop();
      if (rest.length > 1) rest.pop();
      shop = rest.join(" ");
    }
  }
  return shop.replace(/\s+(?:p|pj|pm|mp|br)[-.\s]*\d+$/, "").replace(/\s+\d{3,}$/, "").replace(/\s+(?:d\.?\s?(?:o\.?)?|za|-)$/, "").trim() || w.join(" ");
}

/** Takes the descriptions of a whole statement apart: some are understood only from the others. */
export function readZabaTexts(texts: readonly string[]): StatementText[] {
  // "primjer d.o.o.-dio" is written also with spaces.
  const all = texts.map((text) => text.toLowerCase().replace(/(\so\.o\.|\sd\.o\.o\.|\sd\.d\.)-(?=\p{L})/gu, "$1 - ").replace(/\s+/g, " ").trim());
  const purchase = /^kupovina\s+(?=\S)/;
  const holder = cardHolder(all.filter((x) => purchase.test(x)).map((x) => words(x.replace(purchase, ""))));
  /** Those whose name is certain, for the texts in which nothing marks where a name ends. */
  const known = new Set<string>();

  const out = all.map((text): StatementText | null => {
    const say = (party: string, transfer: boolean, purpose = "") =>
      ({ party: titled(party), description: titled(party) + (purpose ? ` · ${purpose}` : ""), transfer });
    if (purchase.test(text)) {
      const w = words(text.replace(purchase, ""));
      const shop = shopOf(w, holder);
      const foreign = /\s([a-z]{3}) ([\d.,]*\d) tečaj/.exec(text);
      // Money put on a Revolut card: most often the user's own.
      return say(shop, /^revolut\*+\d{4}/.test(shop), foreign ? `${foreign[1].toUpperCase()} ${foreign[2]}` : "");
    }
    const keks = /\bkeks pay - (.+?) šalje\s*(?:.*?\sza\s+)?(.*)$/.exec(text);
    if (keks) return say(keks[1], true, `KEKS Pay ${keks[2]}`.trim());
    if (/^troškovi učinjeni .*karticom/.test(text)) return say(text, true);
    if (/gotovin|bankomat/.test(text)) return say(text, true);

    const how = HOW.find((h) => h.test(text));
    const rest = (how ? text.replace(how, "") : text).replace(/^[\s-]+/, "").replace(/^izipay\s+/, "");
    const at = ACCOUNT.exec(` ${rest}`);
    if (!at) return how && rest ? say(rest, false) : null;
    const before = rest.slice(0, Math.max(0, at.index - 1)).replace(new RegExp(`\\s${PURPOSE_CODE}$`), "").trim();
    const after = ` ${rest}`.slice(at.index + at[0].length).trim();
    const reference = REFERENCE.exec(after);
    const purpose = reference ? after.slice(reference[0].length) : after;
    if (!before) return null;
    // A company, or someone who wants a reference, sends bills; the others are people and own accounts.
    const bill = LEGAL_FORM.test(before) || (!!reference?.[2] && reference[1] !== "hr99");
    if (!how) return null;
    known.add(before);
    return say(before, !bill, purpose);
  });

  return out.map((done, i) => {
    if (done) return done;
    const text = all[i];
    const say = (party: string, transfer: boolean, purpose = "") =>
      ({ party: titled(party), description: titled(party) + (purpose ? ` · ${purpose}` : ""), transfer });
    const sent = /^(?:m-zaba|e-zaba) (?:uplata|isplata)\s+(?=\S)/.exec(text);
    const rest = sent ? text.slice(sent[0].length) : text;
    const found = [...known].filter((k) => (sent ? `${rest} `.startsWith(`${k} `) : ` ${rest} `.includes(` ${k} `))).sort((a, b) => b.length - a.length)[0];
    if (sent) {
      // The name and the message have nothing between them: a name has two words.
      const name = found ?? words(rest).slice(0, 2).join(" ");
      return say(name, !LEGAL_FORM.test(name), rest.slice(name.length).trim());
    }
    if (found) return say(found, !LEGAL_FORM.test(found), text.slice(0, text.indexOf(found)).trim());
    const at = ACCOUNT.exec(` ${text}`);
    const before = at ? text.slice(0, Math.max(0, at.index - 1)).trim() : "";
    return say(before || text, !!before && !LEGAL_FORM.test(before));
  });
}
