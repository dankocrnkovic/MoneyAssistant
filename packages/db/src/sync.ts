import type { Db, SqlValue, Statement } from "./driver.ts";

/**
 * Sync between copies of one database (desktop, phone) through a shared folder in the user's
 * own cloud (docs/07-android.md, chapter 3).
 *
 * - Every copy (replica) keeps its own SQLite file. Triggers record which rows changed in
 *   sync_row, with a hybrid-logical-clock time (hlc) and a local sequence number (seq).
 * - Export writes the current state of the rows changed since the last export into a new,
 *   never-changing file in the replica's own folder: replicas/<replica>/<from>-<to>.jsonl.
 * - Import reads the other replicas' files and applies each row when it is newer than the local
 *   version (last writer wins, ties broken by replica id). The check is part of every statement,
 *   so a local edit made while importing is never overwritten by an older one.
 * - A transaction with its split lines (and a recurring item with its lines) travels and is
 *   applied as one unit, so two edits of the same split never mix lines.
 * - A new device starts from a snapshot (VACUUM INTO) and then reads only what came after it.
 */

interface SyncTable {
  /** Primary key columns. */
  pk: readonly string[];
  /** Child tables that are sent and applied together with the row (pk must be a single column). */
  children?: readonly { table: string; fk: string }[];
}

/** Tables kept in sync; everything except the sync_* bookkeeping. */
export const SYNC_TABLES: Readonly<Record<string, SyncTable>> = {
  account: { pk: ["id"] },
  category: { pk: ["id"] },
  payee: { pk: ["id"] },
  recurring: { pk: ["id"], children: [{ table: "recurring_split", fk: "recurring_id" }] },
  recurring_instance: { pk: ["recurring_id", "instance"] },
  txn: {
    pk: ["id"],
    children: [{ table: "txn_split", fk: "transaction_id" }, { table: "security_trade", fk: "transaction_id" }],
  },
  security: { pk: ["id"] },
  security_price: { pk: ["security_id", "date"] },
  budget: { pk: ["id"] },
  budget_group: { pk: ["id"] },
  budget_item: { pk: ["id"] },
  setting: { pk: ["key"] },
  holding: { pk: ["id"] },
  holding_txn: { pk: ["id"] },
  holding_price: { pk: ["holding_id", "date"] },
  bill_rule: { pk: ["id"] },
  inbox_bill: { pk: ["id"] },
};

const q = (name: string) => `"${name}"`;
const NOW_MS = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";
const TICK = `UPDATE sync_meta SET hlc = max(hlc + 1, ${NOW_MS}), seq = seq + 1;`;
const pkJson = (prefix: "NEW" | "OLD", cols: readonly string[]) => `json_array(${cols.map((c) => `${prefix}.${q(c)}`).join(", ")})`;

/** Records a change of `tbl`/`pkExpr` in sync_row with the clock just advanced by TICK. */
function mark(tbl: string, pkExpr: string, deletedExpr: string, extraWhere = ""): string {
  return `INSERT INTO sync_row (tbl, pk, hlc, replica, deleted, seq)
      SELECT '${tbl}', ${pkExpr}, hlc, replica_id, ${deletedExpr}, seq FROM sync_meta WHERE true${extraWhere}
      ON CONFLICT (tbl, pk) DO UPDATE SET hlc = excluded.hlc, replica = excluded.replica,
        deleted = excluded.deleted, seq = excluded.seq;`;
}

function trigger(name: string, event: "INSERT" | "UPDATE" | "DELETE", table: string, body: string[]): string {
  return `CREATE TRIGGER IF NOT EXISTS ${name} AFTER ${event} ON ${q(table)}
    WHEN (SELECT applying FROM sync_meta) = 0
    BEGIN
      ${TICK}
      ${body.join("\n      ")}
    END`;
}

