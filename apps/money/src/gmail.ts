import { invoke } from "@tauri-apps/api/core";
import { AUTO_SETTINGS } from "@money/db";
import { t } from "./i18n/index.ts";
import { mailAvailable, type MailSource, type ScanResult } from "./mail.ts";
import { savePrefs } from "./prefs.ts";

/**
 * Gmail for bills: thin wrappers over the Rust commands in
 * src-tauri/src/gmail.rs. Sign-in happens in the system browser; the token stays in the
 * system credential store (Windows Credential Manager, macOS Keychain) and never comes here.
 * Only available in the desktop app.
 * Error messages from Rust are Croatian.
 */

export interface GmailStatus {
  connected: boolean;
  email: string | null;
  /** Client ID of the stored OAuth client; signing in again then needs no input. */
  clientId: string | null;
  /** The app has its own OAuth client built in (google-client.json at build time). */
  builtInClient: boolean;
}

/** Gmail settings of this computer (local storage, like the other settings). */
export interface GmailSettings {
  /** Gmail labels that hold bills, e.g. ["Režije"]. */
  labels: string[];
}

const KEY = "money.gmail";

export function loadGmailSettings(): GmailSettings {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<GmailSettings>;
    return { labels: Array.isArray(v.labels) ? v.labels.filter((l) => typeof l === "string") : [] };
  } catch {
    return { labels: [] };
  }
}

export function saveGmailSettings(s: GmailSettings): GmailSettings {
  localStorage.setItem(KEY, JSON.stringify(s));
  savePrefs();
  return s;
}

/**
 * Adds or renames a label in a list: trimmed, not empty, not already there (case-insensitive).
 * Returns the new list or a Croatian error message.
 */
export function editLabel(labels: readonly string[], name: string, replace?: number): string[] | { error: string } {
  const n = name.trim();
  if (!n) return { error: "Upiši naziv oznake." };
  if (labels.some((l, i) => i !== replace && l.toLowerCase() === n.toLowerCase())) {
    return { error: "Ta oznaka je već na popisu." };
  }
  return replace === undefined ? [...labels, n] : labels.map((l, i) => (i === replace ? n : l));
}

export async function gmailStatus(): Promise<GmailStatus> {
  if (!mailAvailable) return { connected: false, email: null, clientId: null, builtInClient: false };
  return invoke<GmailStatus>("gmail_status");
}

/**
 * Opens Google's sign-in in the system browser and waits (up to 5 minutes) for the result.
 * With both arguments empty, the stored client is used again, else the one built into the app.
 */
export function gmailConnect(clientId: string, clientSecret: string): Promise<GmailStatus> {
  return invoke<GmailStatus>("gmail_connect", { clientId, clientSecret });
}

export function gmailDisconnect(): Promise<void> {
  return invoke<void>("gmail_disconnect");
}

/** Names of the user's own Gmail labels. */
export function gmailLabels(): Promise<string[]> {
  return invoke<string[]>("gmail_labels");
}

export const GMAIL: MailSource = {
  id: "gmail",
  lastScanKey: AUTO_SETTINGS.gmailLastScan,
  ready: async () => loadGmailSettings().labels.length > 0 && (await gmailStatus()).connected,
  start() {
    const { labels } = loadGmailSettings();
    return {
      fromStart: false,
      read: (after, dbPath, skip) => invoke<ScanResult>("gmail_scan", {
        labels, after: Math.floor(after.getTime() / 1000), dbPath, skip: [...skip],
      }),
      done() {},
    };
  },
  missing: (names) => t("U Gmailu nema oznaka: {labels}", { labels: names }),
};
