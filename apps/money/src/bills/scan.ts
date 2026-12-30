import { billFieldsFromHub3, dueDateNear, extractBillText, isPayableText } from "@money/core";
import { addInboxBill, getInboxBill, getSetting, getSyncMeta, knownMessageIds, reconcileBills, restoreBillOfFile, setSetting, unusedFiles, type Db, type InboxBill, type NewInboxBill } from "@money/db";
import { gmailSources } from "../gmail.ts";
import { lastScanHere, loadUnfinished, saveScanHere, saveUnfinished, type MailSource } from "../mail.ts";
import { outlookSources } from "../outlook.ts";
import { billOcr, billPdf, discardPdfs, importBillFiles, importPickedFiles, isBillImage, type ImportedFile } from "./files.ts";
import type { BillPdf } from "./pdf.ts";

/**
 * Bills from mail: mails under the bill labels (Gmail) or in the bill folders (Outlook.com) →
 * their PDFs (saved next to the database by the Rust side) → barcode and text read here →
 * inbox_bill, linked to a recurring item when the learned rules match. PDFs that turn out not to
 * be bills are deleted again. Runs at startup and from Settings.
 */

/** The connected mailboxes; for a provider whose accounts cannot be read, one that says why. */
async function mailSources(): Promise<MailSource[]> {
  const unreadable = (name: string) => (error: unknown): MailSource[] => [{
    id: name, name, lastScanKey: "", missing: (names) => names, ready: () => Promise.reject(error), start: () => { throw error; },
  }];
  return (await Promise.all([gmailSources().catch(unreadable("Gmail")), outlookSources().catch(unreadable("Outlook.com"))])).flat();
}

/** Whether there is a mailbox to scan. */
export async function mailReady(): Promise<boolean> {
  return (await Promise.all((await mailSources()).map((s) => s.ready().catch(() => false)))).includes(true);
}

/**
 * The first scan looks this far back: some issuers bill every two months or less often (gas),
 * and paid old bills teach the rules for the new ones.
 */
export const FIRST_SCAN_DAYS = 180;
/** Later scans overlap the previous one, for mails labelled or moved late. */
const OVERLAP_DAYS = 3;

export interface ScanSummary {
  /** Mails looked at (new since the last scan). */
  messages: number;
  /** Bills stored by this scan (as stored; see also `paid` and `linked`). */
  bills: InboxBill[];
  /** Open bills found paid in the register by this scan (new or from earlier scans). */
  paid: number;
  /** Open bills linked by rules learned during this scan. */
  linked: number;
  /** PDFs that are not bills (no payment slip, no IBAN and amount). */
  notBills: number;
  /** PDFs that could not be read. */
  failed: { file: string; error: string }[];
  /** Labels or folders from the settings that the mailbox does not have. */
  missingFolders: string[];
  /** More mails than one scan takes: the next one goes on from there. */
  truncated: boolean;
}

/** What the scan needs from outside; replaced in tests. */
export interface ScanDeps {
  pdfBytes: (dbPath: string, path: string) => Promise<Uint8Array>;
  readPdf: (bytes: Uint8Array) => Promise<BillPdf>;
  discard: (dbPath: string, paths: readonly string[]) => Promise<void>;
}

const defaultDeps: ScanDeps = {
  pdfBytes: billPdf,
  // pdf.js and zxing load only when there is something to read.
  readPdf: async (bytes) => (await import("./pdf.ts")).readBillPdf(bytes),
  discard: discardPdfs,
};

/** A photo of a paper bill: barcode in the web view, text by the desktop OCR when given. */
const readImage = async (bytes: Uint8Array, ocr?: () => Promise<string | null>) =>
  (await import("./image.ts")).readBillImage(bytes, ocr);

/**
 * The bills in one PDF of a mail: one per payment slip (some PDFs carry several, e.g. gas
 * installments for two months), or one from the text when there is no barcode; empty when the PDF
 * holds no payment details. Each slip after the first gets its own key (sha256#2, …), and its due
 * date is the one written after its description.
 */
/** Where a PDF came from: a mail or a file the user added (source "file"). */
export interface BillOrigin {
  messageId: string | null;
  receivedMs: number;
  from: string | null;
  subject: string | null;
  source?: "gmail" | "file";
}

