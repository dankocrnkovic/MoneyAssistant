import type { Cents } from "./money.ts";
import { parseHub3, type Hub3 } from "./hub3.ts";

/**
 * Matching incoming bills (e-mailed PDFs with a HUB3 barcode) to recurring items.
 * Pure functions; persistence lives in @money/db.
 */

/** Mail providers shared by many senders: rules keep the full address there, not the domain. */
const PUBLIC_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "hotmail.com", "outlook.com", "live.com", "icloud.com",
  "me.com", "gmx.com", "gmx.net", "net.hr", "inet.hr", "t-com.hr", "vip.hr", "email.t-com.hr",
]);

/** The e-mail address in a From header ("HEP <e-racun@hep.hr>" → "e-racun@hep.hr"), lower case. */
export function emailAddress(from: string): string | null {
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(from) ?? /([^\s<>"]+@[^\s<>"]+)/.exec(from);
  return m ? m[1].toLowerCase() : null;
}

/**
 * The sender as a rule stores it: "@hep.hr" for a company domain (utilities send from several
 * addresses), the full address for public mail providers.
 */
export function senderKey(from: string): string | null {
  const address = emailAddress(from);
  if (!address) return null;
  const domain = address.slice(address.lastIndexOf("@") + 1);
  return PUBLIC_MAIL_DOMAINS.has(domain) ? address : `@${domain}`;
}

/** True when a From header matches a rule's sender key ("@domain" or a full address). */
export function senderMatches(from: string | null, key: string | null): boolean {
  if (!from || !key) return false;
  const address = emailAddress(from);
  if (!address) return false;
  return key.startsWith("@") ? address.endsWith(key) : address === key;
}

/**
 * The constant part of a reference number ("poziv na broj"), learned from the references of
 * bills linked to one item, as dash-separated groups:
 * - several references with the same groups: the groups they share, "*" for those that differ
 *   ("2611-3-1234", "2612-3-1234" → "*-3-1234"); trailing "*" are dropped, so a shared start is
 *   a plain prefix ("100-77-2611", "100-77-2612" → "100-77");
 * - a single reference: its groups after a leading period ("2611-3-1234" → "*-3-1234", where 2611
 *   is November 2026), else its first group when it has several (the rest usually numbers the bill);
 * - null when nothing is shared, so the rule does not use the reference.
 */
export function referencePrefix(references: readonly string[]): string | null {
  const groups = references.map((r) => r.trim()).filter(Boolean).map((r) => r.split("-"));
  if (!groups.length) return null;
  if (groups.length === 1) {
    const [g] = groups;
    if (g.length > 1 && isPeriod(g[0])) return ["*", ...g.slice(1)].join("-");
    return g.length > 1 ? g[0] : null;
  }
  if (groups.every((g) => g.length === groups[0].length)) {
    const shared = groups[0].map((x, i) => (groups.every((g) => g[i] === x) ? x : "*"));
    while (shared.at(-1) === "*") shared.pop();
    return shared.length ? shared.join("-") : null;
  }
  const shared: string[] = [];
  for (let i = 0; ; i++) {
    const g = groups[0][i];
    if (g === undefined || groups.some((x) => x[i] !== g)) break;
    shared.push(g);
  }
  return shared.length ? shared.join("-") : null;
}

/** A group that names a billing period and so changes from bill to bill: YYMM, YYYYMM or a year. */
function isPeriod(group: string): boolean {
  return /^(2\d|3\d|4\d)(0[1-9]|1[0-2])$/.test(group) || /^20\d\d(0[1-9]|1[0-2])$/.test(group) || /^20[2-4]\d$/.test(group);
}

/**
 * True when the reference fits the learned constant part: a prefix of whole groups ("12-3"
 * matches "12-3-9", not "12-34"), or with "*" groups the same number of groups, equal where the
 * pattern is not "*" ("*-3-1234" matches "2612-3-1234").
 */
export function referenceMatches(reference: string | null, prefix: string | null): boolean {
  if (!reference || !prefix) return false;
  const r = reference.trim();
  if (prefix.includes("*")) {
    const want = prefix.split("-");
    const have = r.split("-");
    return have.length >= want.length && want.every((w, i) => w === "*" || w === have[i]);
  }
  return r === prefix || r.startsWith(`${prefix}-`);
}

/** What the matcher needs from a bill. */
export interface BillKey {
  iban: string | null;
  sender: string | null;
  reference: string | null;
}

/** A learned rule tying bills to a recurring item. */
export interface BillRuleKey {
  recurringId: string;
  sender: string | null;
  iban: string | null;
  referencePrefix: string | null;
}

export interface BillMatch {
  /** The item to link automatically, or null when no item (or more than one) matches strongly. */
  recurringId: string | null;
  /** Items with at least one matching signal, strongest first. */
  candidates: { recurringId: string; iban: boolean; sender: boolean; reference: boolean }[];
}

