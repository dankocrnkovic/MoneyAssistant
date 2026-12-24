import { invoke } from "@tauri-apps/api/core";
import { AUTO_SETTINGS } from "@money/db";
import { t } from "./i18n/index.ts";
import { mailAvailable, type MailSource, type ScanResult } from "./mail.ts";
import { savePrefs } from "./prefs.ts";

/**
 * Outlook.com mail for bills: thin wrappers over the Rust commands in src-tauri/src/outlook.rs.
 * Sign-in happens in the system browser; the token stays on the Rust side. Only available in the
 * desktop app. Error messages from Rust are Croatian.
 */

/** A mail folder; the id stays the same when it is renamed or moved. */
export interface OutlookFolder {
  id: string;
  /** With the folders above it: "Inbox / Računi". */
  name: string;
}

export interface ChosenFolder extends OutlookFolder {
  /** A complete scan has read it; until then the next one looks further back. */
  scanned?: boolean;
}

/** Outlook.com settings of this computer (local storage, like the other settings). */
export interface OutlookSettings {
  /** The account the folders are of. */
  account: string | null;
  /** The folders that hold bills. */
  folders: ChosenFolder[];
}

const KEY = "money.outlook";

export function loadOutlookSettings(): OutlookSettings {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<OutlookSettings>;
    return {
      account: typeof v.account === "string" ? v.account : null,
      folders: Array.isArray(v.folders) ? v.folders.filter((f) => typeof f?.id === "string" && typeof f.name === "string") : [],
    };
  } catch {
    return { account: null, folders: [] };
  }
}

export function saveOutlookSettings(s: OutlookSettings): OutlookSettings {
  localStorage.setItem(KEY, JSON.stringify(s));
  savePrefs();
  return s;
}

/** The settings with this account: folders of another one mean nothing in its mailbox. */
export function withAccount(s: OutlookSettings, account: string): OutlookSettings {
  return s.account?.toLowerCase() === account.toLowerCase() ? s : { account, folders: [] };
}

/** The connected account (e-mail), or null. */
export async function outlookAccount(): Promise<string | null> {
  return mailAvailable ? invoke<string | null>("outlook_account") : null;
}

/** Opens Microsoft's sign-in in the system browser and waits (up to 5 minutes); returns the account. */
export async function outlookConnect(): Promise<string> {
  const account = await invoke<string>("outlook_connect");
  saveOutlookSettings(withAccount(loadOutlookSettings(), account));
  return account;
}

/** Ends a sign-in that still waits for the browser. */
export const outlookCancelConnect = () => invoke<void>("outlook_cancel_connect");

export const outlookDisconnect = () => invoke<void>("outlook_disconnect");

/** All folders of the mailbox. */
export const outlookFolders = () => invoke<OutlookFolder[]>("outlook_folders");

export const OUTLOOK: MailSource = {
  id: "outlook",
  lastScanKey: AUTO_SETTINGS.outlookLastScan,
  ready: async () => mailAvailable && loadOutlookSettings().folders.length > 0 && !!(await outlookAccount()),
  start() {
    const { account, folders } = loadOutlookSettings();
    return {
      fromStart: folders.some((f) => !f.scanned),
      read: (after, dbPath, skip) => invoke<ScanResult>("outlook_scan", {
        folders: folders.map(({ id, name }) => ({ id, name })), after: after.toISOString(), dbPath, skip: [...skip],
      }),
      // The settings may have changed during the scan.
      done() {
        const now = loadOutlookSettings();
        if (now.account !== account) return;
        const read = new Set(folders.map((f) => f.id));
        saveOutlookSettings({ ...now, folders: now.folders.map((f) => (read.has(f.id) ? { ...f, scanned: true } : f)) });
      },
    };
  },
  missing: (names) => t("U Outlook.com pošti nema mapa: {folders}", { folders: names }),
};