export function billsFromPdf(message: BillOrigin, pdf: { path: string | null; sha256: string }, read: BillPdf): NewInboxBill[] {
  const text = extractBillText(read.text);
  const raws = read.hub3Raws ?? (read.hub3Raw ? [read.hub3Raw] : []);
  const slips = raws.map((raw) => ({ raw, fields: billFieldsFromHub3(raw) })).filter((s) => s.fields !== null);
  const base = {
    source: message.source ?? "gmail",
    messageId: message.messageId,
    receivedAt: new Date(message.receivedMs).toISOString(),
    sender: message.from,
    subject: message.subject,
    filePath: pdf.path,
  };
  if (!slips.length) {
    if (!isPayableText(text)) return [];
    return [{
      ...base, fileSha256: pdf.sha256, hub3Raw: null, payeeName: null, iban: text.iban, model: text.model,
      reference: text.reference, description: null, amount: text.amount, dueDate: text.dueDate, extractedBy: "text",
    }];
  }
  return slips.map(({ raw, fields }, i) => ({
    ...base,
    fileSha256: i === 0 ? pdf.sha256 : `${pdf.sha256}#${i + 1}`,
    hub3Raw: raw,
    payeeName: fields!.payeeName,
    iban: fields!.iban,
    model: fields!.model,
    reference: fields!.reference,
    description: fields!.description,
    amount: fields!.amount,
    // The barcode has no due date: the one after the slip's description, else (one slip) the bill's.
    dueDate: dueDateNear(read.text, fields!.description) ?? (slips.length === 1 ? text.dueDate : null),
    extractedBy: "hub3",
  }));
}

/** Where a scan starts: shortly before the last complete scan, or `FIRST_SCAN_DAYS` back the first time. */
export function scanStart(lastScan: string | null, now: Date): Date {
  const last = lastScan ? new Date(lastScan) : null;
  if (last && !Number.isNaN(last.getTime())) return new Date(last.getTime() - OVERLAP_DAYS * 86_400_000);
  return new Date(now.getTime() - FIRST_SCAN_DAYS * 86_400_000);
}

/**
 * The earlier of two last scans, null when either is missing. The one in the database can be of
 * another device; the one of this device can be later than what an older backup, opened now, holds.
 */
const earlier = (a: string | null, b: string | null) => (a && b ? (a < b ? a : b) : null);

export interface ScanOptions {
  /** Look back this many days instead of since the last scan (mails already stored are skipped). */
  days?: number;
  deps?: ScanDeps;
  now?: Date;
}

/**
 * Scans one mailbox. One scan takes only so many mails (200, src-tauri/src/mail.rs); when there are
 * more, the next one starts where this one did, without those already looked at.
 */
export async function scanMail(
  db: Db, dbPath: string, source: MailSource, { days, deps = defaultDeps, now = new Date() }: ScanOptions = {},
): Promise<ScanSummary> {
  const scan = source.start();
  const { replicaId: replica } = await getSyncMeta(db);
  const back = days ?? (scan.fromStart ? FIRST_SCAN_DAYS : undefined);
  const start = back !== undefined
    ? new Date(now.getTime() - back * 86_400_000)
    : scanStart(earlier(await getSetting(db, source.lastScanKey), lastScanHere(source.id, replica)), now);
  const unfinished = loadUnfinished(source.id, dbPath);
  const after = unfinished && new Date(unfinished.after) < start ? new Date(unfinished.after) : start;
  const seen = new Set(unfinished?.seen);
  const result = await scan.read(after, dbPath, new Set([...await knownMessageIds(db), ...seen]));
  const summary: ScanSummary = {
    messages: result.messages.length, bills: [], paid: 0, linked: 0, notBills: 0, failed: [],
    missingFolders: result.missingFolders, truncated: result.truncated,
  };
  /** Saved by this scan and read without trouble. */
  const read: string[] = [];
  // Oldest first, so a paid older bill teaches its rule before the newer bills of that payee.
  for (const message of [...result.messages].sort((a, b) => a.receivedMs - b.receivedMs)) {
    seen.add(message.messageId);
    for (const pdf of message.pdfs) {
      try {
        const bills = billsFromPdf(message, pdf, await deps.readPdf(await deps.pdfBytes(dbPath, pdf.path)));
        if (!bills.length) summary.notBills++;
        for (const bill of bills) {
          const stored = await addInboxBill(db, bill);
          if (stored) summary.bills.push(stored);
        }
        if (pdf.fresh) read.push(pdf.path);
      } catch (e) {
        summary.failed.push({ file: pdf.fileName, error: e instanceof Error ? e.message : String(e) });
      }
    }
  }
  await discardUnused(db, dbPath, read, deps);
  // Bills paid in the meantime, and bills the rules learned in this scan now match.
  const reconciled = await reconcileBills(db);
  summary.paid = reconciled.paid;
  summary.linked = reconciled.linked;
  const ids = new Set(summary.bills.map((b) => b.id));
  summary.bills = (await Promise.all([...ids].map((id) => getInboxBill(db, id)))).filter((b) => b !== null);
  if (result.truncated) {
    saveUnfinished(source.id, dbPath, { after: after.toISOString(), seen: [...seen] });
  } else {
    saveUnfinished(source.id, dbPath, null);
    await setSetting(db, source.lastScanKey, now.toISOString());
    saveScanHere(source.id, replica, now.toISOString());
    scan.done();
  }
  return summary;
}

