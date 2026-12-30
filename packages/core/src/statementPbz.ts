import { titled, type StatementText } from "./statementText.ts";

/**
 * The texts on a statement of Privredna banka Zagreb: the kind of the transaction in a column of
 * its own, and a description that names the shop of a card payment, but for other kinds often only
 * says what it was for.
 */

/** A card payment that is only reserved: it comes again when it is booked, with another text. */
export const isPbzReservation = (text: string): boolean => /^rezervacija(\s|$)/i.test(text);

/** The first words of cities of more than one word: "velika gorica". */
const CITY_START = /^(?:velika|veliko|mala|mali|novi|nova|novo|sveta|sveti|stari|slavonski|donji|donja|gornji|gornja|ivanić|ivanic|krapinske|san|new|los)$/;

/** "PBZ POS PBZ1PRIMJER ZAGREB" → "primjer": without the terminal of the bank and the city. */
function shopOf(text: string): string {
  const w = text.toLowerCase().replace(/^(?:pbz\s+)?pos\s+/, "").replace(/^pbz\d+\s*(?=\S)/, "").split(/\s+/);
  if (w.length > 1) w.pop();
  if (w.length > 1 && CITY_START.test(w[w.length - 1])) w.pop();
  return w.join(" ");
}

/** `kind` is the column "Vrsta transakcije", `text` is "Opis plaćanja". */
export function readPbzText(kind: string, text: string): StatementText {
  if (/^pos(\s|$)/i.test(kind)) {
    const party = titled(shopOf(text));
    // Money put on a Revolut card: most often the user's own.
    return { party, description: party, transfer: /^revolut\*+\d{4}/i.test(party) };
  }
  // Nobody is named in these: the kind stands for the party, and a choice is remembered for it. Not
  // for #withPAY, which is someone else each time (see NO_SHOP).
  const cash = /atm|gotovin/i.test(kind);
  if (cash || /withpay|plaća|mirovina|naknad|kamat/i.test(kind)) {
    const party = cash && !/uplata|polog/i.test(kind) ? "Podizanje gotovine" : kind.replace(/\s*\/\s*/g, " ili ");
    const purpose = cash ? text.replace(/^pbz\s+atm\s+/i, "") : text;
    return { party, description: purpose ? `${party} · ${purpose}` : party, transfer: cash || /withpay/i.test(kind) };
  }
  // Only a message of the one who sent it: whether it is from another account of the user, the user knows.
  const party = text || kind;
  return { party, description: party, transfer: true };
}
