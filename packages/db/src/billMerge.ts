import type { Statement } from "./driver.ts";

/**
 * The same bill read on two devices before they synced: two rows of inbox_bill with their own ids
 * and the same file_sha256 (one per payment slip), which is UNIQUE. When the other device's row
 * arrives, one row remains, and every device comes to the same one by itself:
 *
 * - it keeps the smaller id;
 * - it has the content of the row on which more was done: paid, then linked, then ignored, then
 *   new. Of two that differ in the same status (linked to different items) the later one wins;
 * - when the two rows differ, its time is later than both, and later still the more was done, so
 *   that "paid" also wins over a merge made on a device that did not know of the payment yet;
 * - the other row is deleted as of the version merged here. A newer version of it, not known yet
 *   when it was merged, still arrives and is merged again.
 *
 * Both rows are sent on, the deleted one first. App versions that do not merge (up to 0.7.5) could
 * not store the second row; this way they delete theirs and then take the one that remains.
 */

/** Setting that marks a bill as seen (see markBillsSeen in bills.ts). */
export const SEEN_PREFIX = "billSeen:";
/** Setting that marks a bill taken off its item: only the user links it again (see unlinkBill in bills.ts). */
export const UNLINKED_PREFIX = "billUnlinked:";

/** Follows the replica of a merged-away version in sync_row: just after that version, before any later one. */
const MERGED_AWAY = "~";
/** Follows it in a merged version, with the time of the version its content is from. */
const MERGED = "+";
/** A local row made by a merge replaces older copies on purpose: they are no conflict to tell the user about. */
export const NOT_MERGED = `replica NOT GLOB '*[${MERGED_AWAY}${MERGED}]*'`;

/** Marks, within the transaction, the row that gives way: its file_sha256 gets this at the end. */
const LOSES = "!";
const RANK = (row: string) => `CASE ${row}.status WHEN 'entered' THEN 3 WHEN 'linked' THEN 2 WHEN 'ignored' THEN 1 ELSE 0 END`;
const STATE = (row: string) => `json_array(${row}.status, ${row}.recurring_id, ${row}.instance, ${row}.txn_id)`;
const STAMP = (row: string, as: string) => `LEFT JOIN sync_row ${as} ON ${as}.tbl = 'inbox_bill' AND ${as}.pk = json_array(${row}.id)`;

/**
 * The value for file_sha256 of an arriving row (parameters: sha, id, sha): empty while another row
 * has it, until mergeBillStatements, which must follow in the same transaction.
 */
export const FREE_SHA = "CASE WHEN EXISTS (SELECT 1 FROM inbox_bill WHERE file_sha256 = ? AND id <> ?) THEN NULL ELSE ? END";

/**
 * Statements that merge the arrived row `id`, stored without its sha (FREE_SHA), with the row that
 * has it. They do nothing when there is no such pair. They run while sync_meta.applying is 1, so
 * they record the changes in sync_row themselves.
 */