/** Deletes those of the files that no bill was made from: other PDFs, and second copies of a bill. */
async function discardUnused(db: Db, dbPath: string, paths: readonly string[], deps: ScanDeps): Promise<void> {
  const unused = await unusedFiles(db, paths);
  // A file that stays does no harm.
  if (unused.length) await deps.discard(dbPath, unused).catch((e) => console.warn("PDFs that are not bills not deleted", e));
}

/** What came of one mailbox: its summary, or why it could not be read. */
export interface MailRun {
  source: MailSource;
  summary?: ScanSummary;
  error?: unknown;
}

/** A message about one mailbox; with several, whose it is. */
export const aboutRun = (runs: readonly MailRun[], run: MailRun, text: string) => (runs.length > 1 ? `${run.source.name}: ${text}` : text);

/** Two scans at once would save and delete the same files. */
let previous: Promise<unknown> = Promise.resolve();

/** Scans every connected mailbox, one after the other; trouble with one does not stop the others. */
export function scanAllMail(
  db: Db, dbPath: string, options: ScanOptions = {}, sources?: readonly MailSource[],
): Promise<MailRun[]> {
  const all = async () => {
    const runs: MailRun[] = [];
    for (const source of sources ?? await mailSources()) {
      try {
        if (await source.ready()) runs.push({ source, summary: await scanMail(db, dbPath, source, options) });
      } catch (error) {
        runs.push({ source, error });
      }
    }
    return runs;
  };
  const run = previous.then(all);
  previous = run.catch(() => undefined);
  return run;
}

/** The scan at startup: the bills found, or null when no mailbox is connected. */
export async function scanOnStartup(db: Db, dbPath: string): Promise<InboxBill[] | null> {
  const runs = await scanAllMail(db, dbPath);
  for (const r of runs) if (r.error) console.warn("Mail scan failed", r.source.id, r.error);
  return runs.length ? runs.flatMap((r) => r.summary?.bills ?? []) : null;
}

// ---------- Bills added by hand: PDFs and photos ----------

export interface ImportSummary {
  /** Files given (PDFs and photos). */
  files: number;
  /** Bills stored. */
  bills: InboxBill[];
  /** Bills already stored before (same PDF and slip). */
  duplicates: number;
  /** Bills that were ignored and are open again, because their file was added again. */
  restored: number;
  /** Files without payment details. */
  notBills: number;
  failed: { file: string; error: string }[];
  /** Open bills found paid, and linked by rules, after the import. */
  paid: number;
  linked: number;
}

/**
 * A bill file to read: its bytes on demand, where its copy is saved (null when not saved), its
 * key. `read` reads it when it is not a PDF (a photo); PDFs go to the PDF reader.
 */
