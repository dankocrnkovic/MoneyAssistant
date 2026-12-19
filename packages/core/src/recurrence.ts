import { addDays, addMonths, type IsoDate } from "./dates.ts";

export type Frequency = "once" | "daily" | "weekly" | "monthly" | "yearly";

/**
 * A recurring schedule. Instances are numbered from 0. The schedule is anchored at
 * `anchorInstance` / `anchorDate` (the last edit "this and future" moves the anchor),
 * so instance n falls on anchorDate + (n - anchorInstance) * interval periods.
 */
export interface RecurrenceRule {
  frequency: Frequency;
  /** Every N periods (2 + weekly = every other week). */
  interval: number;
  anchorDate: IsoDate;
  anchorInstance: number;
  /** Next instance that has not been entered or skipped yet. */
  nextInstance: number;
  /** Last allowed date, null = no end. */
  endDate: IsoDate | null;
  /** Total number of instances, null = unlimited. */
  maxCount: number | null;
}

export function occurrenceDate(rule: RecurrenceRule, instance: number): IsoDate {
  const k = instance - rule.anchorInstance;
  switch (rule.frequency) {
    case "once":
      return rule.anchorDate;
    case "daily":
      return addDays(rule.anchorDate, k * rule.interval);
    case "weekly":
      return addDays(rule.anchorDate, 7 * k * rule.interval);
    case "monthly":
      return addMonths(rule.anchorDate, k * rule.interval);
    case "yearly":
      return addMonths(rule.anchorDate, 12 * k * rule.interval);
  }
}

/** Due date of the next instance, or null when the schedule has finished. */
export function nextDue(rule: RecurrenceRule): IsoDate | null {
  if (rule.frequency === "once" && rule.nextInstance > rule.anchorInstance) return null;
  if (rule.maxCount !== null && rule.nextInstance >= rule.maxCount) return null;
  const d = occurrenceDate(rule, rule.nextInstance);
  if (rule.endDate !== null && d > rule.endDate) return null;
  return d;
}

/** Upcoming due dates (starting with the next unpaid one) up to and including `until`. */
export function dueDatesUntil(rule: RecurrenceRule, until: IsoDate, limit = 500): IsoDate[] {
  const out: IsoDate[] = [];
  let r = rule;
  for (let i = 0; i < limit; i++) {
    const d = nextDue(r);
    if (d === null || d > until) break;
    out.push(d);
    r = { ...r, nextInstance: r.nextInstance + 1 };
  }
  return out;
}
