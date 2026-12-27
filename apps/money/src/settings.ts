import { invoke } from "@tauri-apps/api/core";
import { changeMark, type Db } from "@money/db";
import { inTauri, protectionOf } from "./db.ts";
import { savePrefs } from "./prefs.ts";

/**
 * Settings of this installation (not of the database): kept in the app's local storage, so a
 * database file can move between computers without carrying them.
 */
export interface AppSettings {
  backupOnClose: boolean;
  backupDir: string | null;
  /** How many backups of a database to keep in the folder. */
  backupKeep: number;
  /** Recently opened database files, newest first. */
  recentDbs: string[];
  /** Look for a newer version on GitHub when the app starts. */
  checkUpdates: boolean;
  /** Blur balances and income (for demos and screenshots). */
  privateMode: boolean;
  theme: "system" | "light" | "dark";
  /** Receipt photos go to an AI provider. Its API key is never here. */
  aiReceipts: boolean;
  aiProvider: string;
}

const KEY = "money.settings";
const DEFAULTS: AppSettings = {
  backupOnClose: false, backupDir: null, backupKeep: 10, recentDbs: [], checkUpdates: true, privateMode: false, theme: "system",
  aiReceipts: false, aiProvider: "openai",
};

export function loadSettings(): AppSettings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") };
  } catch {
    return DEFAULTS;
  }
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const next = { ...loadSettings(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  savePrefs();
  return next;
}

export function rememberDb(path: string): void {
  const recent = [path, ...loadSettings().recentDbs.filter((p) => p !== path)].slice(0, 6);
  saveSettings({ recentDbs: recent });
}

export interface BackupResult {
  at: string;
  path: string | null;
  error: string | null;
  pruned: number;
  /** What the database held then (contentMark); missing in results of older versions. */
  mark?: string | null;
}

const LAST_KEY = "money.lastBackup";

export function lastBackup(): BackupResult | null {
  try {
    return JSON.parse(localStorage.getItem(LAST_KEY) ?? "null") as BackupResult | null;
  } catch {
    return null;
  }
}

/** File name of a database without folder and extension ("money" for C:\…\money.db). */
export const dbBaseName = (path: string) => (path.split(/[\\/]/).pop() ?? "money").replace(/\.(db|sqlite)$/i, "");

/** The database's content and its password: a copy from before a password change is not enough. */
async function contentMark(db: Db, dbPath: string): Promise<string | null> {
  try {
    return `${await changeMark(db)}:${protectionOf(dbPath)?.syncKey ?? ""}`;
  } catch (e) {
    console.warn("Changes since the last backup not known", e);
    return null;
  }
}

/** Whether something changed since the last backup in `dir`. When in doubt, yes. */
export async function backupNeeded(db: Db, dbPath: string, dir: string): Promise<boolean> {
  const last = lastBackup();
  return !(last?.path && last.mark && last.path.startsWith(backupPrefix(dbPath, dir)) && last.mark === await contentMark(db, dbPath)
    && await invoke<boolean>("backup_exists", { path: last.path }).catch(() => false));
}

/**
 * The backup when the app closes: only if something changed since the last one, so that copies
 * of the same content do not push out older, different ones.
 */
export async function backupIfChanged(db: Db, dbPath: string, dir: string, keep: number): Promise<BackupResult | null> {
  return await backupNeeded(db, dbPath, dir) ? backupDatabase(db, dbPath, dir, keep) : null;
}

/** Path of a database's backups in `dir`, up to the time in their name. */
function backupPrefix(dbPath: string, dir: string): string {
  const sep = dir.includes("\\") ? "\\" : "/";
  return `${dir.replace(/[\\/]+$/, "")}${sep}${dbBaseName(dbPath)}-`;
}

/**
 * Copies the open database into `dir` as <name>-YYYYMMDD-HHMMSS.db (SQLite VACUUM INTO: a
 * consistent copy even while the app is running) and removes the oldest copies beyond `keep`.
 */
export async function backupDatabase(db: Db, dbPath: string, dir: string, keep: number): Promise<BackupResult> {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const prefix = `${dbBaseName(dbPath)}-`;
  const target = `${backupPrefix(dbPath, dir)}${stamp}.db`;
  const result: BackupResult = { at: d.toISOString(), path: target, error: null, pruned: 0 };
  // Before the copy: a change made while copying then counts as new.
  result.mark = await contentMark(db, dbPath);
  try {
    await db.execute(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
    if (inTauri) result.pruned = await invoke<number>("prune_backups", { dir, prefix, keep });
  } catch (e) {
    result.error = e instanceof Error ? e.message : String(e);
    result.path = null;
  }
  localStorage.setItem(LAST_KEY, JSON.stringify(result));
  return result;
}
