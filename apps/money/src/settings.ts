import { invoke } from "@tauri-apps/api/core";
import type { Db } from "@money/db";
import { inTauri } from "./db.ts";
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
  /** Receipt photos go to an AI provider (docs/10-ai-api.md). Its API key is never here. */
  aiReceipts: boolean;
  aiProvider: string;
}

const KEY = "money.settings";
const DEFAULTS: AppSettings = {
  backupOnClose: false, backupDir: null, backupKeep: 10, recentDbs: [], checkUpdates: true, privateMode: false,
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

/**
 * Copies the open database into `dir` as <name>-YYYYMMDD-HHMMSS.db (SQLite VACUUM INTO: a
 * consistent copy even while the app is running) and removes the oldest copies beyond `keep`.
 */
export async function backupDatabase(db: Db, dbPath: string, dir: string, keep: number): Promise<BackupResult> {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const sep = dir.includes("\\") ? "\\" : "/";
  const prefix = `${dbBaseName(dbPath)}-`;
  const target = `${dir.replace(/[\\/]+$/, "")}${sep}${prefix}${stamp}.db`;
  const result: BackupResult = { at: d.toISOString(), path: target, error: null, pruned: 0 };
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
