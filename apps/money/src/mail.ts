import { inTauri, onMobile } from "./db.ts";
import type { ScannedPdf } from "./bills/files.ts";

/**
 * Mailboxes that bills are read from: Gmail (gmail.ts) and Outlook.com (outlook.ts), up to five
 * accounts of each. Every account has its own sign-in and its own block in Settings; the scan
 * itself (bills/scan.ts) is common.
 */

/** Mail needs the app (Rust side); in a plain browser it is never connected. */
export const mailAvailable = inTauri;
/** Outlook.com signs in only on computers so far. */
export const outlookAvailable = mailAvailable && !onMobile;

/** A connected account. */
export interface MailAccount {
  /** Its place in this app ("gmail", "gmail-2"); after a disconnect another account can take it. */
  id: string;
  email: string | null;
}

/** What is remembered of an account on this computer, also after it is disconnected. */
export interface AccountSettings {
  /** null: from versions with one account, which did not say whose the labels are. */
  email: string | null;
  /** The account from those versions: its last scan is stored under a name without the address. */
  first?: boolean;
}

/** Finds an account's settings: by address, or for the first place those without one. */
export function settingsOf<T extends AccountSettings>(all: readonly T[], account: MailAccount, provider: "gmail" | "outlook"): T | undefined {
  const email = account.email?.toLowerCase();
  return all.find((s) => s.email !== null && s.email.toLowerCase() === email)
    ?? (account.id === provider ? all.find((s) => s.email === null) : undefined);
}

/** What tells an account's scans from those of the others ("" or ":ana@example.com"). */
export const scanSuffix = (s: AccountSettings | undefined, account: MailAccount) =>
  (s?.first || !account.email ? "" : `:${account.email.toLowerCase()}`);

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
  /** A label, a folder or the account is new here: look back as far as the first scan does. */
  fromStart: boolean;
  /** Messages with PDFs received after `after`, without those in `skip`; the PDFs are saved in bills/. */
  read(after: Date, dbPath: string, skip: Iterable<string>): Promise<ScanResult>;
  /** Everything was read. */
  done(): void;
}

/** One connected account, for the scan. */
export interface MailSource {
  id: string;
  /** Which account, for the user (its address). */
  name: string;
  /**
   * Setting in the database: when the last complete scan started (ISO). It syncs, so it can be another
   * device's, which may read other labels: a scan goes by `lastScanHere` too.
   */
  lastScanKey: string;
  /** Connected, with at least one label or folder chosen. */
  ready(): Promise<boolean>;
  start(): MailScan;
  /** What to tell the user about `missingFolders`. */
  missing(names: string): string;
}

const SCANNED_KEY = "money.mailScanned";
/** By the replica id of the database, then by mailbox. */
type Scanned = Record<string, Record<MailSource["id"], string | undefined> | undefined>;

function loadScanned(): Scanned {
  try {
    return (JSON.parse(localStorage.getItem(SCANNED_KEY) ?? "{}") as Scanned | null) ?? {};
  } catch {
    return {};
  }
}

/** When this device last read the mailbox to the end into this database (ISO), or null. */
export function lastScanHere(id: MailSource["id"], replica: string): string | null {
  const at = loadScanned()[replica]?.[id];
  return typeof at === "string" ? at : null;
}

export function saveScanHere(id: MailSource["id"], replica: string, at: string): void {
  const all = loadScanned();
  localStorage.setItem(SCANNED_KEY, JSON.stringify({ ...all, [replica]: { ...all[replica], [id]: at } }));
}

/** A scan that took all it may and left some mails for the next one. */
export interface Unfinished {
  /** Where it started (ISO). */
  after: string;
  /** The messages it looked at: those without a bill are in no database, and would come again. */
  seen: string[];
}

const UNFINISHED_KEY = "money.mailUnfinished";
type Saved = Record<MailSource["id"], (Unfinished & { dbPath: string }) | undefined>;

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
