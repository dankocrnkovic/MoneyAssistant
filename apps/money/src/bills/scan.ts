import { billFieldsFromHub3, dueDateNear, extractBillText, isPayableText } from "@money/core";
import { addInboxBill, getInboxBill, getSetting, knownMessageIds, reconcileBills, setSetting, type Db, type InboxBill, type NewInboxBill } from "@money/db";
import {
  billOcr, billPdf, gmailAvailable, gmailScan, gmailStatus, importBillFiles, isBillImage, loadGmailSettings, type ScanResult,
} from "../gmail.ts";
import type { BillPdf } from "./pdf.ts";

/**
 * Bills from Gmail (docs/05-pametni-racuni.md, step 4): mails under the bill labels → their PDFs
 * (saved next to the database by the Rust side) → barcode and text read here → inbox_bill, linked
 * to a recurring item when the learned rules match. Runs at startup and from Settings.
 */

/** Setting in the database: when the last complete scan started (ISO). */
export const LAST_SCAN_KEY = "gmail.lastScan";
/**
 * The first scan looks this far back: some issuers bill every two months or less often (gas),
 * and paid old bills teach the rules for the new ones.
 */
export const FIRST_SCAN_DAYS = 180;
/** Later scans overlap the previous one, for mails labelled late. */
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
  /** Labels from the settings that Gmail does not have. */
  missingLabels: string[];
  /** More mails than one scan takes: run again to continue. */
  truncated: boolean;
}

/** What the scan needs from outside; replaced in tests. */
export interface ScanDeps {
  scan: (labels: readonly string[], after: Date, dbPath: string, skip: Set<string>) => Promise<ScanResult>;
  pdfBytes: (dbPath: string, path: string) => Promise<Uint8Array>;
  readPdf: (bytes: Uint8Array) => Promise<BillPdf>;
}

const defaultDeps: ScanDeps = {
  scan: gmailScan,
  pdfBytes: billPdf,
  // pdf.js and zxing load only when there is something to read.
  readPdf: async (bytes) => (await import("./pdf.ts")).readBillPdf(bytes),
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
/** Where a PDF came from: a mail (Gmail scan) or a file the user added (source "file"). */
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

/** Where a scan starts: shortly before the last complete scan, or 60 days back the first time. */
export function scanStart(lastScan: string | null, now: Date): Date {
  const last = lastScan ? new Date(lastScan) : null;
  if (last && !Number.isNaN(last.getTime())) return new Date(last.getTime() - OVERLAP_DAYS * 86_400_000);
  return new Date(now.getTime() - FIRST_SCAN_DAYS * 86_400_000);
}

export interface ScanOptions {
  /** Look back this many days instead of since the last scan (mails already stored are skipped). */
  days?: number;
  deps?: ScanDeps;
  now?: Date;
}

export async function scanGmailBills(
  db: Db, dbPath: string, labels: readonly string[], { days, deps = defaultDeps, now = new Date() }: ScanOptions = {},
): Promise<ScanSummary> {
  const after = days !== undefined
    ? new Date(now.getTime() - days * 86_400_000)
    : scanStart(await getSetting(db, LAST_SCAN_KEY), now);
  const result = await deps.scan(labels, after, dbPath, await knownMessageIds(db));
  const summary: ScanSummary = {
    messages: result.messages.length, bills: [], paid: 0, linked: 0, notBills: 0, failed: [],
    missingLabels: result.missingLabels, truncated: result.truncated,
  };
  // Oldest first, so a paid older bill teaches its rule before the newer bills of that payee.
  for (const message of [...result.messages].sort((a, b) => a.receivedMs - b.receivedMs)) {
    for (const pdf of message.pdfs) {
      try {
        const bills = billsFromPdf(message, pdf, await deps.readPdf(await deps.pdfBytes(dbPath, pdf.path)));
        if (!bills.length) summary.notBills++;
        for (const bill of bills) {
          const stored = await addInboxBill(db, bill);
          if (stored) summary.bills.push(stored);
        }
      } catch (e) {
        summary.failed.push({ file: pdf.fileName, error: e instanceof Error ? e.message : String(e) });
      }
    }
  }
  // Bills paid in the meantime, and bills the rules learned in this scan now match.
  const reconciled = await reconcileBills(db);
  summary.paid = reconciled.paid;
  summary.linked = reconciled.linked;
  const ids = new Set(summary.bills.map((b) => b.id));
  summary.bills = (await Promise.all([...ids].map((id) => getInboxBill(db, id)))).filter((b) => b !== null);
  // A cut-short scan keeps its start, so the next one continues where this one stopped.
  if (!result.truncated) await setSetting(db, LAST_SCAN_KEY, now.toISOString());
  return summary;
}

/**
 * The scan at startup: only in the desktop app, with Gmail connected and at least one label
 * set; null when it does not run. Errors are the caller's (e.g. an expired sign-in).
 */
export async function scanOnStartup(db: Db, dbPath: string): Promise<ScanSummary | null> {
  if (!gmailAvailable) return null;
  const { labels } = loadGmailSettings();
  if (!labels.length || !(await gmailStatus()).connected) return null;
  return scanGmailBills(db, dbPath, labels);
}

// ---------- Bills added by hand: PDFs and photos ----------

export interface ImportSummary {
  /** Files given (PDFs and photos). */
  files: number;
  /** Bills stored. */
  bills: InboxBill[];
  /** Bills already stored before (same PDF and slip). */
  duplicates: number;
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
  const summary: ImportSummary = { files: inputs.length, bills: [], duplicates: 0, notBills: 0, failed: [], paid: 0, linked: 0 };
  for (const input of [...inputs].sort((a, b) => a.receivedMs - b.receivedMs)) {
    try {
      const origin: BillOrigin = { messageId: null, receivedMs: input.receivedMs, from: null, subject: input.fileName, source: "file" };
      const read = input.read ? await input.read() : await readPdf(await input.bytes());
      const bills = billsFromPdf(origin, { path: input.path, sha256: input.sha256 }, read);
      if (!bills.length) summary.notBills++;
      for (const bill of bills) {
        const stored = await addInboxBill(db, bill);
        if (stored) summary.bills.push(stored);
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
  const files = await importBillFiles(dbPath, paths);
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
