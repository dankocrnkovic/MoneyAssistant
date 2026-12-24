import { inTauri, onAndroid } from "./db.ts";
import type { ScannedPdf } from "./bills/files.ts";

/**
 * Mailboxes that bills are read from: Gmail (gmail.ts) and Outlook.com (outlook.ts). Each has its
 * own sign-in and its own card rows in Settings; the scan itself (bills/scan.ts) is common.
 */

/**
 * Mail needs the desktop app (Rust side); in a plain browser it is never connected. On Android
 * the bills arrive through the synced database instead.
 */
export const mailAvailable = inTauri && !onAndroid;

export interface MailPdf extends ScannedPdf {
  /** Saved by this scan; false when the file was already here. */
  fresh: boolean;
}

export interface ScannedMessage {
  messageId: string;
  /** When the mailbox received the message, ms since 1970 (UTC). */
  receivedMs: number;
  from: string | null;
  subject: string | null;
  pdfs: MailPdf[];
}

export interface ScanResult {
  messages: ScannedMessage[];
  /** More messages matched than one scan takes; the next one goes on without these. */
  truncated: boolean;
  /** Labels or folders from the settings that the mailbox does not have (renamed or deleted there). */
  missingFolders: string[];
}

/** One scan of the labels or folders chosen when it started. */
export interface MailScan {
  /** A folder or the account is new: look back as far as the first scan does. */
  fromStart: boolean;
  /** Messages with PDFs received after `after`, without those in `skip`; the PDFs are saved in bills/. */
  read(after: Date, dbPath: string, skip: Iterable<string>): Promise<ScanResult>;
  /** Everything was read. */
  done(): void;
}

export interface MailSource {
  id: "gmail" | "outlook";
  /** Setting in the database: when the last complete scan started (ISO). */
  lastScanKey: string;
  /** Connected, with at least one label or folder chosen. */
  ready(): Promise<boolean>;
  start(): MailScan;
  /** What to tell the user about `missingFolders`. */
  missing(names: string): string;
}

/** A scan that took all it may and left some mails for the next one. */
export interface Unfinished {
  /** Where it started (ISO). */
  after: string;
  /** The messages it looked at: those without a bill are in no database, and would come again. */
  seen: string[];
}

const UNFINISHED_KEY = "money.mailUnfinished";
type Saved = Partial<Record<MailSource["id"], Unfinished & { dbPath: string }>>;

function loadSaved(): Saved {
  try {
    return (JSON.parse(localStorage.getItem(UNFINISHED_KEY) ?? "{}") as Saved | null) ?? {};
  } catch {
    return {};
  }
}

/** The unfinished scan of a mailbox into this database, or null. */
export function loadUnfinished(id: MailSource["id"], dbPath: string): Unfinished | null {
  const u = loadSaved()[id];
  return u?.dbPath === dbPath && typeof u.after === "string" && Array.isArray(u.seen) ? { after: u.after, seen: u.seen } : null;
}

/** Keeps it on this computer until the mailbox is read to the end (null). */
export function saveUnfinished(id: MailSource["id"], dbPath: string, unfinished: Unfinished | null): void {
  const saved = loadSaved();
  if (unfinished) saved[id] = { ...unfinished, dbPath };
  else if (saved[id]?.dbPath === dbPath) delete saved[id];
  else return;
  localStorage.setItem(UNFINISHED_KEY, JSON.stringify(saved));
}
