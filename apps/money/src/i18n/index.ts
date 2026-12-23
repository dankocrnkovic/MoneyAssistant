/**
 * UI languages. Texts in the code are written in Croatian (the language the app started in)
 * and wrapped in t(); English comes from the dictionaries in ./en. A text missing from the
 * dictionary shows in Croatian (the i18n test lists such gaps).
 *
 * Numbers, amounts and numeric dates keep the Croatian format in both languages
 * (1.234,56 · 19.12.2026.), so typing amounts works the same; month and weekday names follow
 * the language (see textLocale).
 */
import { EN } from "./en/index.ts";

export type Lang = "en" | "hr";
export const LANGUAGES: { id: Lang; label: string }[] = [
  { id: "en", label: "English" },
  { id: "hr", label: "Hrvatski" },
];

const KEY = "money.lang";
function initial(): Lang {
  try {
    const v = globalThis.localStorage?.getItem(KEY);
    return v === "hr" || v === "en" ? v : "en";
  } catch {
    return "en";
  }
}

let current: Lang = initial();
/** Called after the language is stored (main.tsx: copies the settings to the settings file). */
let onLangSaved: (() => void) | null = null;
export const setOnLangSaved = (fn: () => void): void => {
  onLangSaved = fn;
};
const listeners = new Set<(l: Lang) => void>();

export const getLang = (): Lang => current;

export function setLang(lang: Lang): void {
  current = lang;
  try {
    globalThis.localStorage?.setItem(KEY, lang);
    onLangSaved?.();
  } catch {
    /* ignore */
  }
  for (const l of listeners) l(lang);
}

export function onLangChange(fn: (l: Lang) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Locale for texts with month or weekday names (Intl.DateTimeFormat with long months…). */
export const textLocale = (): string => (current === "hr" ? "hr-HR" : "en-GB");

type Params = Record<string, string | number>;

function fill(text: string, params?: Params): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
}

/** Translates a UI text written in Croatian, filling {placeholders}. */
export function t(hr: string, params?: Params): string {
  if (current === "hr") return fill(hr, params);
  return fill(EN[hr] ?? hr, params);
}

/**
 * Same Croatian word, different English by context: tc("štednja", "Isplata") → "Withdrawal"
 * (the dictionary key is "štednja::Isplata"); falls back to t(hr).
 */
export function tc(context: string, hr: string, params?: Params): string {
  if (current === "hr") return fill(hr, params);
  return fill(EN[`${context}::${hr}`] ?? EN[hr] ?? hr, params);
}

/** Croatian plural form: 1, 21 → one; 2–4, 22–24 → few; otherwise many. */
export function hrPlural(n: number): "one" | "few" | "many" {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return "one";
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return "few";
  return "many";
}

/**
 * Count with a noun: tn(3, "stavka", "stavke", "stavki") → "3 stavke" / "3 items". In English
 * the "one" form's translation is used for 1; for other numbers the dictionary entry
 * "<many>#pl" when present (needed when Croatian uses the same word for one and many, e.g.
 * "transakcija"), otherwise the "many" form's translation.
 * The forms may contain {n} to place the number; otherwise "n form" is returned.
 */
export function tn(n: number, one: string, few: string, many: string): string {
  const form = current === "hr"
    ? { one, few, many }[hrPlural(n)]
    : n === 1 ? t(one) : EN[`${many}#pl`] ?? t(many);
  return form.includes("{n}") ? fill(form, { n }) : `${n} ${form}`;
}

// ---------- texts that come from the database layer ----------

const patterns: { re: RegExp; names: string[]; en: string }[] = [];
for (const [hr, en] of Object.entries(EN)) {
  if (!hr.includes("{")) continue;
  const names: string[] = [];
  const source = hr.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\\?\{(\w+)\\?\}/g, (_m, k: string) => {
    names.push(k);
    return "(.+?)";
  });
  patterns.push({ re: new RegExp(`^${source}$`), names, en });
}
// The most text first: "{file}: {error}" also fits "OneDrive nije dostupan: {error}".
patterns.sort((a, b) => b.re.source.length - 5 * b.names.length - (a.re.source.length - 5 * a.names.length));

/**
 * Translates a text produced elsewhere (labels and messages from the database layer, which are
 * Croatian): exact dictionary match first, then texts with {placeholders} as patterns.
 */
export function tx(text: string): string {
  if (current === "hr" || !text) return text;
  if (EN[text]) return EN[text];
  for (const p of patterns) {
    const m = p.re.exec(text);
    if (m) return fill(p.en, Object.fromEntries(p.names.map((k, i) => [k, tx(m[i + 1])])));
  }
  return text;
}

/** An error for display: each sentence of the (Croatian) message translated. */
export function tError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  if (current === "hr") return msg;
  if (EN[msg]) return EN[msg];
  return msg.split(/(?<=[.?!])\s+/).map(tx).join(" ");
}