/** Triggers that record every change of the synced tables (one statement each). */
export function syncTriggers(): string[] {
  const out: string[] = [];
  for (const [t, def] of Object.entries(SYNC_TABLES)) {
    const changed = `${pkJson("OLD", def.pk)} IS NOT ${pkJson("NEW", def.pk)}`;
    out.push(trigger(`sync_${t}_ins`, "INSERT", t, [mark(t, pkJson("NEW", def.pk), "0")]));
    out.push(trigger(`sync_${t}_upd`, "UPDATE", t, [
      mark(t, pkJson("NEW", def.pk), "0"),
      mark(t, pkJson("OLD", def.pk), "1", ` AND ${changed}`),
    ]));
    out.push(trigger(`sync_${t}_del`, "DELETE", t, [mark(t, pkJson("OLD", def.pk), "1")]));
    for (const c of def.children ?? []) {
      // A changed line marks its parent; the parent counts as deleted when it no longer exists.
      const root = (p: "NEW" | "OLD") => `json_array(${p}.${q(c.fk)})`;
      const gone = (p: "NEW" | "OLD") => `NOT EXISTS (SELECT 1 FROM ${q(t)} WHERE ${q(def.pk[0])} = ${p}.${q(c.fk)})`;
      out.push(trigger(`sync_${c.table}_ins`, "INSERT", c.table, [mark(t, root("NEW"), gone("NEW"))]));
      out.push(trigger(`sync_${c.table}_upd`, "UPDATE", c.table, [
        mark(t, root("NEW"), gone("NEW")),
        mark(t, root("OLD"), gone("OLD"), ` AND OLD.${q(c.fk)} IS NOT NEW.${q(c.fk)}`),
      ]));
      out.push(trigger(`sync_${c.table}_del`, "DELETE", c.table, [mark(t, root("OLD"), gone("OLD"))]));
    }
  }
  return out;
}

/** Migration v5: sync bookkeeping and the triggers. */
export function syncSchema(): string[] {
  return [
    `CREATE TABLE IF NOT EXISTS sync_meta (
       id           INTEGER PRIMARY KEY CHECK (id = 1),
       group_id     TEXT,
       replica_id   TEXT NOT NULL,
       device_id    TEXT,
       hlc          INTEGER NOT NULL DEFAULT 0,
       seq          INTEGER NOT NULL DEFAULT 0,
       exported_seq INTEGER NOT NULL DEFAULT 0,
       first_seq    INTEGER NOT NULL DEFAULT 1,
       applying     INTEGER NOT NULL DEFAULT 0,
       snapshot_at  TEXT
     )`,
    "INSERT OR IGNORE INTO sync_meta (id, replica_id) VALUES (1, lower(hex(randomblob(16))))",
    `CREATE TABLE IF NOT EXISTS sync_row (
       tbl     TEXT NOT NULL,
       pk      TEXT NOT NULL,
       hlc     INTEGER NOT NULL,
       replica TEXT NOT NULL,
       deleted INTEGER NOT NULL DEFAULT 0,
       seq     INTEGER NOT NULL DEFAULT 0,
       PRIMARY KEY (tbl, pk)
     ) WITHOUT ROWID`,
    "CREATE INDEX IF NOT EXISTS sync_row_seq ON sync_row(seq) WHERE seq > 0",
    `CREATE TABLE IF NOT EXISTS sync_peer (
       replica   TEXT PRIMARY KEY,
       applied   INTEGER NOT NULL,
       synced_at TEXT
     )`,
    `CREATE TABLE IF NOT EXISTS sync_conflict (
       id             INTEGER PRIMARY KEY,
       at             TEXT NOT NULL,
       tbl            TEXT NOT NULL,
       pk             TEXT NOT NULL,
       local_hlc      INTEGER,
       remote_hlc     INTEGER,
       remote_replica TEXT,
       remote_json    TEXT,
       error          TEXT
     )`,
    ...syncTriggers(),
  ];
}

// ---------------------------------------------------------------------------------------------
// State

