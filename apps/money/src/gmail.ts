import { invoke } from "@tauri-apps/api/core";
import { AUTO_SETTINGS } from "@money/db";
import { t } from "./i18n/index.ts";
import { mailAvailable, scanSuffix, settingsOf, type AccountSettings, type MailAccount, type MailSource, type ScanResult } from "./mail.ts";
import { savePrefs } from "./prefs.ts";

/**
 * Gmail for bills: thin wrappers over the Rust commands in
 * src-tauri/src/gmail.rs. Sign-in happens on Google's page, in the system browser or on a phone or
 * tablet over the app; the token stays in the system's secret store and never comes here.
 * Error messages from Rust are Croatian.
 */

export interface GmailStatus {
  accounts: MailAccount[];
  /** An OAuth client is known (built into the app at build time, always on phones): signing in needs no input. */
  hasClient: boolean;
}

/** The settings of a Gmail account on this computer (local storage, like the other settings). */
export interface GmailSettings extends AccountSettings {
  /** Gmail labels that hold bills, e.g. ["Režije"]. */
  labels: string[];
  /** Those of them that a complete scan has read here; the next one looks further back for the others. */
  scanned?: string[];
}

const KEY = "money.gmail";

function loadAll(): GmailSettings[] {
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((l): l is string => typeof l === "string") : []);
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as { labels?: unknown; accounts?: unknown };
    // Up to version 0.7.0: one account, and only its labels.
    if (!Array.isArray(v.accounts)) return Array.isArray(v.labels) ? [{ email: null, labels: strings(v.labels), first: true }] : [];
    return v.accounts.filter((a) => a && typeof a === "object").map((a: Partial<GmailSettings>) => ({
      email: typeof a.email === "string" ? a.email : null, labels: strings(a.labels), scanned: strings(a.scanned), ...(a.first === true && { first: true }),
    }));
  } catch {
    return [];
  }
}

const settings = (account: MailAccount) => settingsOf(loadAll(), account, "gmail");
export const loadGmailLabels = (account: MailAccount): string[] => settings(account)?.labels ?? [];

export function saveGmailLabels(account: MailAccount, labels: string[]): string[] {
  save(account, { labels });
  return labels;
}

function save(account: MailAccount, change: Partial<GmailSettings>): void {
  const all = loadAll();
  const old = settingsOf(all, account, "gmail");
  const accounts = [...all.filter((s) => s !== old), { labels: [], ...old, ...change, email: account.email }];
  localStorage.setItem(KEY, JSON.stringify({ accounts }));
  savePrefs();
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

/**
 * The labels in Gmail meant by a name. Gmail names a label under another one by its whole path
 * ("Home/Bills") but shows only the last part, so that part is enough when no label has exactly
 * this name.
 */
export function findLabels(name: string, gmail: readonly string[]): string[] {
  const n = name.trim().toLowerCase();
  const exact = gmail.filter((g) => g.toLowerCase() === n);
  return exact.length || !n ? exact : gmail.filter((g) => g.toLowerCase().endsWith(`/${n}`));
}

/** The chosen labels, with the whole name for those entered only by the last part of it. */
export function wholeLabels(labels: readonly string[], gmail: readonly string[]): string[] {
  const out: string[] = [];
  for (const l of labels) {
    const found = findLabels(l, gmail);
    const name = found.length === 1 && found[0].toLowerCase() !== l.toLowerCase() ? found[0] : l;
    if (!out.some((o) => o.toLowerCase() === name.toLowerCase())) out.push(name);
  }
  return out;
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
 * Opens Google's sign-in and waits for the result (in a browser up to 5 minutes): `id`
 * again, or another account without it. A client is given only when the app has none.
 */
export function gmailConnect(id: string | null, client = { id: "", secret: "" }): Promise<MailAccount> {
  return invoke<MailAccount>("gmail_connect", { id, clientId: client.id, clientSecret: client.secret });
}

/** Ends a sign-in that still waits for the browser. On a phone the page itself is closed. */
export const gmailCancelConnect = () => invoke<void>("gmail_cancel_connect");

/** Forgets the sign-in on this device; the consent at Google stays (gmail.rs says why). */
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
        fromStart: labels.some((l) => !settings(account)?.scanned?.includes(l)),
        read: (after, dbPath, skip) => invoke<ScanResult>("gmail_scan", {
          id: account.id, labels, after: Math.floor(after.getTime() / 1000), dbPath, skip: [...skip],
        }),
        done: () => save(account, { scanned: labels }),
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
