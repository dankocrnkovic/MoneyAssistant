import { invoke } from "@tauri-apps/api/core";
import { AUTO_SETTINGS } from "@money/db";
import { t } from "./i18n/index.ts";
import { mailAvailable, scanSuffix, settingsOf, type AccountSettings, type MailAccount, type MailSource, type ScanResult } from "./mail.ts";
import { savePrefs } from "./prefs.ts";

/**
 * Gmail for bills: thin wrappers over the Rust commands in
 * src-tauri/src/gmail.rs. Sign-in happens in the system browser; the token stays in the
 * system credential store (Windows Credential Manager, macOS Keychain) and never comes here.
 * Only available in the desktop app.
 * Error messages from Rust are Croatian.
 */

export interface GmailStatus {
  accounts: MailAccount[];
  /** An OAuth client is known (built into the app at build time): signing in needs no input. */
  hasClient: boolean;
}

/** The settings of a Gmail account on this computer (local storage, like the other settings). */
export interface GmailSettings extends AccountSettings {
  /** Gmail labels that hold bills, e.g. ["Režije"]. */
  labels: string[];
}

const KEY = "money.gmail";

function loadAll(): GmailSettings[] {
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((l): l is string => typeof l === "string") : []);
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as { labels?: unknown; accounts?: unknown };
    // Up to version 0.7.0: one account, and only its labels.
    if (!Array.isArray(v.accounts)) return Array.isArray(v.labels) ? [{ email: null, labels: strings(v.labels), first: true }] : [];
    return v.accounts.filter((a) => a && typeof a === "object").map((a: Partial<GmailSettings>) => ({
      email: typeof a.email === "string" ? a.email : null, labels: strings(a.labels), ...(a.first === true && { first: true }),
    }));
  } catch {
    return [];
  }
}

export const loadGmailLabels = (account: MailAccount): string[] => settingsOf(loadAll(), account, "gmail")?.labels ?? [];

export function saveGmailLabels(account: MailAccount, labels: string[]): string[] {
  const all = loadAll();
  const old = settingsOf(all, account, "gmail");
  const accounts = [...all.filter((s) => s !== old), { ...old, email: account.email, labels }];
  localStorage.setItem(KEY, JSON.stringify({ accounts }));
  savePrefs();
  return labels;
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
  if (!mailAvailable) return { accounts: [], hasClient: false };
  const status = await invoke<GmailStatus>("gmail_status");
  // Labels from a version with one account get its address, before another one can take its place.
  const first = status.accounts.find((a) => a.id === "gmail" && a.email);
  if (first && loadAll().some((s) => s.email === null)) saveGmailLabels(first, loadGmailLabels(first));
  return status;
}

/**
 * Opens Google's sign-in in the system browser and waits (up to 5 minutes) for the result: `id`
 * again, or another account without it. A client is given only when the app has none.
 */
export function gmailConnect(id: string | null, client = { id: "", secret: "" }): Promise<MailAccount> {
  return invoke<MailAccount>("gmail_connect", { id, clientId: client.id, clientSecret: client.secret });
}

/** Ends a sign-in that still waits for the browser. */
export const gmailCancelConnect = () => invoke<void>("gmail_cancel_connect");

export const gmailDisconnect = (id: string) => invoke<void>("gmail_disconnect", { id });

/** Names of the user's own Gmail labels. */
export const gmailLabels = (id: string) => invoke<string[]>("gmail_labels", { id });

export function gmailSource(account: MailAccount): MailSource {
  const suffix = scanSuffix(settingsOf(loadAll(), account, "gmail"), account);
  return {
    id: `gmail${suffix}`,
    name: account.email ?? "Gmail",
    lastScanKey: `${AUTO_SETTINGS.gmailLastScan}${suffix}`,
    ready: async () => loadGmailLabels(account).length > 0,
    start() {
      const labels = loadGmailLabels(account);
      return {
        fromStart: false,
        read: (after, dbPath, skip) => invoke<ScanResult>("gmail_scan", {
          id: account.id, labels, after: Math.floor(after.getTime() / 1000), dbPath, skip: [...skip],
        }),
        done() {},
      };
    },
    missing: (names) => t("U Gmailu nema oznaka: {labels}", { labels: names }),
  };
}

/** The connected accounts. Without any labels chosen, the system's credential store is not asked. */
export async function gmailSources(): Promise<MailSource[]> {
  if (!mailAvailable || !loadAll().some((s) => s.labels.length)) return [];
  return (await gmailStatus()).accounts.map(gmailSource);
}
