import { invoke } from "@tauri-apps/api/core";
import {
  adoptSnapshot, exportChanges, folderProtection, folderState, getSyncMeta, getSyncStatus, listSnapshots, migrate, runSync, SyncError, type Db, type ImportResult, type SyncErrorCode,
} from "@money/db";
import { syncAiKeys } from "./ai.ts";
import { mobileDbPath, inTauri, onAndroid, onMobile, onDbWrite, openDb, pickNewDbFile, protectionOf } from "./db.ts";
import { convertAfterImport, syncFiles, type FilesRun, type FileStore } from "./files.ts";
import { savePrefs } from "./prefs.ts";
import { unlockFolder } from "./protection.ts";

/**
 * Sync of the open database through a folder in the user's cloud. The logic is in @money/db
 * (sync.ts); here: which folder, when, and the status.
 * Every device reaches the cloud directly: OneDrive (src-tauri/src/onedrive.rs) or Google Drive
 * (gdrive.rs), saved as the folder in CLOUDS. A computer can use a folder on disk instead, which
 * another program syncs. Apps/Money Assistant in the OneDrive program's folder is the same folder
 * as the one reached directly; with Google Drive the two cannot be mixed.
 */
export type Cloud = "onedrive" | "gdrive";

/** The clouds, with the name of the account's provider and what is saved as the sync folder. */
export const CLOUDS: Record<Cloud, { name: string; provider: string; dir: string }> = {
  onedrive: { name: "OneDrive", provider: "Microsoft", dir: "onedrive:Apps/Money Assistant" },
  gdrive: { name: "Google Drive", provider: "Google", dir: "gdrive:Money Assistant" },
};

/** The cloud a sync folder is in, or null for a folder on disk. */
export const cloudOf = (dir: string | null): Cloud | null =>
  (Object.keys(CLOUDS) as Cloud[]).find((c) => dir?.startsWith(`${c}:`)) ?? null;

/** The clouds this build can sign in to (Google Drive needs the app's own client). */
export async function availableClouds(): Promise<Cloud[]> {
  return (await invoke<boolean>("gdrive_available").catch(() => false)) ? ["onedrive", "gdrive"] : ["onedrive"];
}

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

/** Apps/Money Assistant in the OneDrive program's folder on this computer, or null without it. */
export const oneDriveFolderOnDisk = () => invoke<string | null>("sync_default_folder");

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
const device = async () => ({
  id: deviceId(),
  name: await (deviceName ??= invoke<string>("sync_device_name")),
  app: await import("@tauri-apps/api/app").then((a) => a.getVersion()),
});

/** The folder on disk, through the commands in src-tauri/src/sync.rs. */
export function folderStore(dir: string): FileStore {
  return {
    list: (rel) => invoke<string[]>("sync_list", { dir, rel }),
    readText: (rel, key) => invoke<string | null>("sync_read_text", { dir, rel, key }),
    writeText: (rel, text, key) => invoke<void>("sync_write_text", { dir, rel, text, key }),
    remove: (rel) => invoke<void>("sync_remove", { dir, rel }),
    putFile: (rel, local) => invoke<void>("sync_put_file", { dir, rel, local, keep: false }),
    sendFile: (rel, local) => invoke<void>("sync_put_file", { dir, rel, local, keep: true }),
    getFile: (rel, local) => invoke<void>("sync_get_file", { dir, rel, local }),
  };
}

/** The folder in a cloud, with the signed-in account. */
export function cloudStore(cloud: Cloud): FileStore {
  return {
    list: (rel) => invoke<string[]>(`${cloud}_list`, { rel }),
    readText: (rel, key) => invoke<string | null>(`${cloud}_read_text`, { rel, key }),
    writeText: (rel, text, key) => invoke<void>(`${cloud}_write_text`, { rel, text, key }),
    remove: (rel) => invoke<void>(`${cloud}_remove`, { rel }),
    putFile: (rel, local) => invoke<void>(`${cloud}_put_file`, { rel, local, keep: false }),
    sendFile: (rel, local) => invoke<void>(`${cloud}_put_file`, { rel, local, keep: true }),
    getFile: (rel, local) => invoke<void>(`${cloud}_get_file`, { rel, local }),
  };
}

export function storeFor(dir: string): FileStore {
  const cloud = cloudOf(dir);
  return cloud ? cloudStore(cloud) : folderStore(dir);
}

/** The account this device is signed in with (e-mail), or null. */
export const cloudAccount = (cloud: Cloud) => invoke<string | null>(`${cloud}_account`);
/**
 * The provider's sign-in page (on a computer in the browser); returns the account. `expected`: the
 * account signed in before, when another one would mean another folder.
 */
