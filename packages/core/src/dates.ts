/** Dates are ISO calendar dates "YYYY-MM-DD" without time or time zone. */
export type IsoDate = string;

function parts(d: IsoDate): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  if (!m) throw new Error(`Invalid date: ${d}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function fmt(y: number, m: number, d: number): IsoDate {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addDays(date: IsoDate, days: number): IsoDate {
  const [y, m, d] = parts(date);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return fmt(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/**
 * Adds months keeping the day of month of `date`, clamped to the month's last day
 * (2016-01-31 + 1 month = 2016-02-29, + 2 months = 2016-03-31).
 */
export function addMonths(date: IsoDate, months: number): IsoDate {
  const [y, m, d] = parts(date);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return fmt(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

/** "YYYY-MM" of a date. */
export function monthOf(date: IsoDate): string {
  return date.slice(0, 7);
}

export function todayIso(now: Date = new Date()): IsoDate {
  return fmt(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/** Formats an ISO date as Croatian "19.12.2026." */
export function formatDate(date: IsoDate): string {
  const [y, m, d] = parts(date);
  return `${d}.${m}.${y}.`;
}

export function isValidDate(date: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

/**
 * Parses Croatian date input relative to `ref` (default today):
 * "19.12.2026." / "19.12.2026" / "19.12.26" / "19.12." / "19.12" / "19" (day of ref's month) / ISO.
 * For a numeric keypad also digits only, in the order formatDate shows them: "1912" (ref's year) /
 * "191226" / "19122026", and a comma instead of the dot. Three digits are not taken: "112" could be
 * 1.12. or 11.2.
 * Returns null when the input is not a valid date.
 */
export function parseHrDate(input: string, ref: IsoDate = todayIso()): IsoDate | null {
  const s = input.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return isValidDate(s) ? s : null;
  const m = /^(\d{2})(\d{2})(\d{2}|\d{4})?$/.exec(s)
    ?? /^(\d{1,2})(?:[.,]\s*(\d{1,2})(?:[.,]\s*(\d{2}|\d{4})?)?)?[.,]?$/.exec(s);
  if (!m) return null;
  const [ry, rm] = parts(ref);
  const d = Number(m[1]);
  const mo = m[2] ? Number(m[2]) : rm;
  let y = m[3] ? Number(m[3]) : ry;
  if (m[3] && m[3].length === 2) y += 2000;
  const iso = fmt(y, mo, d);
  return isValidDate(iso) ? iso : null;
}
