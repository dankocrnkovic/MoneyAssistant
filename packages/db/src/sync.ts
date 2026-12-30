import { FREE_SHA, mergeBillStatements, NOT_MERGED } from "./billMerge.ts";
import { isAutoRow } from "./changeMark.ts";
import { repairCategoryRoots } from "./categories.ts";
import type { Db, SqlValue, Statement } from "./driver.ts";

/**
 * Sync between copies of one database (desktop, phone) through a shared folder in the user's
 * own cloud.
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
 * - A bill that two devices read before syncing has a row from each: they become one (billMerge.ts).
 * - A new device starts from a snapshot (VACUUM INTO) and then reads only what came after it.
 * - With a password every file but group.json is sealed with a key
 *   made from it and its name ends in ".enc". Each copy remembers in sync_meta.folder_key how it
 *   last saw the folder. While the folder is still like that, this copy's own password (or none)
 *   decides, and the folder is converted; when another device changed it, nothing is written
 *   until the user enters the password or confirms that it was removed.
 * - group.json is readable, so anyone who can write to the folder can change it. A copy with a
 *   password therefore believes that the password was removed only when the folder also holds a
 *   note sealed with the old key (removalFile), which takes the password to write. Without it
 *   the copy reads nothing readable, and the user can only put the protection back or remove the
 *   password here too, by typing it.
 */