export interface SyncMeta {
  groupId: string | null;
  replicaId: string;
  deviceId: string | null;
  hlc: number;
  seq: number;
  exportedSeq: number;
  firstSeq: number;
  snapshotAt: string | null;
}

export async function getSyncMeta(db: Db): Promise<SyncMeta> {
  const [m] = await db.select<{
    group_id: string | null; replica_id: string; device_id: string | null; hlc: number; seq: number;
    exported_seq: number; first_seq: number; snapshot_at: string | null;
  }>("SELECT group_id, replica_id, device_id, hlc, seq, exported_seq, first_seq, snapshot_at FROM sync_meta");
  if (!m) throw new Error("Baza nema podatke za sinkronizaciju.");
  return {
    groupId: m.group_id, replicaId: m.replica_id, deviceId: m.device_id, hlc: m.hlc, seq: m.seq,
    exportedSeq: m.exported_seq, firstSeq: m.first_seq, snapshotAt: m.snapshot_at,
  };
}

export interface SyncStatus extends SyncMeta {
  /** Changes not yet written to the folder. */
  pending: number;
  conflicts: number;
  peers: { replica: string; applied: number; syncedAt: string | null }[];
}

export async function getSyncStatus(db: Db): Promise<SyncStatus> {
  const meta = await getSyncMeta(db);
  const [{ n }] = await db.select<{ n: number }>("SELECT count(*) AS n FROM sync_row WHERE seq > ?", [meta.exportedSeq]);
  const [{ c }] = await db.select<{ c: number }>("SELECT count(*) AS c FROM sync_conflict");
  const peers = await db.select<{ replica: string; applied: number; synced_at: string | null }>(
    "SELECT replica, applied, synced_at FROM sync_peer ORDER BY synced_at DESC");
  return { ...meta, pending: n, conflicts: c, peers: peers.map((p) => ({ replica: p.replica, applied: p.applied, syncedAt: p.synced_at })) };
}

// ---------------------------------------------------------------------------------------------
// The shared folder

/**
 * The shared folder: a plain folder on disk (synced by OneDrive or Google Drive) on the desktop,
 * the cloud API on a phone. Paths use "/" and are relative to the folder.
 */
export interface SyncStore {
  /** Names of the files and folders in `dir` ("" for the top); empty when it does not exist. */
  list(dir: string): Promise<string[]>;
  readText(path: string): Promise<string | null>;
  /** Writes the whole file at once (never a half-written file), creating folders as needed. */
  writeText(path: string, text: string): Promise<void>;
  remove(path: string): Promise<void>;
  /** Copies a local file (a snapshot) into the folder. */
  putFile(path: string, localPath: string): Promise<void>;
  /** Copies a file from the folder to a local path. */
  getFile(path: string, localPath: string): Promise<void>;
}

interface GroupInfo { group: string; created: string }
interface ReplicaInfo { replica: string; name: string; schema: number; firstSeq: number; updated: string }
interface PackageHeader { v: number; replica: string; from: number; to: number; created: string }
export interface SnapshotInfo {
  name: string;
  replica: string;
  group: string;
  /** The snapshot's own replica: everything up to this sequence number is in it. */
  seq: number;
  /** Other replicas: applied up to these numbers. */
  peers: Record<string, number>;
  schema: number;
  created: string;
}
interface Entry {
  t: string;
  k: SqlValue[];
  h: number;
  r: string;
  d: 0 | 1;
  row?: Record<string, SqlValue>;
  ch?: Record<string, Record<string, SqlValue>[]>;
}

/** Errors the app explains to the user; `code` tells which. */
export class SyncError extends Error {
  // A plain field, not a constructor parameter property: scripts run this file with Node's
  // type stripping (pnpm demo:db), which has no parameter properties.
  readonly code: "other-group" | "no-snapshot";
  constructor(code: "other-group" | "no-snapshot", message: string) {
    super(message);
    this.code = code;
  }
}

