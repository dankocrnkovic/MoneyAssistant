import { SEEN_PREFIX, UNLINKED_PREFIX } from "./billMerge.ts";
import type { Db } from "./driver.ts";
import { IMPORT_PREFIX } from "./statementRules.ts";

/** Settings the app writes by itself when it opens; the user changed nothing. */
export const AUTO_SETTINGS = {
  pricesRefreshedAt: "prices.refreshedAt",
  pricesLastResult: "prices.lastResult",
  gmailLastScan: "gmail.lastScan",
  outlookLastScan: "outlook.lastScan",
} as const;

/** Of one mailbox when several are connected: "gmail.lastScan:ana@example.com". */
const MAIL_SCANS = [AUTO_SETTINGS.gmailLastScan, AUTO_SETTINGS.outlookLastScan].map((key) => `${key}:*`);

const isAutoSetting = (key: unknown): boolean =>
  Object.values(AUTO_SETTINGS).some((k) => k === key) || MAIL_SCANS.some((k) => String(key).startsWith(k.slice(0, -1)));

/** A mark on a bill is only ever set, always to the same value: two devices cannot disagree on it. */
const isBillMark = (key: unknown): boolean => [SEEN_PREFIX, UNLINKED_PREFIX].some((p) => String(key).startsWith(p));

/** The same statement imported on two devices: each writes a record of it, and one of them is enough. */
const isImportRecord = (key: unknown): boolean => String(key).startsWith(IMPORT_PREFIX);

/**
 * Whether a synced row (`row`: null when deleted) is only what the app wrote by itself: such a
 * setting, a mark on a bill, a record of an import, or a downloaded price. Devices each write their own, so an older one
 * that is not applied is nothing to tell the user.
 */
export const isAutoRow = (tbl: string, key: unknown, row: Record<string, unknown> | null): boolean =>
  (tbl === "setting" && (isAutoSetting(key) || isBillMark(key) || isImportRecord(key))) || (tbl === "holding_price" && row?.source === QUOTE_SOURCE);

/** When mail was last checked: the latest complete scan of any mailbox (ISO), or null. */
export async function lastMailScan(db: Db): Promise<string | null> {
  const [r] = await db.select<{ at: string | null }>(
    `SELECT max(value) AS at FROM setting WHERE key IN (?, ?) OR key GLOB ? OR key GLOB ?`,
    [AUTO_SETTINGS.gmailLastScan, AUTO_SETTINGS.outlookLastScan, ...MAIL_SCANS]);
  return r.at;
}

/** `source` of the prices the app downloads by itself. */
export const QUOTE_SOURCE = "Yahoo Finance";

/**
 * A mark of the database's content: the same as before means nothing was changed in between,
 * neither here nor by sync from another device. Every change raises its row's time in sync_row
 * (see sync.ts). What the app downloads by itself on every start (prices, times of the last
 * check) does not count; it is easily downloaded again.
 */
export async function changeMark(db: Db): Promise<string> {
  const auto = Object.values(AUTO_SETTINGS);
  // The sum is larger than a JavaScript number can hold exactly, so it is read as text.
  const [r] = await db.select<{ mark: string }>(
    `SELECT (SELECT replica_id FROM sync_meta) || ':' || count(*) || ':' || coalesce(sum(s.hlc), 0) AS mark
       FROM sync_row s
      WHERE NOT (s.tbl = 'setting' AND (json_extract(s.pk, '$[0]') IN (${auto.map(() => "?").join(", ")})
              OR ${MAIL_SCANS.map(() => "json_extract(s.pk, '$[0]') GLOB ?").join(" OR ")}))
        AND NOT (s.tbl = 'holding_price' AND s.deleted = 0 AND EXISTS (
              SELECT 1 FROM holding_price p
               WHERE p.holding_id = json_extract(s.pk, '$[0]') AND p.date = json_extract(s.pk, '$[1]') AND p.source = ?))`,
    [...auto, ...MAIL_SCANS, QUOTE_SOURCE]);
  return r.mark;
}