interface SyncTable {
  /** Primary key columns. */
  pk: readonly string[];
  /** Child tables that are sent and applied together with the row (pk must be a single column). */
  children?: readonly { table: string; fk: string }[];
  /** The migration that added the table to the sync, after the first one (v5). */
  since?: number;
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
  attachment: { pk: ["id"], since: 6 },
  file_key: { pk: ["id"], since: 6 },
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

/** Triggers that record every change of the tables synced since one migration (one statement each). */
export function syncTriggers(since?: number): string[] {
  const out: string[] = [];
  for (const [t, def] of Object.entries(SYNC_TABLES)) {
    if (def.since !== since) continue;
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

/**
 * Migration v6: how this copy last saw the folder and that key's salt. folder_key is "" for a
 * readable folder, a key's id for a protected one, and "past>next" while this copy converts it
 * (past: every form it may still hold files in, separated by commas).
 */
export async function syncFolderSchema(db: Db): Promise<string[]> {
  const have = (await db.select<{ name: string }>("SELECT name FROM pragma_table_info('sync_meta')")).map((c) => c.name);
  return [
    ["folder_key", "ALTER TABLE sync_meta ADD COLUMN folder_key TEXT NOT NULL DEFAULT ''"],
    ["folder_salt", "ALTER TABLE sync_meta ADD COLUMN folder_salt TEXT"],
  ].filter(([name]) => !have.includes(name)).map(([, sql]) => sql);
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
  /** The folder as this copy last saw it (see syncFolderSchema). */
  folderKey: string;
}

export async function getSyncMeta(db: Db): Promise<SyncMeta> {
  const [m] = await db.select<{
    group_id: string | null; replica_id: string; device_id: string | null; hlc: number; seq: number;
    exported_seq: number; first_seq: number; snapshot_at: string | null; folder_key: string;
  }>("SELECT group_id, replica_id, device_id, hlc, seq, exported_seq, first_seq, snapshot_at, folder_key FROM sync_meta");
  if (!m) throw new Error("Baza nema podatke za sinkronizaciju.");
  return {
    groupId: m.group_id, replicaId: m.replica_id, deviceId: m.device_id, hlc: m.hlc, seq: m.seq,
    exportedSeq: m.exported_seq, firstSeq: m.first_seq, snapshotAt: m.snapshot_at,
    folderKey: m.folder_key,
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
 * The shared folder: OneDrive or Google Drive reached directly, or on a computer also a plain
 * folder on disk that another program syncs. Paths use "/" and are relative to the folder.
 */
export interface SyncStore {
  /** Names of the files and folders in `dir` ("" for the top); empty when it does not exist. */
  list(dir: string): Promise<string[]>;
  /** With `key` (a key's id) the file is unsealed; null also when it was sealed with another key. */
  readText(path: string, key?: string): Promise<string | null>;
  /** Writes the whole file at once (never a half-written file), creating folders as needed. */
  writeText(path: string, text: string, key?: string): Promise<void>;
  remove(path: string): Promise<void>;
  /** Copies a local file (a snapshot) into the folder. */
  putFile(path: string, localPath: string): Promise<void>;
  /** Copies a file from the folder to a local path. */
  getFile(path: string, localPath: string): Promise<void>;
}

/** The password protection of the open database, as the app knows it: the sync key's id and its salt. */
export interface SyncProtection { syncKey: string; syncSalt: string }

/**
 * group.json. In a protected folder it names the key instead of the group: versions without
 * protection (up to 0.2.1) then stop, taking it for the folder of another database, instead of
 * writing readable files. The real group is in the sealed groupFile.
 */
interface GroupInfo { group: string; created: string; format?: number; key?: string; salt?: string }
const SEALED_GROUP = "encrypted";
const FORMAT = 2;
/**
 * The group in the readable group.json that lies in the app's folder in Google Drive, for whoever
 * opens that folder on disk (src-tauri/src/gdrive.rs). The app reaches it only directly, where it
 * would never see files written on disk. Versions that do not know this take it for another database.
 */
const DRIVE_GROUP = "google-drive";

export interface ReplicaInfo {
  replica: string; name: string; schema: number; firstSeq: number; updated: string;
  /** The app's version; missing before protection existed. */
  app?: string;
  /** Another device took it off the list then. The device's next sync writes this file anew, without this. */
  removed?: string;
}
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
  /** The one-time key of the snapshot's database, in a protected folder. */
  dbKey?: string;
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
  readonly code: SyncErrorCode;
  constructor(code: SyncErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
/**
 * password-needed: the folder is protected with a password this copy does not have (set or changed
 * on another device). password-removed: another device removed the password this copy still has,
 * and left the proof of it. folder-unprotected: the folder says it is readable, with no such proof
 * (a version up to 0.9.0 removed the password, or someone changed group.json).
 */
export type SyncErrorCode = "other-group" | "no-snapshot" | "password-needed" | "password-removed" | "folder-unprotected" | "drive-folder";

const otherGroup = () => new SyncError("other-group", "U ovoj mapi sinkronizira se druga baza.");

const SEALED = ".enc";
/** The name of a file in a folder protected with `key` ("" for a readable folder). */
const named = (path: string, key: string) => (key ? path + SEALED : path);
const read = (store: SyncStore, path: string, key: string) => store.readText(named(path, key), key || undefined);
const write = (store: SyncStore, path: string, text: string, key: string) => store.writeText(named(path, key), text, key || undefined);
/** Holds the real group of a protected folder. One per key, so a change of password never leaves none. */
const groupFile = (key: string) => `group-${key}.json`;
/**
 * The proof that the password with `key` was removed by a device that had it: sealed with that
 * key, like every file of the protected folder, and written before group.json says "readable".
 */
const removalFile = (key: string) => `removed-${key}.json`;
const REMOVAL = /^removed-[0-9a-f]{32}\.json\.enc$/;

const PACKAGE = /^(\d{12})-(\d{12})\.jsonl$/;
const REPLICA = /^[0-9a-f]{32}$/;
const pad = (n: number) => String(n).padStart(12, "0");
const nowIso = () => new Date().toISOString();

async function readJson<T>(store: SyncStore, path: string, key = ""): Promise<T | null> {
  const text = await read(store, path, key);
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

/** The names in a folder that belong to it as it is now (sealed or readable), without ".enc". */
async function listNamed(store: SyncStore, dir: string, key: string): Promise<string[]> {
  const names = await store.list(dir);
  return key ? names.filter((n) => n.endsWith(SEALED)).map((n) => n.slice(0, -SEALED.length)) : names;
}

async function packages(store: SyncStore, replica: string, key: string): Promise<{ name: string; from: number; to: number }[]> {
  return (await listNamed(store, `replicas/${replica}`, key))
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

async function readGroup(store: SyncStore): Promise<GroupInfo | null> {
  const text = await store.readText("group.json");
  if (text === null) return null;
  try {
    const g = JSON.parse(text) as GroupInfo;
    if (g.group === DRIVE_GROUP) throw new SyncError("drive-folder", "Ovu mapu aplikacija koristi izravno. Umjesto mape na disku odaberi prijavu u Google Drive.");
    if (typeof g.group === "string" && (g.group !== SEALED_GROUP || (g.format === FORMAT && g.key && g.salt))) return g;
  } catch (e) {
    if (e instanceof SyncError) throw e;
    // Below: a damaged file is not a new folder, where the whole database would be written.
  }
  throw new Error("Datoteka group.json u mapi za sinkronizaciju ne može se pročitati.");
}

/** How a folder is protected: null when it is readable or new. */
export async function folderProtection(store: SyncStore): Promise<SyncProtection | null> {
  const g = await readGroup(store);
  return g?.group === SEALED_GROUP ? { syncKey: g.key!, syncSalt: g.salt! } : null;
}

/**
 * What a folder holds, before this database syncs with it: nothing yet, this database, or another
 * one. "same" only when this copy synced there before: when the database was moved to this folder
 * from elsewhere, the changes in between are missing here, and this copy must start from a
 * snapshot like a new device. A protected folder does not say which database it holds; that comes
 * out when connecting.
 */
export async function folderState(db: Db, store: SyncStore): Promise<"empty" | "same" | "other"> {
  const g = await readGroup(store);
  if (!g) return "empty";
  const { groupId, replicaId } = await getSyncMeta(db);
  if (!groupId || (g.group !== SEALED_GROUP && g.group !== groupId)) return "other";
  return (await store.list("replicas")).includes(replicaId) ? "same" : "other";
}

async function realGroup(store: SyncStore, info: GroupInfo): Promise<string> {
  if (info.group !== SEALED_GROUP) return info.group;
  const sealed = await readJson<{ group: string }>(store, groupFile(info.key!), info.key!);
  if (!sealed) throw new Error("Mapa za sinkronizaciju još nije cijela preuzeta. Pokušaj ponovno za koju minutu.");
  return sealed.group;
}

/** Whether a folder, whose key the device now has, belongs to this database. */
export async function checkFolderGroup(db: Db, store: SyncStore): Promise<void> {
  const info = await readGroup(store);
  if (info && (await realGroup(store, info)) !== (await getSyncMeta(db)).groupId) throw otherGroup();
}

/** Names the group in the folder. In a protected one the sealed file comes first: group.json switches everyone over. */
async function writeGroup(store: SyncStore, group: string, protection: SyncProtection | null): Promise<void> {
  const created = nowIso();
  if (protection) {
    await write(store, groupFile(protection.syncKey), JSON.stringify({ group }), protection.syncKey);
  }
  await store.writeText("group.json", JSON.stringify((protection
    ? { group: SEALED_GROUP, format: FORMAT, key: protection.syncKey, salt: protection.syncSalt, created }
    : { group, created }) satisfies GroupInfo));
}

const setFolderKey = (db: Db, key: string, salt: string | null) =>
  db.execute("UPDATE sync_meta SET folder_key = ?, folder_salt = ?", [key, salt]);

/** The keys this copy last saw the folder protected with, from sync_meta.folder_key. */
const keysOf = (folderKey: string) => [...new Set(folderKey.split(/[>,]/).filter(Boolean))];

/** Whether a device that had one of `keys` left the proof that it removed this group's password. */
async function removalProven(store: SyncStore, keys: readonly string[], group: string | null): Promise<boolean> {
  for (const key of keys) {
    let proof: { group?: string; removed?: string } | null = null;
    try {
      proof = await readJson<{ group?: string; removed?: string }>(store, removalFile(key), key);
    } catch {
      // A file that does not open with the key is no proof. A folder that cannot be reached is
      // another matter: this read then fails too, and the run ends with that error.
      await store.readText("group.json");
    }
    // `removed` tells it from the sealed group file, which names the group too.
    if (proof && group && proof.group === group && typeof proof.removed === "string") return true;
  }
  return false;
}

/**
 * Rewrites one replica's files from the folder's previous forms (`from`) into the present one.
 * `plain`: also readable files left in a protected folder. Only for a copy that itself remembers
 * the folder as readable: in a folder that was protected, anyone with access to the cloud could
 * have put readable files there, and sealing them would pass them on as this group's own.
 */
async function convertReplica(store: SyncStore, replica: string, from: readonly string[], to: string, plain: boolean): Promise<void> {
  const unseal = async (path: string) => {
    for (const key of from) {
      const text = key ? await read(store, path, key) : null;
      if (text !== null) return text;
    }
    return null;
  };
  const dir = `replicas/${replica}`;
  const names = new Set(await store.list(dir));
  for (const name of names) {
    const sealed = name.endsWith(SEALED);
    const base = sealed ? name.slice(0, -SEALED.length) : name;
    if (base !== "info.json" && !PACKAGE.test(base)) continue;
    const path = `${dir}/${base}`;
    if (sealed && to) {
      if ((await read(store, path, to)) !== null) continue;
      const text = await unseal(path);
      if (text !== null) await write(store, path, text, to);
    } else if (sealed || (to && plain)) {
      if (!names.has(named(base, to))) {
        const text = sealed ? await unseal(path) : await read(store, path, "");
        if (text === null) continue;
        await write(store, path, text, to);
      }
      await store.remove(`${dir}/${name}`);
    }
  }
}

export interface Connection {
  /** The folder was new, or this device is converting it: the caller writes a snapshot. */
  snapshot: boolean;
  /** The folder's key, "" for a readable one. */
  key: string;
  /** What was read from the others before the folder was converted. */
  imported: ImportResult | null;
}

/**
 * Joins the folder (creating the group when the folder is new) and writes this replica's info.
 * When this database's password was set, changed or removed since the last time, converts the
 * folder; finishConversion ends that after the snapshot.
 */
export async function connectReplica(
  db: Db, store: SyncStore, device: { id: string; name: string; app?: string }, protection: SyncProtection | null = null,
): Promise<Connection> {
  let meta = await getSyncMeta(db);
  const key = protection?.syncKey ?? "";
  const salt = protection?.syncSalt ?? null;
  const group = await readGroup(store);
  let snapshot = false;
  let imported: ImportResult | null = null;
  if (!group) {
    if (!meta.groupId) {
      // Everything in the database so far is in the first snapshot, not in packages.
      await db.execute(
        "UPDATE sync_meta SET group_id = ?, device_id = ?, exported_seq = seq, first_seq = seq + 1",
        [randomId(), device.id]);
      meta = await getSyncMeta(db);
    }
    await writeGroup(store, meta.groupId ?? "", protection);
    await setFolderKey(db, key, salt);
    snapshot = true;
  } else {
    if (!meta.groupId) throw otherGroup();
    const now = group.group === SEALED_GROUP ? group.key! : "";
    const [past, converting] = meta.folderKey.split(">");
    const seen = past.split(",");
    if (now !== key && now !== converting && !seen.includes(now)) {
      if (now) throw new SyncError("password-needed", "Mapa za sinkronizaciju zaštićena je lozinkom postavljenom na drugom uređaju.");
      // The folder says it is readable. That is believed only with the proof from a device that had the key.
      throw (await removalProven(store, keysOf(meta.folderKey), meta.groupId))
        ? new SyncError("password-removed", "Na drugom uređaju uklonjena je lozinka.")
        : new SyncError("folder-unprotected", "Mapa za sinkronizaciju više nije označena kao zaštićena, a nema potvrde da je lozinka uklonjena.");
    }
    if ((await realGroup(store, group)) !== meta.groupId) throw otherGroup();
    // Readable files count only for a copy that remembers the folder as readable.
    const readable = seen.includes("");
    if (now !== key) {
      // The password changed here. What the others sent before is still in the old form; this
      // copy's own changes go out only in the new one.
      imported = await importChanges(db, store, now);
      if (!seen.includes(now)) seen.push(now);
      await setFolderKey(db, `${seen.join()}>${key}`, salt);
      // Removed: the other devices believe group.json only with this, which takes the key to write.
      if (now && !key) {
        await write(store, removalFile(now), JSON.stringify({ group: meta.groupId, replica: meta.replicaId, removed: nowIso() }), now);
      }
      await writeGroup(store, meta.groupId, protection);
      snapshot = true;
    } else if (converting === key) {
      snapshot = true; // interrupted: go through it again
    }
    if (snapshot) {
      for (const r of await store.list("replicas")) {
        if (REPLICA.test(r)) await convertReplica(store, r, seen, key, readable);
      }
    } else if (meta.folderKey !== key) {
      // The password came from another device: that one converted the folder, but may not have
      // seen this copy's last files.
      await convertReplica(store, meta.replicaId, seen, key, readable);
      await setFolderKey(db, key, salt);
    }
  }
  if (group && meta.deviceId !== device.id) {
    // A copy of the database on another device (or from another computer).
    await becomeNewReplica(db, device.id);
  } else if (group) {
    const own = await packages(store, meta.replicaId, key);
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
    ...(device.app ? { app: device.app } : {}),
  };
  await write(store, `replicas/${meta.replicaId}/info.json`, JSON.stringify(info), key);
  return { snapshot, key, imported };
}

/** Ends a conversion, after a snapshot in the folder's new form: the old snapshots and group files go. */
async function finishConversion(db: Db, store: SyncStore, protection: SyncProtection | null): Promise<void> {
  const key = protection?.syncKey ?? "";
  if (!(await getSyncMeta(db)).folderKey.includes(">")) return;
  const keep = new Set((await listSnapshots(store, key)).flatMap((s) => [named(`${s.name}.json`, key), `${s.name}.db`]));
  for (const name of await store.list("snapshots")) {
    if (/^\d{8}-\d{6}-[0-9a-f]{32}\.(db|json(\.enc)?)$/.test(name) && !keep.has(name)) await store.remove(`snapshots/${name}`);
  }
  for (const name of await store.list("")) {
    if (/^group-[0-9a-f]{32}\.json\.enc$/.test(name) && name !== named(groupFile(key), key)) await store.remove(name);
    // A folder protected again has no use for the proof that an earlier password was removed.
    if (key && REMOVAL.test(name)) await store.remove(name);
  }
  await setFolderKey(db, key, protection?.syncSalt ?? null);
}

const notProven = () => new SyncError("folder-unprotected", "Nema potvrde da je lozinka uklonjena na drugom uređaju.");

/**
 * The user keeps the password that another device removed: this copy takes the folder as the
 * readable one it now is, so the next run reads what the others wrote and protects it again.
 * Only with the proof of the removal. The app then gives the folder a new key (the password is
 * typed again), so that the same proof cannot be shown to this copy a second time.
 */
export async function keepPassword(db: Db, store: SyncStore): Promise<void> {
  if (!(await removalConfirmed(db, store))) throw notProven();
  await setFolderKey(db, "", null);
}

/** Whether the folder holds the proof that a device with this copy's key removed the password. */
export async function removalConfirmed(db: Db, store: SyncStore): Promise<boolean> {
  const meta = await getSyncMeta(db);
  return removalProven(store, keysOf(meta.folderKey), meta.groupId);
}

/**
 * The folder says it is readable without the proof that the password was removed: puts back the
 * note that it is protected with this copy's key. Nothing readable is read or sealed; the sealed
 * files are as they were.
 */
export async function restoreProtection(db: Db, store: SyncStore, protection: SyncProtection): Promise<void> {
  const meta = await getSyncMeta(db);
  if (!meta.groupId) throw otherGroup();
  const group = await readGroup(store);
  if (group?.group === SEALED_GROUP) return; // protected (again): the next run shows with what
  if (meta.folderKey !== protection.syncKey) throw new Error("Prvo dovrši promjenu lozinke na ovom uređaju.");
  if (group && group.group !== meta.groupId) throw otherGroup();
  // With the proof this is a real removal, and the user chooses between keeping and removing.
  if (await removalProven(store, keysOf(meta.folderKey), meta.groupId)) throw new SyncError("password-removed", "Na drugom uređaju uklonjena je lozinka.");
  await writeGroup(store, meta.groupId, protection);
  // A version up to 0.9.0 that removed the password also removed the sealed snapshots: the next
  // run writes one, for a device that has to start again from it.
  await db.execute("UPDATE sync_meta SET snapshot_at = NULL");
}

/** The other devices in the folder, last seen first, without those taken off the list. */
export async function listDevices(store: SyncStore, own: string, key = ""): Promise<ReplicaInfo[]> {
  const found: ReplicaInfo[] = [];
  for (const r of await store.list("replicas")) {
    if (r === own || !REPLICA.test(r)) continue;
    const info = await readJson<ReplicaInfo>(store, `replicas/${r}/info.json`, key);
    if (info && !info.removed) found.push(info);
  }
  return found.sort((a, b) => b.updated.localeCompare(a.updated));
}

/**
 * Takes a device that is no longer used off the list, on all devices. Its packages stay, because
 * another device may not have read them yet, and it can still sync: then it is back on the list.
 */
export async function removeDevice(store: SyncStore, replica: string, key = ""): Promise<void> {
  if (!REPLICA.test(replica)) return;
  const path = `replicas/${replica}/info.json`;
  const info = await readJson<ReplicaInfo>(store, path, key);
  if (info && !info.removed) await write(store, path, JSON.stringify({ ...info, removed: nowIso() } satisfies ReplicaInfo), key);
}

export interface SyncRunResult {
  exported: number;
  imported: ImportResult;
  /** The folder's key, "" for a readable one. */
  key: string;
}

/** One whole run: connects (converting the folder if needed), sends, receives and, now and then, writes a snapshot. */
export async function runSync(db: Db, store: SyncStore, o: {
  device: { id: string; name: string; app?: string };
  protection: SyncProtection | null;
  /** A local path for a snapshot; the file does not exist yet. */
  tempPath: () => Promise<string>;
  copy?: CopyDatabase;
  snapshotEveryMs: number;
}): Promise<SyncRunResult> {
  const { snapshot, key, imported: before } = await connectReplica(db, store, o.device, o.protection);
  const exported = await exportChanges(db, store, key);
  const imported = await importChanges(db, store, key);
  if (before) for (const n of ["packages", "entries", "failed"] as const) imported[n] += before[n];
  const { snapshotAt } = await getSyncMeta(db);
  const age = snapshotAt ? Date.now() - Date.parse(snapshotAt) : Infinity;
  if (snapshot || age > o.snapshotEveryMs) await writeSnapshot(db, store, await o.tempPath(), new Date(), { key, copy: o.copy });
  if (snapshot) await finishConversion(db, store, o.protection);
  return { exported, imported, key };
}

// ---------------------------------------------------------------------------------------------
// Export

const pkWhere = (cols: readonly string[]) => cols.map((c) => `${q(c)} = ?`).join(" AND ");

/** Writes the rows changed since the last export into a new package. Returns how many. */
export async function exportChanges(db: Db, store: SyncStore, key = ""): Promise<number> {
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
  await write(store, `replicas/${meta.replicaId}/${pad(header.from)}-${pad(to)}.jsonl`, lines.join("\n") + "\n", key);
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

/** Columns that say nothing about what the user entered: the order within a day, and ids of lines. */
const NOT_CONTENT = new Set(["seq", "id"]);

/** A condition that holds unless a transaction, payee or setting that arrives is the same as the one here. */
async function unlikeHere(db: Db, e: Entry): Promise<{ sql: string; params: SqlValue[] }> {
  const none = { sql: "", params: [] };
  if (!["txn", "payee", "setting"].includes(e.t) || e.d || !e.row || e.ch?.security_trade?.length) return none;
  const compared = async (table: string) => [...await columns(db, table)].filter((c) => !NOT_CONTENT.has(c));
  const own = await compared(e.t);
  // The other device has a column that this one does not know: they may differ in it.
  if (Object.keys(e.row).some((c) => !NOT_CONTENT.has(c) && !own.includes(c))) return none;
  let sql = `SELECT 1 FROM ${q(e.t)} x WHERE x.${q(SYNC_TABLES[e.t].pk[0])} = ?${own.map((c) => ` AND x.${q(c)} IS ?`).join("")}`;
  const params: SqlValue[] = [e.k[0], ...own.map((c) => e.row![c] ?? null)];
  if (e.t === "txn") {
    const lines = [...e.ch?.txn_split ?? []].sort((a, b) => Number(a.line_no) - Number(b.line_no));
    const cols = await compared("txn_split");
    sql += ` AND (SELECT count(*) FROM txn_split WHERE transaction_id = x.id) = ?`;
    params.push(lines.length);
    for (const l of lines) {
      sql += ` AND EXISTS (SELECT 1 FROM txn_split s WHERE ${cols.map((c) => `s.${q(c)} IS ?`).join(" AND ")})`;
      params.push(...cols.map((c) => l[c] ?? null));
    }
  }
  return { sql: ` AND NOT EXISTS (${sql})`, params };
}

/** Statements that apply one entry, each guarded so it only runs when the entry is newer. */
async function entryStatements(db: Db, e: Entry): Promise<Statement[]> {
  const def = SYNC_TABLES[e.t];
  if (!def || !Array.isArray(e.k) || e.k.length !== def.pk.length) return [];
  const pkArr = `json_array(${e.k.map(() => "?").join(", ")})`;
  const guard = `NOT EXISTS (SELECT 1 FROM sync_row WHERE tbl = ? AND pk = ${pkArr} AND (hlc > ? OR (hlc = ? AND replica >= ?)))`;
  const gp: SqlValue[] = [e.t, ...e.k, e.h, e.h, e.r];
  const stmts: Statement[] = [];

  const same = await unlikeHere(db, e);
  // The local version is newer: keep it, and keep the other one for the conflict list (unless it is
  // an old version of this device's own, sent back with a merged bill, only something the app wrote
  // by itself, or the same as here: a statement imported on both devices).
  if (!isAutoRow(e.t, e.k[0], e.d ? null : e.row ?? null)) stmts.push({
    sql: `INSERT INTO sync_conflict (at, tbl, pk, local_hlc, remote_hlc, remote_replica, remote_json)
          SELECT ?, tbl, pk, hlc, ?, ?, ? FROM sync_row
           WHERE tbl = ? AND pk = ${pkArr} AND (hlc > ? OR (hlc = ? AND replica > ?)) AND ${NOT_MERGED}
             AND ? <> (SELECT replica_id FROM sync_meta)${same.sql}`,
    params: [nowIso(), e.h, e.r, JSON.stringify(e), e.t, ...e.k, e.h, e.h, e.r, e.r, ...same.params],
  });

  // A bill's file_sha256 may be on another row here: the same bill, read on this device too.
  const sha = e.t === "inbox_bill" && !e.d && typeof e.row?.file_sha256 === "string" ? e.row.file_sha256 : null;

  const insert = async (table: string, row: Record<string, SqlValue>, conflict: readonly string[] | null) => {
    const local = await columns(db, table);
    const cols = Object.keys(row).filter((c) => local.has(c));
    const set = cols.filter((c) => !conflict?.includes(c));
    const isSha = (c: string) => sha !== null && table === e.t && c === "file_sha256";
    const upsert = conflict
      ? ` ON CONFLICT (${conflict.map(q).join(", ")}) DO ${set.length ? `UPDATE SET ${set.map((c) => `${q(c)} = excluded.${q(c)}`).join(", ")}` : "NOTHING"}`
      : "";
    stmts.push({
      sql: `INSERT INTO ${q(table)} (${cols.map(q).join(", ")}) SELECT ${cols.map((c) => (isSha(c) ? FREE_SHA : "?")).join(", ")} WHERE ${guard}${upsert}`,
      params: [...cols.flatMap((c) => (isSha(c) ? [sha, e.k[0], sha] : [row[c] ?? null])), ...gp],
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
  // After the row itself, because every statement above checks the old version.
  stmts.push({
    sql: `INSERT INTO sync_row (tbl, pk, hlc, replica, deleted, seq) SELECT ?, ${pkArr}, ?, ?, ?, 0 WHERE ${guard}
          ON CONFLICT (tbl, pk) DO UPDATE SET hlc = excluded.hlc, replica = excluded.replica,
            deleted = excluded.deleted, seq = 0`,
    params: [e.t, ...e.k, e.h, e.r, e.d ? 1 : 0, ...gp],
  });
  if (sha !== null) stmts.push(...mergeBillStatements(String(e.k[0]), sha));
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

/**
 * Applies the entries of one package and moves the replica's cursor. `asItIs`: only when all of
 * it fits; null when it does not, and then nothing has changed.
 */
const applyPackage = (db: Db, header: PackageHeader, entries: Entry[], asItIs = false): Promise<{ failed: number } | null> =>
  applyEntries(db, entries, {
    sql: `INSERT INTO sync_peer (replica, applied, synced_at) VALUES (?, ?, ?)
          ON CONFLICT (replica) DO UPDATE SET applied = max(applied, excluded.applied), synced_at = excluded.synced_at`,
    params: [header.replica, header.to, nowIso()],
  }, asItIs);

/** Applies entries and then `done`, in one transaction if possible. With `asItIs`, see applyPackage. */
async function applyEntries(db: Db, entries: Entry[], done: Statement, asItIs = false): Promise<{ failed: number } | null> {
  const maxH = entries.reduce((m, e) => Math.max(m, Number(e.h) || 0), 0);
  // The clock moves past what was read before anything is changed here on top of it: the repair
  // below is such a change, and with an earlier time it would lose to the version it repairs.
  const clock: Statement = { sql: "UPDATE sync_meta SET hlc = max(hlc, ?)", params: [maxH] };
  const body: Statement[] = [];
  for (const e of entries) body.push(...await entryStatements(db, e));
  try {
    await db.batch([...APPLY_START, ...body, clock, done, APPLY_END]);
    return { failed: 0 };
  } catch {
    // Usually a reference to a row that is not here: not read yet, or deleted elsewhere.
    if (asItIs) return null;
  }
  // Deleted elsewhere: apply, then clear such references.
  const repair = await repairStatements(db);
  try {
    await db.batch([...APPLY_START, ...body, clock, APPLY_END, ...repair, done]);
    return { failed: 0 };
  } catch {
    // Still failing (e.g. a unique value taken locally): one entry at a time, skipping the bad ones.
  }
  let failed = 0;
  for (const e of entries) {
    const stmts = await entryStatements(db, e);
    try {
      await db.batch([...APPLY_START, ...stmts, clock, APPLY_END, ...repair]);
    } catch (err) {
      failed++;
      await db.execute(
        "INSERT INTO sync_conflict (at, tbl, pk, remote_hlc, remote_replica, remote_json, error) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [nowIso(), String(e.t), JSON.stringify(e.k), e.h, e.r, JSON.stringify(e), err instanceof Error ? err.message : String(err)]);
    }
  }
  await db.batch([clock, done]);
  return { failed };
}

/**
 * Bills that versions without merging (up to 0.7.5) could not store, because this device had read
 * them too: they were left in the conflict list and are applied now. Most often there are none.
 */
async function retryBills(db: Db): Promise<void> {
  const rows = await db.select<{ id: number; remote_json: string }>(
    "SELECT id, remote_json FROM sync_conflict WHERE tbl = 'inbox_bill' AND error IS NOT NULL ORDER BY remote_hlc, id");
  if (!rows.length) return;
  await applyEntries(db, rows.map((r) => JSON.parse(r.remote_json) as Entry), {
    sql: `DELETE FROM sync_conflict WHERE id IN (${rows.map(() => "?").join(", ")})`, params: rows.map((r) => r.id),
  });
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

/**
 * Reads and applies the other replicas' new packages. A package may point to rows that another
 * replica made (a payment in an account from another device), and which replica's folder is read
 * first is chance. So a package that does not fit as it is waits until the others are read, and
 * its replica's later ones with it. Only when nothing more can be read is it applied with the
 * references to missing rows cleared: those rows were deleted elsewhere (repairStatements).
 */
export async function importChanges(db: Db, store: SyncStore, key = ""): Promise<ImportResult> {
  const meta = await getSyncMeta(db);
  const schema = await schemaVersion(db);
  const cursors = new Map((await db.select<{ replica: string; applied: number }>("SELECT replica, applied FROM sync_peer"))
    .map((p) => [p.replica, p.applied]));
  const result: ImportResult = { packages: 0, entries: 0, failed: 0, behind: [], newerSchema: false };

  /** Applies what it can of one replica; true when a package is left that does not fit as it is. */
  const readReplica = async (replica: string, asItIs: boolean): Promise<boolean> => {
    const info = await readJson<ReplicaInfo>(store, `replicas/${replica}/info.json`, key);
    if (!info) return false;
    let cursor = cursors.get(replica) ?? info.firstSeq - 1;
    for (const p of await packages(store, replica, key)) {
      if (p.to <= cursor) continue;
      if (p.from > cursor + 1) {
        result.behind.push(replica);
        break;
      }
      const text = await read(store, `replicas/${replica}/${p.name}`, key);
      if (text === null) break;
      const [first, ...rest] = text.split("\n").filter((l) => l.trim());
      const header = JSON.parse(first) as PackageHeader;
      if (header.v > schema) {
        result.newerSchema = true;
        break;
      }
      const entries = rest.map((l) => JSON.parse(l) as Entry);
      const applied = await applyPackage(db, { ...header, replica, to: p.to }, entries, asItIs);
      if (!applied) return true;
      result.packages++;
      result.entries += entries.length;
      result.failed += applied.failed;
      cursor = p.to;
      cursors.set(replica, cursor);
      // The next one may again point to rows that are still on their way.
      asItIs = true;
    }
    return false;
  };

  let waiting = (await store.list("replicas")).filter((r) => r !== meta.replicaId && REPLICA.test(r));
  while (waiting.length) {
    const before = result.packages;
    const left: string[] = [];
    for (const replica of waiting) {
      if (await readReplica(replica, true)) left.push(replica);
    }
    // Nothing came that could complete them: the first one is applied as far as it goes.
    if (left.length && result.packages === before) {
      await readReplica(left[0], false);
      if (result.packages === before) break; // its file is gone meanwhile: the next run looks again
    }
    waiting = left;
  }
  await retryBills(db);
  // A category whose parent was deleted elsewhere was left without one (repairStatements).
  if (result.packages) await repairCategoryRoots(db);
  return result;
}

// ---------------------------------------------------------------------------------------------
// Snapshots

const SNAPSHOT = /^(\d{8}-\d{6})-([0-9a-f]{32})\.json$/;

export async function listSnapshots(store: SyncStore, key = ""): Promise<SnapshotInfo[]> {
  const out: SnapshotInfo[] = [];
  for (const name of await listNamed(store, "snapshots", key)) {
    if (!SNAPSHOT.test(name)) continue;
    const info = await readJson<Omit<SnapshotInfo, "name">>(store, `snapshots/${name}`, key);
    if (info) out.push({ ...info, name: name.replace(/\.json$/, "") });
  }
  return out.sort((a, b) => b.name.localeCompare(a.name));
}

/** Copies the database into a new local file. A protected one gives an encrypted copy and returns its one-time key. */
export type CopyDatabase = (target: string) => Promise<string | null>;

/** How many snapshots stay in the folder; packages they all cover are removed. */
const KEEP_SNAPSHOTS = 3;

/**
 * Writes a snapshot of the database (export first, so it holds everything exported) and tidies
 * the folder: older snapshots go, and so do this replica's packages the oldest kept one covers.
 * `tempPath` is a local file that does not exist yet.
 */
export async function writeSnapshot(
  db: Db, store: SyncStore, tempPath: string, now = new Date(), { key = "", copy }: { key?: string; copy?: CopyDatabase } = {},
): Promise<SnapshotInfo> {
  await exportChanges(db, store, key);
  const meta = await getSyncMeta(db);
  const peers = Object.fromEntries((await db.select<{ replica: string; applied: number }>("SELECT replica, applied FROM sync_peer"))
    .map((p) => [p.replica, p.applied]));
  let dbKey: string | null = null;
  if (copy) dbKey = await copy(tempPath);
  else await db.execute(`VACUUM INTO '${tempPath.replace(/'/g, "''")}'`);
  if (!!dbKey !== !!key) throw new Error("Snimka baze ne odgovara zaštiti mape za sinkronizaciju.");
  const stamp = now.toISOString().slice(0, 19).replace(/-|:/g, "").replace("T", "-");
  const name = `${stamp}-${meta.replicaId}`;
  const info: SnapshotInfo = {
    name, replica: meta.replicaId, group: meta.groupId ?? "", seq: meta.exportedSeq, peers,
    schema: await schemaVersion(db), created: now.toISOString(), ...(dbKey ? { dbKey } : {}),
  };
  await store.putFile(`snapshots/${name}.db`, tempPath);
  const { name: _, ...description } = info;
  await write(store, `snapshots/${name}.json`, JSON.stringify(description), key);
  await db.execute("UPDATE sync_meta SET snapshot_at = ?", [now.toISOString()]);

  const all = await listSnapshots(store, key);
  for (const old of all.slice(KEEP_SNAPSHOTS)) {
    await store.remove(`snapshots/${named(`${old.name}.json`, key)}`);
    await store.remove(`snapshots/${old.name}.db`);
  }
  const kept = all.slice(0, KEEP_SNAPSHOTS);
  // Fewer than that right after a conversion, which drops the old ones: other devices may still
  // need packages the new snapshot covers.
  if (kept.length < KEEP_SNAPSHOTS) return info;
  const oldest = kept[kept.length - 1];
  const covered = oldest.replica === meta.replicaId ? oldest.seq : oldest.peers[meta.replicaId] ?? 0;
  for (const p of await packages(store, meta.replicaId, key)) {
    if (p.to <= covered) await store.remove(`replicas/${meta.replicaId}/${named(p.name, key)}`);
  }
  return info;
}

/** After a downloaded snapshot was opened (and migrated): continue it as this device's replica. */
export async function adoptSnapshot(db: Db, deviceId: string, protection: SyncProtection | null = null): Promise<void> {
  await becomeNewReplica(db, deviceId);
  await setFolderKey(db, protection?.syncKey ?? "", protection?.syncSalt ?? null);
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
export const recurringInstanceId = (recurringId: string, instance: number, part: "txn" | "peer"): Promise<string> =>
  derivedId(`money-recurring:${recurringId}:${instance}:${part}`);

/** An id made from a text: the same on every device. */
export async function derivedId(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const b = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", data)).slice(0, 16);
  b[6] = (b[6] & 0x0f) | 0x80; // UUID version 8 (custom)
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
