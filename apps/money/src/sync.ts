import { invoke } from "@tauri-apps/api/core";
import {
  adoptSnapshot, connectReplica, exportChanges, getSyncMeta, importChanges, listSnapshots, migrate, writeSnapshot,
  type Db, type ImportResult, type SyncStore,
} from "@money/db";
import { androidDbPath, inTauri, onDbWrite, openDb } from "./db.ts";
import { savePrefs } from "./prefs.ts";

/**
 * Sync of the open database through a folder in OneDrive or Google Drive (docs/07-android.md,
 * chapter 3). The logic is in @money/db (sync.ts); here: which folder, when, and the status.
 * The desktop reaches the folder on disk; the Android app reaches the same folder in OneDrive
 * through Microsoft Graph (src-tauri/src/onedrive.rs), saved as the folder ONEDRIVE.
 */

/** The sync "folder" of a database on Android: Apps/Money Assistant in the user's OneDrive. */
export const ONEDRIVE = "onedrive:Apps/Money Assistant";
export const isOneDrive = (dir: string) => dir.startsWith("onedrive:");

const CONFIG_KEY = "money.sync";
const DEVICE_KEY = "money.deviceId";

/** Sync folder of each database on this computer (database path → folder). */
type SyncConfig = Record<string, { dir: string }>;

function loadConfig(): SyncConfig {
  try {
    return JSON.parse(localStorage.getItem(CONFIG_KEY) ?? "{}") as SyncConfig;
  } catch {
    return {};
  }
}

export function syncFolder(dbPath: string): string | null {
  return loadConfig()[dbPath]?.dir ?? null;
}

export function setSyncFolder(dbPath: string, dir: string | null): void {
  const config = loadConfig();
  if (dir) config[dbPath] = { dir };
  else delete config[dbPath];
  localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  savePrefs();
}

/** Apps/Money Assistant in this computer's OneDrive, or null when OneDrive is not set up here. */
export const defaultSyncFolder = () => invoke<string | null>("sync_default_folder");
export const makeSyncFolder = (dir: string) => invoke<void>("sync_make_folder", { dir });

/** This installation's id: a database moved to another one becomes a new replica. */
export function deviceId(): string {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id) {
    id = globalThis.crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, id);
    savePrefs();
  }
  return id;
}

let deviceName: Promise<string> | null = null;
const device = async () => ({ id: deviceId(), name: await (deviceName ??= invoke<string>("sync_device_name")) });

/** The folder on disk, through the commands in src-tauri/src/sync.rs. */
export function folderStore(dir: string): SyncStore {
  return {
    list: (rel) => invoke<string[]>("sync_list", { dir, rel }),
    readText: (rel) => invoke<string | null>("sync_read_text", { dir, rel }),
    writeText: (rel, text) => invoke<void>("sync_write_text", { dir, rel, text }),
    remove: (rel) => invoke<void>("sync_remove", { dir, rel }),
    putFile: (rel, local) => invoke<void>("sync_put_file", { dir, rel, local }),
    getFile: (rel, local) => invoke<void>("sync_get_file", { dir, rel, local }),
  };
}

/** The folder in OneDrive through Graph, with the account MSAL signed in (Android). */
export function oneDriveStore(): SyncStore {
  return {
    list: (rel) => invoke<string[]>("onedrive_list", { rel }),
    readText: (rel) => invoke<string | null>("onedrive_read_text", { rel }),
    writeText: (rel, text) => invoke<void>("onedrive_write_text", { rel, text }),
    remove: (rel) => invoke<void>("onedrive_remove", { rel }),
    putFile: (rel, local) => invoke<void>("onedrive_put_file", { rel, local }),
    getFile: (rel, local) => invoke<void>("onedrive_get_file", { rel, local }),
  };
}

export const storeFor = (dir: string): SyncStore => (isOneDrive(dir) ? oneDriveStore() : folderStore(dir));

/** The Microsoft account the Android app is signed in with (e-mail), or null. */
export const oneDriveAccount = () => invoke<string | null>("onedrive_account");
/** Microsoft's sign-in page; returns the account. Signed in already: that account. */
export const oneDriveSignIn = () => invoke<string>("onedrive_sign_in");
export const oneDriveSignOut = () => invoke<void>("onedrive_sign_out");

/**
 * The Android app joins the database in OneDrive: signs in, makes a new database in the app's
 * folder from the newest snapshot and returns its path, ready to open.
 */