/**
 * Matches a bill against the rules. A match is strong when two of IBAN, sender and reference
 * prefix agree (the IBAN alone is shared by items of one issuer, e.g. two Holding bills).
 * Links automatically only when exactly one item matches strongly, preferring the items whose
 * reference matches when several share IBAN and sender. A bill that names an account links
 * automatically only to an item whose bills already went to that account: the sender's address
 * and the reference can be copied from any earlier bill, and the account is where the money goes.
 * Such a bill stays for the user, with the item among the candidates.
 */
export function matchBill(bill: BillKey, rules: readonly BillRuleKey[]): BillMatch {
  const byItem = new Map<string, { recurringId: string; iban: boolean; sender: boolean; reference: boolean }>();
  for (const r of rules) {
    const hit = {
      recurringId: r.recurringId,
      iban: !!bill.iban && !!r.iban && bill.iban === r.iban,
      sender: senderMatches(bill.sender, r.sender),
      reference: referenceMatches(bill.reference, r.referencePrefix),
    };
    if (!hit.iban && !hit.sender && !hit.reference) continue;
    const prev = byItem.get(r.recurringId);
    if (!prev || score(hit) > score(prev)) byItem.set(r.recurringId, hit);
  }
  const candidates = [...byItem.values()].sort((a, b) => score(b) - score(a));
  let strong = candidates.filter((c) => score(c) >= 2 && (c.iban || !bill.iban));
  if (strong.length > 1 && strong.some((c) => c.reference)) strong = strong.filter((c) => c.reference);
  if (strong.length > 1) strong = strong.filter((c) => score(c) === score(strong[0]));
  return { recurringId: strong.length === 1 ? strong[0].recurringId : null, candidates };
}

const score = (c: { iban: boolean; sender: boolean; reference: boolean }) => +c.iban + +c.sender + +c.reference;

export interface BillSplit {
  categoryId: string | null;
  amount: Cents;
  memo: string | null;
}

/**
 * Split lines for a bill amount that differs from the template: the variable line (by default
 * the largest one) takes the difference, the others keep their fixed amounts. Null when that
 * would leave the variable line at zero or with the opposite sign; the user then splits by hand.
 */
export function adjustSplits(
  lines: readonly BillSplit[], newAmount: Cents, variableLine: number | null = null,
): BillSplit[] | null {
  if (!lines.length) return [];
  const total = lines.reduce((s, l) => s + l.amount, 0);
  if (total === newAmount) return lines.map((l) => ({ ...l }));
  const v = variableLine !== null && variableLine >= 0 && variableLine < lines.length
    ? variableLine
    : lines.reduce((best, l, i) => (Math.abs(l.amount) > Math.abs(lines[best].amount) ? i : best), 0);
  const amount = lines[v].amount + newAmount - total;
  if (amount === 0 || Math.sign(amount) !== Math.sign(lines[v].amount)) return null;
  return lines.map((l, i) => ({ ...l, amount: i === v ? amount : l.amount }));
}

/** Meaningful words of a payee name: lower case, without diacritics, legal forms and short words. */
export function payeeWords(name: string | null): Set<string> {
  return new Set(
    (name ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d")
      .split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP_WORDS.has(w)),
  );
}

/** True when two payee names share a meaningful word ("HEP ELEKTRA D.O.O." and "HEP"). */
export function payeeNamesMatch(a: string | null, b: string | null): boolean {
  const wa = payeeWords(a);
  for (const w of payeeWords(b)) if (wa.has(w)) return true;
  return false;
}

export interface RecurringCandidate {
  id: string;
  payee: string | null;
  /** Template amount (negative for payments). */
  amount: Cents;
}

/**
 * Orders recurring items for linking a bill by hand (no rule matched yet): payee name
 * similarity to the slip's payee first, then how close the template amount is.
 */
export function suggestRecurring<T extends RecurringCandidate>(
  bill: { payeeName: string | null; amount: Cents | null }, items: readonly T[],
): T[] {
  const billWords = payeeWords(bill.payeeName);
  const nameScore = (p: string | null) => [...payeeWords(p)].filter((w) => billWords.has(w)).length;
  const amountGap = (a: Cents) => (bill.amount === null || !a ? 1 : Math.abs(Math.abs(a) - bill.amount) / Math.abs(a));
  return [...items]
    .map((item) => ({ item, name: nameScore(item.payee), gap: amountGap(item.amount) }))
    .sort((a, b) => b.name - a.name || a.gap - b.gap)
    .map((x) => x.item);
}

/** Legal-form and filler words that say nothing about who the payee is. */
const STOP_WORDS = new Set(["doo", "jdoo", "obrt", "grad", "the"]);

/** The bill fields a HUB3 barcode gives, or null when the text is not a HUB3 record. */
export function billFieldsFromHub3(raw: string): {
  hub3: Hub3; payeeName: string | null; iban: string | null; model: string | null; reference: string | null;
  description: string | null; amount: Cents;
} | null {
  const hub3 = parseHub3(raw);
  if (!hub3) return null;
  return {
    hub3,
    payeeName: hub3.payee.name || null,
    iban: hub3.iban || null,
    model: hub3.model || null,
    reference: hub3.reference || null,
    description: hub3.description || null,
    amount: hub3.amount,
  };
}