export const cloudSignIn = (cloud: Cloud, expected?: string) => invoke<string>(`${cloud}_sign_in`, { expected: expected ?? null });
/** Stops waiting for the browser: the user closed the page. */
export const cancelCloudSignIn = (cloud: Cloud) => invoke<void>(`${cloud}_cancel_sign_in`);
export const cloudSignOut = (cloud: Cloud) => invoke<void>(`${cloud}_sign_out`);

/** What the folder in the cloud holds: nothing yet, this database, or another one. */
export const cloudFolderState = (db: Db, cloud: Cloud) => folderState(db, cloudStore(cloud));
/** Whether the folder in the cloud says it is protected with a password (shown before a database is taken from it). */
export const cloudFolderProtected = async (cloud: Cloud): Promise<boolean> => (await folderProtection(cloudStore(cloud))) !== null;

const SIGN_IN_ERRORS = [
  "Prijava u OneDrive je istekla. Ponovno se prijavi u Postavkama.", "Nisi prijavljen u OneDrive.",
  "Prijava u Google Drive je istekla. Ponovno se prijavi u Postavkama.", "Nisi prijavljen u Google Drive.",
  "Aplikacija nema dopuštenje za Google Drive. Ponovno se prijavi i dopusti pristup.",
];
/** The run failed because the device must sign in to the cloud again. */
export const needsSignIn = (run: SyncRun | null): boolean => !!run?.error && SIGN_IN_ERRORS.includes(run.error);

/** Signs in again with the same account. */
export async function renewCloudSignIn(cloud: Cloud, account: string | null): Promise<string> {
  // MSAL gives back the account it has, also when its sign-in expired.
  if (onAndroid && cloud === "onedrive") await cloudSignOut(cloud);
  return cloudSignIn(cloud, account ?? undefined);
}

/**
 * Makes a new database from the newest snapshot in the cloud, after signing in, and returns its
 * path, ready to open; null when the user did not pick a place for it (a computer asks, the phone
 * has its own folder). Like databaseFromSnapshot, asks for the password of a protected folder.
 */
export async function databaseFromCloud(cloud: Cloud, password?: string): Promise<string | null> {
  const store = cloudStore(cloud);
  const { dir } = CLOUDS[cloud];
  // Everything that can fail comes before the user picks a place.
  if (!(await store.list("snapshots")).length) throw noSnapshot();
  if (await folderProtection(store)) {
    if (!password) throw passwordNeeded();
    await unlockFolder(dir, password);
  }
  const stamp = new Date().toISOString().slice(0, 19).replace(/-|:/g, "").replace("T", "-");
  // In a folder of its own: databases in one folder share bills/.
  const target = onMobile ? await mobileDbPath(`money-${stamp}/money-${stamp}.db`) : await pickNewDbFile();
  return target && databaseFromSnapshot(dir, target, password);
}

/**
 * A database that syncs through the OneDrive program's folder on disk (`dir`) from now on reaches
 * the same folder directly. Signs in first, and changes nothing unless that account's OneDrive
 * really has this database, with everything this computer has written to the folder.
 */
export async function connectOneDriveDirectly(db: Db, dbPath: string, dir: string): Promise<string> {
  const run = await syncNow(db, dbPath);
  if (run?.error) throw new Error(run.error);
  const before = await cloudAccount("onedrive");
  const account = await cloudSignIn("onedrive", before ?? undefined);
  try {
    const own = `replicas/${(await getSyncMeta(db)).replicaId}`;
    const there = new Set(await cloudStore("onedrive").list(own));
    if (!there.size) throw new Error("U OneDriveu ovog računa nema ove baze. Prijavi se računom koji koristi program OneDrive.");
    const onDisk = (await folderStore(dir).list(own)).filter((f) => !f.endsWith(".tmp"));
    if (onDisk.some((f) => !there.has(f))) throw new Error("Program OneDrive još šalje datoteke. Pokušaj ponovno za koju minutu.");
  } catch (e) {
    if (!before) await cloudSignOut("onedrive").catch(() => undefined);
    throw e;
  }
  setSyncFolder(dbPath, CLOUDS.onedrive.dir);
  return account;
}

const noSnapshot = () => new Error("U mapi još nema snimke baze. Uključi sinkronizaciju prvo na računalu koje ima bazu.");
const passwordNeeded = () => new SyncError("password-needed", "Baza je zaštićena lozinkom.");

const tempPath = () => invoke<string>("sync_temp_path", { name: `money-snapshot-${Date.now()}.db` });

/** A new snapshot when the last one of this database is older than this. */
const SNAPSHOT_EVERY_MS = 7 * 24 * 3600 * 1000;