export async function joinOneDrive(): Promise<string> {
  await oneDriveSignIn();
  const stamp = new Date().toISOString().slice(0, 19).replace(/-|:/g, "").replace("T", "-");
  return databaseFromSnapshot(ONEDRIVE, await androidDbPath(`money-${stamp}.db`));
}

const tempPath = () => invoke<string>("sync_temp_path", { name: `money-snapshot-${Date.now()}.db` });

/** A new snapshot when the last one of this database is older than this. */
const SNAPSHOT_EVERY_MS = 7 * 24 * 3600 * 1000;

export interface SyncRun {
  at: string;
  /** Changes written to the folder. */
  exported: number;
  imported: ImportResult | null;
  error: string | null;
  /** The error is that the folder belongs to another database. */
  otherGroup?: boolean;
}

type Listener = (run: SyncRun | null, busy: boolean) => void;
const listeners = new Set<Listener>();
const lastRuns = new Map<string, SyncRun>();
const running = new Map<string, Promise<SyncRun>>();

export function onSyncStatus(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const lastSyncRun = (dbPath: string) => lastRuns.get(dbPath) ?? null;
export const isSyncing = (dbPath: string) => running.has(dbPath);

const emit = (dbPath: string) => {
  for (const l of listeners) l(lastRuns.get(dbPath) ?? null, running.has(dbPath));
};

/** Exports, imports and, now and then, writes a snapshot. One run at a time per database. */
export function syncNow(db: Db, dbPath: string): Promise<SyncRun> | null {
  const dir = syncFolder(dbPath);
  if (!inTauri || !dir) return null;
  const busy = running.get(dbPath);
  if (busy) return busy;
  const run = (async (): Promise<SyncRun> => {
    const result: SyncRun = { at: new Date().toISOString(), exported: 0, imported: null, error: null };
    try {
      const store = storeFor(dir);
      const created = await connectReplica(db, store, await device());
      result.exported = await exportChanges(db, store);
      result.imported = await importChanges(db, store);
      const meta = await getSyncMeta(db);
      const age = meta.snapshotAt ? Date.now() - Date.parse(meta.snapshotAt) : Infinity;
      if (created || age > SNAPSHOT_EVERY_MS) await writeSnapshot(db, store, await tempPath());
    } catch (e) {
      result.error = e instanceof Error ? e.message : String(e);
      result.otherGroup = (e as { code?: string }).code === "other-group";
    }
    return result;
  })();
  running.set(dbPath, run);
  emit(dbPath);
  void run.then((r) => {
    running.delete(dbPath);
    lastRuns.set(dbPath, r);
    emit(dbPath);
  });
  return run;
}

/**
 * Makes a new database from the newest snapshot in the folder (a second computer joining) and
 * prepares it as this computer's replica. Returns the new file's path, ready to open.
 */
export async function databaseFromSnapshot(dir: string, target: string): Promise<string> {
  const store = storeFor(dir);
  const [snap] = await listSnapshots(store);
  if (!snap) throw new Error("U mapi još nema snimke baze. Uključi sinkronizaciju prvo na računalu koje ima bazu.");
  await store.getFile(`snapshots/${snap.name}.db`, target);
  const db = await openDb(target);
  await migrate(db);
  await adoptSnapshot(db, deviceId());
  setSyncFolder(target, dir);
  return target;
}

// Changes made in the app are sent a little after the last one, not after every keystroke.
const WRITE_DELAY_MS = 20_000;

/**
 * Keeps the open database in sync while the app runs: at once, every few minutes, when the
 * window comes back to the front and after changes. `onImported` reloads the screens.
 */
export function startAutoSync(db: Db, dbPath: string, onImported: () => void): () => void {
  if (!inTauri) return () => {};
  const tick = () => {
    void syncNow(db, dbPath)?.then((r) => {
      if (r.imported && r.imported.packages > 0) onImported();
    });
  };
  let writeTimer: ReturnType<typeof setTimeout> | undefined;
  // Writes of the sync itself (and other writes) reschedule; a run ends with nothing new to send.
  onDbWrite(() => {
    if (isSyncing(dbPath)) return;
    clearTimeout(writeTimer);
    writeTimer = setTimeout(tick, WRITE_DELAY_MS);
  });
  tick();
  const timer = setInterval(tick, 5 * 60 * 1000);
  const onFocus = () => {
    const last = lastRuns.get(dbPath);
    if (!last || Date.now() - Date.parse(last.at) > 30_000) tick();
  };
  // The phone: the app comes back from the background (no window focus there).
  const onVisible = () => {
    if (document.visibilityState === "visible") onFocus();
  };
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    onDbWrite(null);
    clearTimeout(writeTimer);
    clearInterval(timer);
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