export function mergeBillStatements(id: string, sha: string): Statement[] {
  const pair = [sha, sha + LOSES] as const;
  // w: the row whose content stays, l: the one that gives way.
  const PAIR = "inbox_bill w JOIN inbox_bill l ON w.file_sha256 = ? AND l.file_sha256 = ?";
  return [
    {
      // Of rows in the same state the one with the smaller id stays, so it does not change at all.
      sql: `UPDATE inbox_bill SET file_sha256 = ? WHERE id = (
              SELECT CASE
                  WHEN ${STATE("n")} = ${STATE("o")} THEN max(n.id, o.id)
                  WHEN (${RANK("n")}, coalesce(ns.hlc, 0), coalesce(ns.replica, ''), n.id)
                     > (${RANK("o")}, coalesce(os.hlc, 0), coalesce(os.replica, ''), o.id) THEN o.id
                  ELSE n.id END
                FROM inbox_bill n JOIN inbox_bill o ON o.file_sha256 = ? AND o.id <> n.id
                ${STAMP("n", "ns")} ${STAMP("o", "os")}
               WHERE n.id = ? AND n.file_sha256 IS NULL)`,
      params: [sha + LOSES, sha, id],
    },
    {
      sql: `UPDATE inbox_bill SET file_sha256 = ? WHERE id = ? AND file_sha256 IS NULL
              AND EXISTS (SELECT 1 FROM inbox_bill WHERE file_sha256 = ?)`,
      params: [sha, id, sha + LOSES],
    },
    // Marked under the id that goes: also under the one that stays, as an ordinary change.
    { sql: "UPDATE sync_meta SET applying = 0" },
    ...[SEEN_PREFIX, UNLINKED_PREFIX].map((prefix) => ({
      sql: `INSERT INTO setting (key, value) SELECT '${prefix}' || min(w.id, l.id), '1' FROM ${PAIR}
             WHERE EXISTS (SELECT 1 FROM setting WHERE key = '${prefix}' || max(w.id, l.id))
            ON CONFLICT (key) DO NOTHING`,
      params: pair,
    })),
    { sql: "UPDATE sync_meta SET applying = 1" },
    {
      // The times of both rows. A merged version is named after the one its content is from, so the
      // same merge on two devices gives the same version, and a different one never does.
      sql: `INSERT INTO sync_row (tbl, pk, hlc, replica, deleted, seq)
            WITH pair AS (
              SELECT min(w.id, l.id) AS keep, max(w.id, l.id) AS gone, ${STATE("w")} IS NOT ${STATE("l")} AS differ,
                     ${RANK("w")} AS rank, coalesce(ws.hlc, 0) AS whlc, coalesce(ws.replica, '') AS wreplica,
                     coalesce(ls.hlc, 0) AS lhlc
                FROM ${PAIR} ${STAMP("w", "ws")} ${STAMP("l", "ls")})
            SELECT 'inbox_bill', json_array(p.gone), coalesce(s.hlc, 0), coalesce(s.replica, '') || '${MERGED_AWAY}', 1, m.seq + 1
              FROM pair p JOIN sync_meta m LEFT JOIN sync_row s ON s.tbl = 'inbox_bill' AND s.pk = json_array(p.gone)
            UNION ALL
            SELECT 'inbox_bill', json_array(p.keep),
                   CASE WHEN p.differ THEN max(p.whlc, p.lhlc) + 1 + p.rank ELSE coalesce(s.hlc, 0) END,
                   CASE WHEN p.differ THEN p.wreplica || printf('${MERGED}%015d', p.whlc) ELSE coalesce(s.replica, '') END, 0, m.seq + 2
              FROM pair p JOIN sync_meta m LEFT JOIN sync_row s ON s.tbl = 'inbox_bill' AND s.pk = json_array(p.keep)
             WHERE true
            ON CONFLICT (tbl, pk) DO UPDATE SET hlc = excluded.hlc, replica = excluded.replica,
              deleted = excluded.deleted, seq = excluded.seq`,
      params: pair,
    },
    {
      sql: `UPDATE sync_meta SET seq = seq + 2, hlc = max(hlc, (SELECT max(hlc) FROM sync_row WHERE seq > sync_meta.seq))
             WHERE EXISTS (SELECT 1 FROM ${PAIR})`,
      params: pair,
    },
    // The content under the id that stays (replacing the row that had it), then the other row goes.
    {
      sql: `UPDATE OR REPLACE inbox_bill SET id = (SELECT l.id FROM inbox_bill l WHERE l.file_sha256 = ?)
             WHERE file_sha256 = ? AND id > (SELECT l.id FROM inbox_bill l WHERE l.file_sha256 = ?)`,
      params: [sha + LOSES, sha, sha + LOSES],
    },
    { sql: "DELETE FROM inbox_bill WHERE file_sha256 = ?", params: [sha + LOSES] },
  ];
}

/**
 * Statements that unlink the linked bills matching a condition and mark them (a setting per bill,
 * not a column, for the reasons given at markBillsSeen in bills.ts), so autoLink leaves them alone.
 */
export function unlinkStatements(where: string, params: (string | number)[]): Statement[] {
  return [
    {
      sql: `INSERT INTO setting (key, value) SELECT '${UNLINKED_PREFIX}' || id, '1' FROM inbox_bill WHERE status = 'linked' AND ${where}
            ON CONFLICT (key) DO NOTHING`,
      params,
    },
    { sql: `UPDATE inbox_bill SET status = 'new', recurring_id = NULL, instance = NULL WHERE status = 'linked' AND ${where}`, params },
  ];
}
