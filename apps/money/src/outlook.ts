import { invoke } from "@tauri-apps/api/core";
import { AUTO_SETTINGS } from "@money/db";
import { t } from "./i18n/index.ts";
import { outlookAvailable, scanSuffix, settingsOf, type AccountSettings, type MailAccount, type MailSource, type ScanResult } from "./mail.ts";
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

/** The settings of an Outlook.com account on this computer (local storage, like the other settings). */
export interface OutlookSettings extends AccountSettings {
  /** The folders that hold bills. */
  folders: ChosenFolder[];
}

const KEY = "money.outlook";

function loadAll(): OutlookSettings[] {
  const read = (email: unknown, folders: unknown, first: boolean): OutlookSettings => ({
    email: typeof email === "string" ? email : null,
    folders: Array.isArray(folders) ? folders.filter((f) => typeof f?.id === "string" && typeof f.name === "string") : [],
    ...(first && { first }),
  });
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as { account?: unknown; folders?: unknown; accounts?: unknown };
    // Up to version 0.7.0: one account. Folders without an address are of no known mailbox.
    if (!Array.isArray(v.accounts)) return typeof v.account === "string" ? [read(v.account, v.folders, true)] : [];
    return v.accounts.filter((a) => typeof a?.email === "string").map((a) => read(a.email, a.folders, a.first === true));
  } catch {
    return [];
  }
}

export const loadOutlookFolders = (account: MailAccount): ChosenFolder[] => settingsOf(loadAll(), account, "outlook")?.folders ?? [];

export function saveOutlookFolders(account: MailAccount, folders: ChosenFolder[]): ChosenFolder[] {
  const all = loadAll();
  const old = settingsOf(all, account, "outlook");
  const accounts = [...all.filter((s) => s !== old), { ...old, email: account.email, folders }];
  localStorage.setItem(KEY, JSON.stringify({ accounts }));
  savePrefs();
  return folders;
}

/** The connected accounts. */
export async function outlookAccounts(): Promise<MailAccount[]> {
  return outlookAvailable ? invoke<MailAccount[]>("outlook_accounts") : [];
}

/**
 * Opens Microsoft's sign-in in the system browser and waits (up to 5 minutes): `id` again, or
 * another account without it.
 */
export const outlookConnect = (id: string | null) => invoke<MailAccount>("outlook_connect", { id });

/** Ends a sign-in that still waits for the browser. */
export const outlookCancelConnect = () => invoke<void>("outlook_cancel_connect");

export const outlookDisconnect = (id: string) => invoke<void>("outlook_disconnect", { id });

/** All folders of the mailbox. */
export const outlookFolders = (id: string) => invoke<OutlookFolder[]>("outlook_folders", { id });

export function outlookSource(account: MailAccount): MailSource {
  const suffix = scanSuffix(settingsOf(loadAll(), account, "outlook"), account);
  return {
    id: `outlook${suffix}`,
    name: account.email ?? "Outlook.com",
    lastScanKey: `${AUTO_SETTINGS.outlookLastScan}${suffix}`,
    ready: async () => loadOutlookFolders(account).length > 0,
    start() {
      const folders = loadOutlookFolders(account);
      return {
        fromStart: folders.some((f) => !f.scanned),
        read: (after, dbPath, skip) => invoke<ScanResult>("outlook_scan", {
          id: account.id, folders: folders.map(({ id, name }) => ({ id, name })), after: after.toISOString(), dbPath, skip: [...skip],
        }),
        // The settings may have changed during the scan.
        done() {
          const read = new Set(folders.map((f) => f.id));
          saveOutlookFolders(account, loadOutlookFolders(account).map((f) => (read.has(f.id) ? { ...f, scanned: true } : f)));
        },
      };
    },
    missing: (names) => t("U Outlook.com pošti nema mapa: {folders}", { folders: names }),
  };
}

/** The connected accounts. Without any folders chosen, the system's credential store is not asked. */
export async function outlookSources(): Promise<MailSource[]> {
  if (!outlookAvailable || !loadAll().some((s) => s.folders.length)) return [];
  return (await outlookAccounts()).map(outlookSource);
}