export interface PdfInput {
  fileName: string;
  path: string | null;
  sha256: string;
  /** Used as the bill's "received" date (the file's modification time). */
  receivedMs: number;
  bytes: () => Promise<Uint8Array>;
  read?: () => Promise<BillPdf>;
}

/** Reads bills added by hand (PDFs, photos) exactly like PDFs from mail, then reconciles. */
export async function importBillPdfs(
  db: Db, inputs: readonly PdfInput[], readPdf: ScanDeps["readPdf"] = defaultDeps.readPdf,
): Promise<ImportSummary> {
  const summary: ImportSummary = { files: inputs.length, bills: [], duplicates: 0, restored: 0, notBills: 0, failed: [], paid: 0, linked: 0 };
  for (const input of [...inputs].sort((a, b) => a.receivedMs - b.receivedMs)) {
    try {
      const origin: BillOrigin = { messageId: null, receivedMs: input.receivedMs, from: null, subject: input.fileName, source: "file" };
      const read = input.read ? await input.read() : await readPdf(await input.bytes());
      const bills = billsFromPdf(origin, { path: input.path, sha256: input.sha256 }, read);
      if (!bills.length) summary.notBills++;
      for (const bill of bills) {
        const stored = await addInboxBill(db, bill);
        if (stored) summary.bills.push(stored);
        else if (bill.fileSha256 && await restoreBillOfFile(db, bill.fileSha256)) summary.restored++;
        else summary.duplicates++;
      }
    } catch (e) {
      summary.failed.push({ file: input.fileName, error: e instanceof Error ? e.message : String(e) });
    }
  }
  const reconciled = await reconcileBills(db);
  summary.paid = reconciled.paid;
  summary.linked = reconciled.linked;
  summary.bills = (await Promise.all(summary.bills.map((b) => getInboxBill(db, b.id)))).filter((b) => b !== null);
  return summary;
}

/**
 * Desktop app: files by path (drag and drop, file dialog) → copies in bills/ → bills. Photos get
 * their text from the OCR built into Windows or macOS.
 */
export async function importBillPaths(db: Db, dbPath: string, paths: readonly string[]): Promise<ImportSummary> {
  return importSaved(db, dbPath, await importBillFiles(dbPath, paths));
}

/** Phone or tablet: files picked in the web view → copies in bills/ → bills, like importBillPaths. */
export async function importBillPicked(db: Db, dbPath: string, files: readonly File[]): Promise<ImportSummary> {
  return importSaved(db, dbPath, await importPickedFiles(dbPath, files));
}

async function importSaved(db: Db, dbPath: string, files: readonly ImportedFile[]): Promise<ImportSummary> {
  const inputs: PdfInput[] = files.filter((f) => f.pdf).map((f) => {
    const path = f.pdf!.path;
    const bytes = () => billPdf(dbPath, path);
    return {
      fileName: f.fileName, path, sha256: f.pdf!.sha256, receivedMs: f.modifiedMs || Date.now(), bytes,
      read: isBillImage(path) ? async () => readImage(await bytes(), () => billOcr(dbPath, path)) : undefined,
    };
  });
  const summary = await importBillPdfs(db, inputs);
  summary.files = files.length;
  summary.failed.unshift(...files.filter((f) => f.error).map((f) => ({ file: f.fileName, error: f.error! })));
  return summary;
}

/** Browser (development): File objects read in memory, photos without OCR; the file is not saved. */
export async function importBillBlobs(db: Db, files: readonly File[]): Promise<ImportSummary> {
  const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf" || isBillImage(f.name));
  const inputs: PdfInput[] = await Promise.all(pdfs.map(async (f) => {
    const bytes = new Uint8Array(await f.arrayBuffer());
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return {
      fileName: f.name, path: null, sha256: [...digest].map((b) => b.toString(16).padStart(2, "0")).join(""),
      receivedMs: f.lastModified || Date.now(), bytes: async () => bytes,
      read: isBillImage(f.name) ? () => readImage(bytes) : undefined,
    };
  }));
  const summary = await importBillPdfs(db, inputs);
  summary.files = files.length;
  summary.failed.unshift(...files.filter((f) => !pdfs.includes(f)).map((f) => ({ file: f.name, error: "Nije PDF ni fotografija (JPG, PNG, WebP)." })));
  return summary;
}
