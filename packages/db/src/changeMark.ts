import type { Db } from "./driver.ts";

/** Settings the app writes by itself when it opens; the user changed nothing. */
export const AUTO_SETTINGS = {
  pricesRefreshedAt: "prices.refreshedAt",
  pricesLastResult: "prices.lastResult",
  gmailLastScan: "gmail.lastScan",
  outlookLastScan: "outlook.lastScan",
} as const;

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
      WHERE NOT (s.tbl = 'setting' AND json_extract(s.pk, '$[0]') IN (${auto.map(() => "?").join(", ")}))
        AND NOT (s.tbl = 'holding_price' AND s.deleted = 0 AND EXISTS (
              SELECT 1 FROM holding_price p
               WHERE p.holding_id = json_extract(s.pk, '$[0]') AND p.date = json_extract(s.pk, '$[1]') AND p.source = ?))`,
    [...auto, QUOTE_SOURCE]);
  return r.mark;
}
