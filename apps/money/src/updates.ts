import { inTauri, onAndroid } from "./db.ts";

/**
 * App updates from GitHub Releases (Tauri updater): the app reads latest.json of the newest
 * published release, and installs only an installer signed with the key whose public half is
 * in tauri.conf.json. Desktop only; in the browser (development) there is nothing to update.
 */
export interface AvailableUpdate {
  version: string;
  /** Release notes from GitHub, if any. */
  notes: string | null;
  /** Publication date, ISO. */
  date: string | null;
  /**
   * Downloads and starts the installer; on Windows the app then closes and the installer
   * starts the new version. `onProgress` gets bytes so far and the total, when known.
   */
  install(onProgress: (done: number, total: number | null) => void): Promise<void>;
}

/** This app's version (from tauri.conf.json), or null in the browser. */
export async function appVersion(): Promise<string | null> {
  if (!inTauri) return null;
  const { getVersion } = await import("@tauri-apps/api/app");
  return getVersion();
}

/** The newer version on GitHub, or null when this one is the newest. Throws when offline. */
export async function checkForUpdate(): Promise<AvailableUpdate | null> {
  // Android is updated through Google Play or a new APK, not the Tauri updater.
  if (!inTauri || onAndroid) return null;
  const { check } = await import("@tauri-apps/plugin-updater");
  const update = await check({ timeout: 30000 });
  if (!update) return null;
  return {
    version: update.version,
    notes: update.body?.trim() || null,
    date: update.date ?? null,
    async install(onProgress) {
      let done = 0;
      let total: number | null = null;
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") total = event.data.contentLength ?? null;
        else if (event.event === "Progress") done += event.data.chunkLength;
        onProgress(done, total);
      });
      // Windows closes the app when the installer starts; elsewhere start the new version.
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    },
  };
}

let startupCheck: Promise<AvailableUpdate | null> | null = null;

/** One check per app start (Settings: "check on start"); errors (offline) are ignored. */
export function checkForUpdateOnce(): Promise<AvailableUpdate | null> {
  startupCheck ??= checkForUpdate().catch((e) => {
    console.warn("Update check failed", e);
    return null;
  });
  return startupCheck;
}
