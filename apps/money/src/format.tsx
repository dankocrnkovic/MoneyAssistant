import { formatDate, formatMoney, type Cents } from "@money/core";
import { getLang, t, textLocale } from "./i18n/index.ts";

export { formatDate };

/** `sensitive` blurs the amount in private mode (positive amounts, i.e. income, always are). */
export function Amount({ cents, currency, signed = true, sensitive = false }: {
  cents: Cents; currency?: string; signed?: boolean; sensitive?: boolean;
}) {
  const cls = !signed ? "amt" : cents < 0 ? "amt neg" : cents > 0 ? "amt pos" : "amt";
  return <span className={cls + (sensitive ? " sensitive" : "")}>{formatMoney(cents, currency ?? null)}</span>;
}

/** Frequency names in the current language (getters, so the language is read on use). */
export const FREQUENCY_LABEL: Record<string, string> = {
  get once() { return t("jednom"); },
  get daily() { return t("dnevno"); },
  get weekly() { return t("tjedno"); },
  get monthly() { return t("mjesečno"); },
  get yearly() { return t("godišnje"); },
};

export function frequencyLabel(frequency: string, interval: number): string {
  if (interval === 1) return FREQUENCY_LABEL[frequency] ?? frequency;
  switch (frequency) {
    case "daily": return t("svakih {n} dana", { n: interval });
    case "weekly": return t("svakih {n} tjedna", { n: interval });
    case "monthly": return t("svakih {n} mjeseca", { n: interval });
    case "yearly": return t("svakih {n} godine", { n: interval });
    default: return t("svakih {n} {unit}", { n: interval, unit: frequency });
  }
}

const MONTHS = ["siječanj", "veljača", "ožujak", "travanj", "svibanj", "lipanj", "srpanj", "kolovoz", "rujan", "listopad", "studeni", "prosinac"];

/** "prosinac" / "December" of a month from 0 to 11. */
export function monthName(index: number): string {
  if (getLang() === "hr") return MONTHS[index];
  return new Intl.DateTimeFormat(textLocale(), { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2026, index, 1)));
}

/** "prosinac 2026." / "December 2026". */
export function monthLabel(month: string): string {
  const [y, m] = month.split("-").map(Number);
  if (getLang() === "hr") return `${MONTHS[m - 1]} ${y}.`;
  return new Intl.DateTimeFormat(textLocale(), { month: "long", year: "numeric", timeZone: "UTC" })
    .format(new Date(Date.UTC(y, m - 1, 1)));
}
