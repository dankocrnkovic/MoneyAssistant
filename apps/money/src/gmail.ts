import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "./db.ts";

/**
 * Gmail for bills (docs/05-pametni-racuni.md): thin wrappers over the Rust commands in
 * src-tauri/src/gmail.rs. Sign-in happens in the system browser; the token stays in the
 * Windows Credential Manager and never comes here. Only available in the desktop app.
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

export interface ScannedPdf {
  fileName: string;
  /** Relative to the database folder, e.g. bills/2026/<id>-0-racun.pdf. */
  path: string;
  sha256: string;
  size: number;
}

export interface ScannedMessage {
  messageId: string;
  /** When Gmail received the message, ms since 1970 (UTC). */
  receivedMs: number;
  from: string | null;
  subject: string | null;
  pdfs: ScannedPdf[];
}

export interface ScanResult {
  messages: ScannedMessage[];
  /** More messages matched than one scan takes; scan again to continue. */
  truncated: boolean;
  /** Labels from the settings that Gmail does not have (renamed or deleted there). */
  missingLabels: string[];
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

/** Gmail needs the desktop app (Rust side); in a plain browser it is never connected. */
export const gmailAvailable = inTauri;

export async function gmailStatus(): Promise<GmailStatus> {
  if (!inTauri) return { connected: false, email: null, clientId: null, builtInClient: false };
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

/**
 * Messages with PDFs under any of `labels` received after `after`, without the ones in `skip`
 * (knownMessageIds from @money/db). Their PDFs are saved in bills/ next to the database.
 */
export function gmailScan(labels: readonly string[], after: Date, dbPath: string, skip: Iterable<string>): Promise<ScanResult> {
  return invoke<ScanResult>("gmail_scan", {
    labels: [...labels], after: Math.floor(after.getTime() / 1000), dbPath, skip: [...skip],
  });
}

/** The bytes of a saved bill PDF, for reading its barcode. */
export async function billPdf(dbPath: string, path: string): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer>("bill_pdf", { dbPath, path }));
}

/** Opens a saved bill PDF in the system's PDF viewer. */
export function openBillPdf(dbPath: string, path: string): Promise<void> {
  return invoke<void>("bill_open", { dbPath, path });
}

/** A PDF the user added by hand (drag and drop, file dialog), as bill_import saved it. */
export interface ImportedFile {
  fileName: string;
  /** The saved copy under bills/, when the file was taken. */
  pdf: ScannedPdf | null;
  /** When the file was last modified (ms since 1970): used as the bill's "received" date. */
  modifiedMs: number;
  /** Why the file was not taken (Croatian). */
  error: string | null;
}

/** Copies PDF files (by path) into bills/ next to the database, for reading as bills. */
export function importBillFiles(dbPath: string, paths: readonly string[]): Promise<ImportedFile[]> {
  return invoke<ImportedFile[]>("bill_import", { dbPath, paths: [...paths] });
}

/** The system file dialog for picking one or more PDF bills; empty when cancelled. */
export async function pickBillPdfs(): Promise<string[]> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ multiple: true, directory: false, filters: [{ name: "PDF", extensions: ["pdf"] }] });
  return picked === null ? [] : Array.isArray(picked) ? picked : [picked];
}
