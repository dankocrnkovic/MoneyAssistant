import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Db, SqlValue, Statement } from "@money/db";
import { t } from "./i18n/index.ts";
import { savePrefs } from "./prefs.ts";

/**
 * One connection pool per database file for the whole session. Loading the same file a second
 * time makes the SQL plugin replace the pool that is still in use (e.g. the .mny import opens the
 * new database, then the app opens it again), which left opening stuck.
 */
const tauriDbs = new Map<string, Promise<Db>>();

function openTauriDb(path: string): Promise<Db> {
  let db = tauriDbs.get(path);
  if (!db) {
    db = loadTauriDb(path);
    tauriDbs.set(path, db);
    db.catch(() => tauriDbs.delete(path));
  }
  return db;
}

let writeListener: (() => void) | null = null;

/** Called after every write to a database (sync sends changes a little later, see sync.ts). */
export function onDbWrite(listener: (() => void) | null): void {
  writeListener = listener;
}

/** Db backed by the Tauri SQL plugin (desktop and Android). */
async function loadTauriDb(path: string): Promise<Db> {
  const { default: Database } = await import("@tauri-apps/plugin-sql");
  const conn = await Database.load(`sqlite:${path}`);
  return {
    select: <T,>(sql: string, params: readonly SqlValue[] = []) => conn.select<T[]>(sql, [...params]),
    execute: async (sql: string, params: readonly SqlValue[] = []) => {
      await conn.execute(sql, [...params]);
      writeListener?.();
    },
    // Atomic: runs in one transaction on the plugin's pool (src-tauri/src/batch.rs).
    batch: async (statements: readonly Statement[]) => {
      await invoke<void>("db_batch", { db: conn.path, statements: statements.map((s) => ({ sql: s.sql, params: s.params ?? [] })) });
      writeListener?.();
    },
  };
}

/** Db backed by the Vite dev server (browser-only development, see dev/dbServer.ts). */
function openDevHttpDb(): Db {
  const call = async (op: "select" | "execute" | "batch", sql: string, params: readonly unknown[]) => {
    const res = await fetch("/__dev_db", { method: "POST", body: JSON.stringify({ op, sql, params }) });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  };
  return {
    select: (sql, params = []) => call("select", sql, params),
    execute: async (sql, params = []) => {
      await call("execute", sql, params);
    },
    batch: async (statements) => {
      await call("batch", "", statements);
    },
  };
}

export const inTauri = isTauri();

/**
 * The Android app (Tauri mobile, docs/07-android.md). There the database lives in the app's own
 * folder, and desktop-only features (Gmail, .mny import, backups to a folder, updates, sync
 * through a folder) are not offered.
 */
export const onAndroid = inTauri && /Android/i.test(navigator.userAgent);

export async function openDb(path: string): Promise<Db> {
  if (inTauri) return openTauriDb(path);
  if (import.meta.env.DEV) return openDevHttpDb();
  throw new Error(t("Aplikacija mora raditi unutar Tauri ljuske."));
}

const DB_PATH_KEY = "money.dbPath";

export function storedDbPath(): string | null {
  return localStorage.getItem(DB_PATH_KEY) ?? (import.meta.env.DEV ? __DEV_DB_PATH__ : null);
}

export function storeDbPath(path: string | null): void {
  if (path) localStorage.setItem(DB_PATH_KEY, path);
  else localStorage.removeItem(DB_PATH_KEY);
  savePrefs();
}

export async function pickDbFile(): Promise<string | null> {
  if (!inTauri) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const result = await open({
    multiple: false,
    directory: false,
    filters: [{ name: t("Money Assistant baza"), extensions: ["db", "sqlite"] }],
  });
  return typeof result === "string" ? result : null;
}

/** Asks where to create a new database file. */
export async function pickNewDbFile(): Promise<string | null> {
  if (!inTauri) return null;
  const { save } = await import("@tauri-apps/plugin-dialog");
  const result = await save({ defaultPath: "money.db", filters: [{ name: t("Money Assistant baza"), extensions: ["db"] }] });
  return result ?? null;
}

/**
 * The database on Android: money.db in the app's own data folder. A file picker gives content://
 * addresses there, which SQLite cannot open; importing a copy of the desktop database comes later.
 */
export async function androidDbPath(name = "money.db"): Promise<string> {
  const { appDataDir, join } = await import("@tauri-apps/api/path");
  return join(await appDataDir(), name);
}

/** Asks for a folder (e.g. for backups). */
export async function pickFolder(): Promise<string | null> {
  if (!inTauri) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const result = await open({ multiple: false, directory: true });
  return typeof result === "string" ? result : null;
}
