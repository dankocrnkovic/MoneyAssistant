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
  /** More messages matched than one call takes; call again without these to continue. */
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
