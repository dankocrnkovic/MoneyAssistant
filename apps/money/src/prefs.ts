import { invoke, isTauri } from "@tauri-apps/api/core";
import { inThisContainer } from "./container.ts";
import { onIos } from "./db.ts";

/**
 * The settings that must survive the web view's local storage starting over empty (WebView2 does
 * that with a damaged or locked store): which database is open, backups and updates, Gmail
 * labels and Outlook.com folders, language, the sync folder and this installation's device id. A
 * copy is kept in a file of the desktop app (src-tauri/src/prefs.rs).
 * Screen preferences (sidebar, cash flow ranges) are not worth it and stay in local storage only.
 */
export const DURABLE_KEYS = [
  "money.dbPath", "money.settings", "money.gmail", "money.outlook", "money.lang", "money.sync", "money.deviceId",
] as const;

/**
 * Before the app starts: puts back each durable setting that local storage lost from the file.
 * Values still in local storage win (they are the newest). Returns the keys put back.
 */
export async function restorePrefs(): Promise<string[]> {
  if (!isTauri()) return [];
  let saved: Record<string, unknown> = {};
  try {
    saved = JSON.parse((await invoke<string | null>("prefs_load")) ?? "{}") as Record<string, unknown>;
  } catch (e) {
    console.error("Settings file cannot be read", e);
    if (onIos) await followContainer();
    return [];
  }
  const restored: string[] = [];
  for (const key of DURABLE_KEYS) {
    const value = saved[key];
    if (typeof value === "string" && localStorage.getItem(key) === null) {
      localStorage.setItem(key, value);
      restored.push(key);
    }
  }
  if (onIos) await followContainer();
  if (restored.length) console.warn("Settings restored from the settings file:", restored.join(", "));
  // Also the first time: a file from settings that were only in local storage until now.
  savePrefs();
  return restored;
}

/** Remembered paths in the app's folder as iOS has it now (container.ts). */
async function followContainer(): Promise<void> {
  const { appDataDir } = await import("@tauri-apps/api/path");
  const dir = await appDataDir();
  for (const key of DURABLE_KEYS) {
    const value = localStorage.getItem(key);
    if (value !== null) localStorage.setItem(key, inThisContainer(value, dir));
  }
}

let pending: ReturnType<typeof setTimeout> | null = null;

/** Copies the durable settings from local storage to the file (shortly after, once per burst). */
export function savePrefs(): void {
  if (!isTauri()) return;
  if (pending) clearTimeout(pending);
  pending = setTimeout(() => {
    pending = null;
    const prefs: Record<string, string> = {};
    for (const key of DURABLE_KEYS) {
      const value = localStorage.getItem(key);
      if (value !== null) prefs[key] = value;
    }
    invoke("prefs_save", { json: JSON.stringify(prefs) }).catch((e) => console.error("Settings file cannot be saved", e));
  }, 200);
}