export interface SyncRun {
  at: string;
  /** Changes written to the folder. */
  exported: number;
  imported: ImportResult | null;
  /** Changes of another device are no longer in the folder: this one must start from a snapshot. */
  behind: boolean;
  error: string | null;
  /** What the user can do about the error: another database's folder, or a password set or removed elsewhere. */
  code?: SyncErrorCode;
}

/**
 * A program that syncs a folder on disk may bring a device's later file before an earlier one, so
 * a gap counts only when it stays this long.
 */
const BEHIND_AFTER_MS = 10 * 60 * 1000;
const behindSince = new Map<string, number>();

function staysBehind(dbPath: string, gap: boolean): boolean {
  if (!gap) behindSince.delete(dbPath);
  else if (!behindSince.has(dbPath)) behindSince.set(dbPath, Date.now());
  return gap && Date.now() - behindSince.get(dbPath)! >= BEHIND_AFTER_MS;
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

// Bill files go after the database, in a run of their own: the first one can take minutes.
const lastFiles = new Map<string, FilesRun>();
const runningFiles = new Map<string, Promise<void>>();
export const lastFilesRun = (dbPath: string) => lastFiles.get(dbPath) ?? null;
export const isSyncingFiles = (dbPath: string) => runningFiles.has(dbPath);

function filesNow(db: Db, dbPath: string, store: FileStore, complete: boolean): void {
  if (runningFiles.has(dbPath) || stopped.has(dbPath)) return;
  const run = syncFiles(db, dbPath, store, complete, () => stopped.has(dbPath))
    .then((r) => void lastFiles.set(dbPath, r), (e) => console.warn("Bill files not synced", e))
    .then(() => {
      runningFiles.delete(dbPath);
      emit(dbPath);
    });
  runningFiles.set(dbPath, run);
  emit(dbPath);
}

/** Databases whose file is just being converted: nothing syncs meanwhile. */
const stopped = new Set<string>();

/** Waits for the sync that is running and runs `action` with none. */
export async function withoutSync<T>(dbPath: string, action: () => Promise<T>): Promise<T> {
  stopped.add(dbPath);
  try {
    await Promise.all([running.get(dbPath), runningFiles.get(dbPath)]);
    return await action();
  } finally {
    stopped.delete(dbPath);
  }
}

/** Exports, imports and, now and then, writes a snapshot. One run at a time per database. */
export function syncNow(db: Db, dbPath: string): Promise<SyncRun> | null {
  const dir = syncFolder(dbPath);
  if (!inTauri || !dir || stopped.has(dbPath)) return null;
  const busy = running.get(dbPath);
  if (busy) return busy;
  const run = (async (): Promise<SyncRun> => {
    const result: SyncRun = { at: new Date().toISOString(), exported: 0, imported: null, behind: false, error: null };
    try {
      const store = storeFor(dir);
      const r = await runSync(db, store, {
        device: await device(),
        protection: protectionOf(dbPath),
        tempPath,
        copy: (target) => invoke<string | null>("db_snapshot", { path: dbPath, target }),
        snapshotEveryMs: SNAPSHOT_EVERY_MS,
      });
      result.exported = r.exported;
      result.imported = r.imported;
      result.behind = staysBehind(dbPath, r.imported.behind.length > 0);
      if (r.imported.packages && (await convertAfterImport(db, dbPath))) result.exported += await exportChanges(db, store, r.key);
      await syncAiKeys(store, protectionOf(dbPath)?.syncKey ?? null).catch((e) => console.warn("AI keys not synced", e));
      const complete = !r.imported.behind.length && !r.imported.newerSchema && !r.imported.failed;
      filesNow(db, dbPath, store, complete);
    } catch (e) {
      result.error = e instanceof Error ? e.message : String(e);
      if (e instanceof SyncError) result.code = e.code;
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

/** Whether the folder still lacks changes made here, or the first run was not finished. */
export async function hasUnsent(db: Db): Promise<boolean> {
  const { pending, snapshotAt } = await getSyncStatus(db);
  return pending > 0 || !snapshotAt;
}

/** Sends what waits, also what was changed while a run was already on its way. False when some of it still waits. */
export async function sendUnsent(db: Db, dbPath: string): Promise<boolean> {
  for (let i = 0; i < 2 && await hasUnsent(db); i++) {
    const run = await syncNow(db, dbPath);
    if (!run || run.error) return false;
  }
  return !(await hasUnsent(db));
}

/**
 * Makes a new database from the newest snapshot in the folder (a second computer joining) and
 * prepares it as this computer's replica. Returns the new file's path, ready to open. A protected
 * folder needs its password, which then protects the new database too; without it this throws a
 * SyncError "password-needed" before anything is downloaded.
 */
export async function databaseFromSnapshot(dir: string, target: string, password?: string): Promise<string> {
  const store = storeFor(dir);
  const protection = await folderProtection(store);
  if (protection && !password) throw passwordNeeded();
  if (protection) await unlockFolder(dir, password!);
  const [snap] = await listSnapshots(store, protection?.syncKey);
  if (!snap) throw noSnapshot();
  if (protection) {
    const source = `${target}.snapshot`;
    await store.getFile(`snapshots/${snap.name}.db`, source);
    await invoke<void>("db_from_snapshot", { source, key: snap.dbKey, target, password, syncSalt: protection.syncSalt });
  } else {
    await store.getFile(`snapshots/${snap.name}.db`, target);
  }
  const db = await openDb(target);
  await migrate(db);
  await adoptSnapshot(db, deviceId(), protection);
  setSyncFolder(target, dir);
  return target;
}

// Changes made in the app are sent a little after the last one, so that a few in a row go together.
const WRITE_DELAY_MS = 5_000;
// How often the open app looks for new files from the others. A folder on disk costs nothing; in
// a cloud every look is one or a few requests.
const lookEvery = (dir: string | null) => (cloudOf(dir) ? (onMobile ? 60_000 : 20_000) : 10_000);

/** The names of the other devices' change files, to see whether something new came. */
async function othersFiles(db: Db, dir: string): Promise<string> {
  const store = storeFor(dir);
  const { replicaId } = await getSyncMeta(db);
  const names: string[] = [];
  for (const r of await store.list("replicas")) {
    if (r === replicaId) continue;
    // info.json changes with every run of theirs, also when they send nothing.
    for (const f of await store.list(`replicas/${r}`)) if (!f.startsWith("info.json")) names.push(`${r}/${f}`);
  }
  return names.sort().join("\n");
}

/**
 * Keeps the open database in sync while the app runs: at once, every few minutes, when new files
 * come from another device, when the window comes back to the front, after changes, and when the
 * phone's app goes to the background. `onImported` reloads the screens, after any run that brought
 * changes (also one started in Settings).
 */
export function startAutoSync(db: Db, dbPath: string, onImported: () => void): () => void {
  if (!inTauri) return () => {};
  const tick = () => void syncNow(db, dbPath);
  let ended = false;
  let writeTimer: ReturnType<typeof setTimeout> | undefined;
  const sendSoon = () => {
    if (ended) return;
    clearTimeout(writeTimer);
    writeTimer = setTimeout(() => {
      writeTimer = undefined;
      tick();
    }, WRITE_DELAY_MS);
  };
  // During a run the sync itself writes too; what the user changed meanwhile is looked up after it.
  onDbWrite(() => {
    if (!isSyncing(dbPath)) sendSoon();
  });
  let handled = lastRuns.get(dbPath);
  const offStatus = onSyncStatus(() => {
    const r = lastRuns.get(dbPath);
    if (!r || r === handled) return;
    handled = r;
    if (r.imported && r.imported.packages > 0) onImported();
    if (!r.error) void getSyncStatus(db).then((m) => { if (m.pending > 0) sendSoon(); }, () => undefined);
  });

  let seen: string | null = null;
  let looking = false;
  const look = async () => {
    const dir = syncFolder(dbPath);
    if (!dir || looking || isSyncing(dbPath) || (onMobile && document.visibilityState !== "visible")) return;
    looking = true;
    try {
      const now = await othersFiles(db, dir);
      if (!ended && seen !== null && now !== seen) tick();
      seen = now;
    } catch {
      // Offline, or signed out: the regular runs report it.
    } finally {
      looking = false;
    }
  };
  // The first look comes before the first run, so what arrives during that run is noticed.
  void look().then(() => { if (!ended) tick(); });
  const lookTimer = setInterval(() => void look(), lookEvery(syncFolder(dbPath)));
  const timer = setInterval(tick, 5 * 60 * 1000);

  const onFocus = () => {
    const last = lastRuns.get(dbPath);
    if (!last || Date.now() - Date.parse(last.at) > 30_000) tick();
  };
  // The phone: the app comes back from the background (no window focus there), or goes to it,
  // where the system may soon stop it: what waits is sent now.
  const onVisible = () => {
    if (document.visibilityState === "visible") onFocus();
    else if (writeTimer !== undefined) {
      clearTimeout(writeTimer);
      writeTimer = undefined;
      tick();
    }
  };
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisible);
  return () => {
    ended = true;
    onDbWrite(null);
    offStatus();
    clearTimeout(writeTimer);
    clearInterval(lookTimer);
    clearInterval(timer);
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
