import type { Db, SqlValue, Statement } from "./driver.ts";
import { newId } from "./write.ts";

/**
 * Bill files (PDFs and photos): the ones of bills in inbox_bill and the receipt photos of
 * expenses in `attachment`. The files are in bills/ next to the database and, with sync on, in
 * files/ of the sync folder, for the other devices.
 *
 * file_key holds the random keys the files are encrypted with. It is synced, and lives in the
 * encrypted database. New files take the newest key that is not retired; when there is none, the
 * files are readable. Files with a retired key are encrypted again with the current one.
 */
export const FILES_SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS attachment (
     id        TEXT PRIMARY KEY,
     txn_id    TEXT NOT NULL REFERENCES txn(id) ON DELETE CASCADE,
     file_path TEXT NOT NULL,
     sha256    TEXT NOT NULL,
     name      TEXT NOT NULL,
     size      INTEGER NOT NULL,
     created   TEXT NOT NULL
   )`,
  "CREATE INDEX IF NOT EXISTS attachment_txn ON attachment(txn_id)",
  `CREATE TABLE IF NOT EXISTS file_key (
     id      TEXT PRIMARY KEY,
     key     TEXT NOT NULL,
     created TEXT NOT NULL,
     retired INTEGER NOT NULL DEFAULT 0
   )`,
  // Not synced: files in the cloud that nothing refers to any more, and since when.
  `CREATE TABLE IF NOT EXISTS file_orphan (
     name  TEXT PRIMARY KEY,
     since TEXT NOT NULL
   )`,
];

export interface Attachment {
  id: string;
  txnId: string;
  /** Relative to the database folder, e.g. bills/2026/receipt-….jpg. */
  filePath: string;
  sha256: string;
  name: string;
  size: number;
}

export interface FileRef { path: string; sha256: string }

export async function addAttachment(db: Db, a: Omit<Attachment, "id">): Promise<string> {
  const id = newId();
  await db.execute(
    "INSERT INTO attachment (id, txn_id, file_path, sha256, name, size, created) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [id, a.txnId, a.filePath, a.sha256, a.name, a.size, new Date().toISOString()]);
  return id;
}

export const deleteAttachment = (db: Db, id: string): Promise<void> => db.execute("DELETE FROM attachment WHERE id = ?", [id]);

/** Files of one account's transactions (or of all), by transaction, oldest first. */
export async function listAttachments(db: Db, accountId?: string): Promise<Map<string, Attachment[]>> {
  const rows = await db.select<{ id: string; txn_id: string; file_path: string; sha256: string; name: string; size: number }>(
    `SELECT a.id, a.txn_id, a.file_path, a.sha256, a.name, a.size FROM attachment a
      ${accountId ? "JOIN txn t ON t.id = a.txn_id WHERE t.account_id = ?" : ""} ORDER BY a.created, a.id`,
    accountId ? [accountId] : []);
  const out = new Map<string, Attachment[]>();
  for (const r of rows) {
    const a = { id: r.id, txnId: r.txn_id, filePath: r.file_path, sha256: r.sha256, name: r.name, size: r.size };
    out.set(r.txn_id, [...(out.get(r.txn_id) ?? []), a]);
  }
  return out;
}

/** Those of `paths` that nothing in the database refers to. */
export async function unusedFiles(db: Db, paths: readonly string[]): Promise<string[]> {
  const rows = await db.select<{ path: string }>("SELECT file_path AS path FROM attachment UNION SELECT file_path FROM inbox_bill");
  const used = new Set(rows.map((r) => r.path));
  return paths.filter((p) => !used.has(p));
}

/** Every file the database refers to, once. A PDF with several slips is one file (sha256, sha256#2…). */
export async function listFileRefs(db: Db): Promise<FileRef[]> {
  const rows = await db.select<{ path: string; sha256: string }>(
    `SELECT file_path AS path, sha256 FROM attachment
     UNION SELECT file_path, file_sha256 FROM inbox_bill WHERE file_path IS NOT NULL AND file_sha256 IS NOT NULL`);
  const byPath = new Map<string, FileRef>();
  for (const r of rows) byPath.set(r.path, { path: r.path, sha256: r.sha256.replace(/#\d+$/, "") });
  return [...byPath.values()].filter((r) => /^[0-9a-f]{64}$/.test(r.sha256));
}

/**
 * Notes which cloud files nothing refers to, and returns those that have been so for `days`: the
 * others may still be waiting for a device that has not synced for a while.
 */
export async function expiredOrphans(db: Db, unreferenced: readonly string[], days = 30, now = new Date()): Promise<string[]> {
  const known = await db.select<{ name: string; since: string }>("SELECT name, since FROM file_orphan");
  const names = new Set(unreferenced);
  const stmts: Statement[] = [];
  const run = (sql: string, params: SqlValue[]) => stmts.push({ sql, params });
  for (const k of known) if (!names.has(k.name)) run("DELETE FROM file_orphan WHERE name = ?", [k.name]);
  const before = new Set(known.map((k) => k.name));
  for (const n of names) if (!before.has(n)) run("INSERT OR IGNORE INTO file_orphan (name, since) VALUES (?, ?)", [n, now.toISOString()]);
  if (stmts.length) await db.batch(stmts);
  const limit = new Date(now.getTime() - days * 24 * 3600 * 1000).toISOString();
  return known.filter((k) => names.has(k.name) && k.since <= limit).map((k) => k.name);
}
