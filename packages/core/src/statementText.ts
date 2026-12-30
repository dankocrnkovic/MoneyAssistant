/** What the description of a payment says, taken apart by the reader of a bank. */
export interface StatementText {
  /** Who was paid or paid, or what it was when nobody is named. */
  party: string;
  /** What is shown: the party and the purpose, without what only the bank needs. */
  description: string;
  /** Money moved between accounts or people: only the user knows which. */
  transfer: boolean;
}

/** From small letters: "struja primjer d.o.o." → "Struja Primjer d.o.o.", "dm" → "DM". */
export function titled(text: string): string {
  return text.split(/\s+/).filter(Boolean).map((w) => {
    if (/^(j\.?)?d\.?(o\.?o|d)\.?$/.test(w) || /[a-z]\.[a-z]{2,}$/.test(w)) return w;
    if (/^[bcdfghjklmnpqrstvwxz]{2}$/.test(w)) return w.toUpperCase();
    return w.replace(/\p{L}/u, (c) => c.toUpperCase());
  }).join(" ");
}