const PACKAGE = /^(\d{12})-(\d{12})\.jsonl$/;
const pad = (n: number) => String(n).padStart(12, "0");
const nowIso = () => new Date().toISOString();

async function readJson<T>(store: SyncStore, path: string): Promise<T | null> {
  const text = await store.readText(path);
  if (text === null) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

async function schemaVersion(db: Db): Promise<number> {
  return (await db.select<{ user_version: number }>("PRAGMA user_version"))[0].user_version;
}

async function packages(store: SyncStore, replica: string): Promise<{ name: string; from: number; to: number }[]> {
  return (await store.list(`replicas/${replica}`))
    .map((name) => {
      const m = PACKAGE.exec(name);
      return m ? { name, from: Number(m[1]), to: Number(m[2]) } : null;
    })
    .filter((p): p is { name: string; from: number; to: number } => p !== null)
    .sort((a, b) => a.from - b.from || a.to - b.to);
}

const randomId = () => globalThis.crypto.randomUUID().replace(/-/g, "");

/**
 * This database continues as a new replica (a copy taken to another device, a snapshot just
 * downloaded): it gets its own id, and what the old replica wrote counts as already applied.
 */
export async function becomeNewReplica(db: Db, deviceId: string): Promise<void> {
  const meta = await getSyncMeta(db);
  await db.batch([
    {
      sql: `INSERT INTO sync_peer (replica, applied, synced_at) VALUES (?, ?, NULL)
            ON CONFLICT (replica) DO UPDATE SET applied = max(applied, excluded.applied)`,
      params: [meta.replicaId, meta.exportedSeq],
    },
    {
      sql: "UPDATE sync_meta SET replica_id = ?, device_id = ?, first_seq = seq + 1, exported_seq = seq, snapshot_at = NULL",
      params: [randomId(), deviceId],
    },
  ]);
}

/**
 * Joins the folder (creating the group when the folder is new) and writes this replica's info.
 * Returns true when the folder was new: the caller then writes the first snapshot.
 */
export async function connectReplica(db: Db, store: SyncStore, device: { id: string; name: string }): Promise<boolean> {
  let meta = await getSyncMeta(db);
  const group = await readJson<GroupInfo>(store, "group.json");
  let created = false;
  if (!group) {
    if (!meta.groupId) {
      // Everything in the database so far is in the first snapshot, not in packages.
      await db.execute(
        "UPDATE sync_meta SET group_id = ?, device_id = ?, exported_seq = seq, first_seq = seq + 1",
        [randomId(), device.id]);
      meta = await getSyncMeta(db);
    }
    await store.writeText("group.json", JSON.stringify({ group: meta.groupId ?? "", created: nowIso() } satisfies GroupInfo));
    created = true;
  } else if (group.group !== meta.groupId) {
    throw new SyncError("other-group", "U ovoj mapi sinkronizira se druga baza.");
  } else if (meta.deviceId !== device.id) {
    // A copy of the database on another device (or from another computer).
    await becomeNewReplica(db, device.id);
  } else {
    const own = await packages(store, meta.replicaId);
    const maxTo = own.length ? own[own.length - 1].to : 0;
    if (maxTo > meta.seq) {
      // The folder knows changes this file never made: an older copy (restored backup).
      await becomeNewReplica(db, device.id);
    } else if (maxTo > meta.exportedSeq) {
      // The last export was written but not recorded (the app closed in between).
      await db.execute("UPDATE sync_meta SET exported_seq = ? WHERE exported_seq < ?", [maxTo, maxTo]);
    }
  }
  meta = await getSyncMeta(db);
  const info: ReplicaInfo = {
    replica: meta.replicaId, name: device.name, schema: await schemaVersion(db), firstSeq: meta.firstSeq, updated: nowIso(),
  };
  await store.writeText(`replicas/${meta.replicaId}/info.json`, JSON.stringify(info));
  return created;
}

// ---------------------------------------------------------------------------------------------
// Export

const pkWhere = (cols: readonly string[]) => cols.map((c) => `${q(c)} = ?`).join(" AND ");

/** Writes the rows changed since the last export into a new package. Returns how many. */
export async function exportChanges(db: Db, store: SyncStore): Promise<number> {
  const meta = await getSyncMeta(db);
  const rows = await db.select<{ tbl: string; pk: string; hlc: number; replica: string; deleted: number; seq: number }>(
    "SELECT tbl, pk, hlc, replica, deleted, seq FROM sync_row WHERE seq > ? ORDER BY seq", [meta.exportedSeq]);
  if (!rows.length) return 0;
  const to = rows[rows.length - 1].seq;
  const lines: string[] = [];
  const header: PackageHeader = { v: await schemaVersion(db), replica: meta.replicaId, from: meta.exportedSeq + 1, to, created: nowIso() };
  lines.push(JSON.stringify(header));
  for (const r of rows) {
    const def = SYNC_TABLES[r.tbl];
    if (!def) continue;
    const k = JSON.parse(r.pk) as SqlValue[];
    const e: Entry = { t: r.tbl, k, h: r.hlc, r: r.replica, d: r.deleted ? 1 : 0 };
    if (!r.deleted) {
      const [row] = await db.select<Record<string, SqlValue>>(`SELECT * FROM ${q(r.tbl)} WHERE ${pkWhere(def.pk)}`, k);
      if (!row) {
        e.d = 1;
      } else {
        e.row = row;
        for (const c of def.children ?? []) {
          (e.ch ??= {})[c.table] = await db.select<Record<string, SqlValue>>(
            `SELECT * FROM ${q(c.table)} WHERE ${q(c.fk)} = ?`, [k[0]]);
        }
      }
    }
    lines.push(JSON.stringify(e));
  }
  await store.writeText(`replicas/${meta.replicaId}/${pad(header.from)}-${pad(to)}.jsonl`, lines.join("\n") + "\n");
  await db.execute("UPDATE sync_meta SET exported_seq = ? WHERE exported_seq < ?", [to, to]);
  return rows.length;
}

// ---------------------------------------------------------------------------------------------
// Import

const columnCache = new WeakMap<Db, Map<string, Set<string>>>();

async function columns(db: Db, table: string): Promise<Set<string>> {
  let byTable = columnCache.get(db);
  if (!byTable) columnCache.set(db, (byTable = new Map()));
  let cols = byTable.get(table);
  if (!cols) {
    cols = new Set((await db.select<{ name: string }>(`SELECT name FROM pragma_table_info('${table}')`)).map((c) => c.name));
    byTable.set(table, cols);
  }
  return cols;
}

/** Statements that apply one entry, each guarded so it only runs when the entry is newer. */
async function entryStatements(db: Db, e: Entry): Promise<Statement[]> {
  const def = SYNC_TABLES[e.t];
  if (!def || !Array.isArray(e.k) || e.k.length !== def.pk.length) return [];
  const pkArr = `json_array(${e.k.map(() => "?").join(", ")})`;
  const guard = `NOT EXISTS (SELECT 1 FROM sync_row WHERE tbl = ? AND pk = ${pkArr} AND (hlc > ? OR (hlc = ? AND replica >= ?)))`;
  const gp: SqlValue[] = [e.t, ...e.k, e.h, e.h, e.r];
  const stmts: Statement[] = [];

  // The local version is newer: keep it, and keep the other one for the conflict list.
  stmts.push({
    sql: `INSERT INTO sync_conflict (at, tbl, pk, local_hlc, remote_hlc, remote_replica, remote_json)
          SELECT ?, tbl, pk, hlc, ?, ?, ? FROM sync_row
           WHERE tbl = ? AND pk = ${pkArr} AND (hlc > ? OR (hlc = ? AND replica > ?))`,
    params: [nowIso(), e.h, e.r, JSON.stringify(e), e.t, ...e.k, e.h, e.h, e.r],
  });

  const insert = async (table: string, row: Record<string, SqlValue>, conflict: readonly string[] | null) => {
    const local = await columns(db, table);
    const cols = Object.keys(row).filter((c) => local.has(c));
    const set = cols.filter((c) => !conflict?.includes(c));
    const upsert = conflict
      ? ` ON CONFLICT (${conflict.map(q).join(", ")}) DO ${set.length ? `UPDATE SET ${set.map((c) => `${q(c)} = excluded.${q(c)}`).join(", ")}` : "NOTHING"}`
      : "";
    stmts.push({
      sql: `INSERT INTO ${q(table)} (${cols.map(q).join(", ")}) SELECT ${cols.map(() => "?").join(", ")} WHERE ${guard}${upsert}`,
      params: [...cols.map((c) => row[c] ?? null), ...gp],
    });
  };

  for (const c of def.children ?? []) {
    stmts.push({ sql: `DELETE FROM ${q(c.table)} WHERE ${q(c.fk)} = ? AND ${guard}`, params: [e.k[0], ...gp] });
  }
  if (e.d || !e.row) {
    stmts.push({ sql: `DELETE FROM ${q(e.t)} WHERE ${pkWhere(def.pk)} AND ${guard}`, params: [...e.k, ...gp] });
  } else {
    await insert(e.t, e.row, def.pk);
    for (const c of def.children ?? []) {
      for (const row of e.ch?.[c.table] ?? []) await insert(c.table, row, null);
    }
  }
  // Last, because every statement above checks the old version.
  stmts.push({
    sql: `INSERT INTO sync_row (tbl, pk, hlc, replica, deleted, seq) SELECT ?, ${pkArr}, ?, ?, ?, 0 WHERE ${guard}
          ON CONFLICT (tbl, pk) DO UPDATE SET hlc = excluded.hlc, replica = excluded.replica,
            deleted = excluded.deleted, seq = 0`,
    params: [e.t, ...e.k, e.h, e.r, e.d ? 1 : 0, ...gp],
  });
  return stmts;
}

/**
 * Statements that clear references to rows that no longer exist (a payee deleted on one device
 * while another used it): the reference becomes empty, or a row that cannot be without it goes.
 * They run as ordinary changes, so the fix reaches the other devices too.
 */
async function repairStatements(db: Db): Promise<Statement[]> {
  const tables = [...Object.keys(SYNC_TABLES), ...Object.values(SYNC_TABLES).flatMap((d) => d.children?.map((c) => c.table) ?? [])];
  const out: Statement[] = [];
  for (const t of tables) {
    const info = await db.select<{ name: string; notnull: number }>(`SELECT name, "notnull" FROM pragma_table_info('${t}')`);
    const fks = await db.select<{ table: string; from: string; to: string | null }>(
      `SELECT "table", "from", "to" FROM pragma_foreign_key_list('${t}')`);
    for (const fk of fks) {
      const parentPk = SYNC_TABLES[fk.table]?.pk[0] ?? "id";
      const target = fk.to ?? parentPk;
      const missing = `${q(fk.from)} IS NOT NULL AND ${q(fk.from)} NOT IN (SELECT ${q(target)} FROM ${q(fk.table)})`;
      const required = info.find((c) => c.name === fk.from)?.notnull;
      out.push({ sql: required ? `DELETE FROM ${q(t)} WHERE ${missing}` : `UPDATE ${q(t)} SET ${q(fk.from)} = NULL WHERE ${missing}` });
    }
  }
  return out;
}

const APPLY_START: Statement[] = [{ sql: "UPDATE sync_meta SET applying = 1" }, { sql: "PRAGMA defer_foreign_keys = ON" }];
const APPLY_END: Statement = { sql: "UPDATE sync_meta SET applying = 0" };

/** Applies the entries of one package and moves the replica's cursor, in one transaction if possible. */
async function applyPackage(db: Db, header: PackageHeader, entries: Entry[]): Promise<{ failed: number }> {
  const maxH = entries.reduce((m, e) => Math.max(m, Number(e.h) || 0), 0);
  const tail: Statement[] = [
    { sql: "UPDATE sync_meta SET hlc = max(hlc, ?)", params: [maxH] },
    {
      sql: `INSERT INTO sync_peer (replica, applied, synced_at) VALUES (?, ?, ?)
            ON CONFLICT (replica) DO UPDATE SET applied = max(applied, excluded.applied), synced_at = excluded.synced_at`,
      params: [header.replica, header.to, nowIso()],
    },
  ];
  const body: Statement[] = [];
  for (const e of entries) body.push(...await entryStatements(db, e));
  try {
    await db.batch([...APPLY_START, ...body, ...tail, APPLY_END]);
    return { failed: 0 };
  } catch {
    // Usually a reference to a row deleted elsewhere: apply, then clear such references.
  }
  const repair = await repairStatements(db);
  try {
    await db.batch([...APPLY_START, ...body, APPLY_END, ...repair, ...tail]);
    return { failed: 0 };
  } catch {
    // Still failing (e.g. a unique value taken locally): one entry at a time, skipping the bad ones.
  }
  let failed = 0;
  for (const e of entries) {
    const stmts = await entryStatements(db, e);
    try {
      await db.batch([...APPLY_START, ...stmts, APPLY_END, ...repair]);
    } catch (err) {
      failed++;
      await db.execute(
        "INSERT INTO sync_conflict (at, tbl, pk, remote_hlc, remote_replica, remote_json, error) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [nowIso(), String(e.t), JSON.stringify(e.k), e.h, e.r, JSON.stringify(e), err instanceof Error ? err.message : String(err)]);
    }
  }
  await db.batch(tail);
  return { failed };
}

export interface ImportResult {
  /** Packages applied. */
  packages: number;
  /** Entries in them (applied or older than the local version). */
  entries: number;
  /** Entries that could not be applied (kept in the conflict list). */
  failed: number;
  /** Replicas whose missing packages were already removed: this copy must start again from a snapshot. */
  behind: string[];
  /** Packages from a newer app version were left for later. */
  newerSchema: boolean;
}

/** Reads and applies the other replicas' new packages. */
export async function importChanges(db: Db, store: SyncStore): Promise<ImportResult> {
  const meta = await getSyncMeta(db);
  const schema = await schemaVersion(db);
  const cursors = new Map((await db.select<{ replica: string; applied: number }>("SELECT replica, applied FROM sync_peer"))
    .map((p) => [p.replica, p.applied]));
  const result: ImportResult = { packages: 0, entries: 0, failed: 0, behind: [], newerSchema: false };
  for (const replica of await store.list("replicas")) {
    if (replica === meta.replicaId || !/^[0-9a-f]{32}$/.test(replica)) continue;
    const info = await readJson<ReplicaInfo>(store, `replicas/${replica}/info.json`);
    if (!info) continue;
    let cursor = cursors.get(replica) ?? info.firstSeq - 1;
    for (const p of await packages(store, replica)) {
      if (p.to <= cursor) continue;
      if (p.from > cursor + 1) {
        result.behind.push(replica);
        break;
      }
      const text = await store.readText(`replicas/${replica}/${p.name}`);
      if (text === null) break;
      const [first, ...rest] = text.split("\n").filter((l) => l.trim());
      const header = JSON.parse(first) as PackageHeader;
      if (header.v > schema) {
        result.newerSchema = true;
        break;
      }
      const entries = rest.map((l) => JSON.parse(l) as Entry);
      const { failed } = await applyPackage(db, { ...header, replica, to: p.to }, entries);
      result.packages++;
      result.entries += entries.length;
      result.failed += failed;
      cursor = p.to;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// Snapshots

const SNAPSHOT = /^(\d{8}-\d{6})-([0-9a-f]{32})\.json$/;

export async function listSnapshots(store: SyncStore): Promise<SnapshotInfo[]> {
  const out: SnapshotInfo[] = [];
  for (const name of await store.list("snapshots")) {
    if (!SNAPSHOT.test(name)) continue;
    const info = await readJson<Omit<SnapshotInfo, "name">>(store, `snapshots/${name}`);
    if (info) out.push({ ...info, name: name.replace(/\.json$/, "") });
  }
  return out.sort((a, b) => b.name.localeCompare(a.name));
}

/** How many snapshots stay in the folder; packages they all cover are removed. */
const KEEP_SNAPSHOTS = 3;

/**
 * Writes a snapshot of the database (export first, so it holds everything exported) and tidies
 * the folder: older snapshots go, and so do this replica's packages the oldest kept one covers.
 * `tempPath` is a local file that does not exist yet.
 */
export async function writeSnapshot(db: Db, store: SyncStore, tempPath: string, now = new Date()): Promise<SnapshotInfo> {
  await exportChanges(db, store);
  const meta = await getSyncMeta(db);
  const peers = Object.fromEntries((await db.select<{ replica: string; applied: number }>("SELECT replica, applied FROM sync_peer"))
    .map((p) => [p.replica, p.applied]));
  await db.execute(`VACUUM INTO '${tempPath.replace(/'/g, "''")}'`);
  const stamp = now.toISOString().slice(0, 19).replace(/-|:/g, "").replace("T", "-");
  const name = `${stamp}-${meta.replicaId}`;
  const info: SnapshotInfo = {
    name, replica: meta.replicaId, group: meta.groupId ?? "", seq: meta.exportedSeq, peers,
    schema: await schemaVersion(db), created: now.toISOString(),
  };
  await store.putFile(`snapshots/${name}.db`, tempPath);
  await store.writeText(`snapshots/${name}.json`, JSON.stringify({
    replica: info.replica, group: info.group, seq: info.seq, peers: info.peers, schema: info.schema, created: info.created,
  }));
  await db.execute("UPDATE sync_meta SET snapshot_at = ?", [now.toISOString()]);

  const all = await listSnapshots(store);
  for (const old of all.slice(KEEP_SNAPSHOTS)) {
    await store.remove(`snapshots/${old.name}.json`);
    await store.remove(`snapshots/${old.name}.db`);
  }
  const kept = all.slice(0, KEEP_SNAPSHOTS);
  const oldest = kept[kept.length - 1];
  const covered = oldest.replica === meta.replicaId ? oldest.seq : oldest.peers[meta.replicaId] ?? 0;
  for (const p of await packages(store, meta.replicaId)) {
    if (p.to <= covered) await store.remove(`replicas/${meta.replicaId}/${p.name}`);
  }
  return info;
}

/** After a downloaded snapshot was opened (and migrated): continue it as this device's replica. */
export async function adoptSnapshot(db: Db, deviceId: string): Promise<void> {
  await becomeNewReplica(db, deviceId);
}

/** Forgets the conflict list. */
export async function clearSyncConflicts(db: Db): Promise<void> {
  await db.execute("DELETE FROM sync_conflict");
}

// ---------------------------------------------------------------------------------------------
// Ids that two devices make the same way

/**
 * Id of the transaction entered for one instance of a recurring item. Every device derives the
 * same id, so an instance entered automatically on two devices before they sync becomes one row.
 */
export async function recurringInstanceId(recurringId: string, instance: number, part: "txn" | "peer"): Promise<string> {
  const data = new TextEncoder().encode(`money-recurring:${recurringId}:${instance}:${part}`);
  const b = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", data)).slice(0, 16);
  b[6] = (b[6] & 0x0f) | 0x80; // UUID version 8 (custom)
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
