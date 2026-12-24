import { invoke } from "@tauri-apps/api/core";
import { t } from "../i18n/index.ts";

/**
 * Bill files in bills/ next to the database: PDFs from mail, PDFs and photos added by hand, and
 * receipt photos. Thin wrappers over src-tauri/src/bills.rs, files.rs and ocr.rs.
 */

export interface ScannedPdf {
  fileName: string;
  /** Relative to the database folder, e.g. bills/2026/<id>-0-racun.pdf. */
  path: string;
  sha256: string;
  size: number;
}

/** The bytes of a saved bill PDF, for reading its barcode. */
export async function billPdf(dbPath: string, path: string): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer>("bill_pdf", { dbPath, path }));
}

/**
 * Text of a saved bill photo by the OCR built into Windows or macOS (src-tauri/src/ocr.rs),
 * lines joined with "\n"; null where the system has none.
 */
export function billOcr(dbPath: string, path: string): Promise<string | null> {
  return invoke<string | null>("bill_ocr", { dbPath, path });
}

/** Saves the reduced photo of an expense's receipt (JPEG, base64) in bills/. */
export function saveReceiptPhoto(dbPath: string, data: string): Promise<ScannedPdf> {
  return invoke<ScannedPdf>("receipt_save", { dbPath, data });
}

/** Deletes PDFs a mail scan has just saved that are not bills. */
export function discardPdfs(dbPath: string, paths: readonly string[]): Promise<void> {
  return invoke<void>("mail_discard", { dbPath, paths: [...paths] });
}

/** Opens a saved bill file (PDF or photo) in the system's viewer for it. */
export function openBillPdf(dbPath: string, path: string): Promise<void> {
  return invoke<void>("bill_open", { dbPath, path });
}

/** A bill the user added by hand (PDF or photo; drag and drop, file dialog), as bill_import saved it. */
export interface ImportedFile {
  fileName: string;
  /** The saved copy under bills/, when the file was taken. */
  pdf: ScannedPdf | null;
  /** When the file was last modified (ms since 1970): used as the bill's "received" date. */
  modifiedMs: number;
  /** Why the file was not taken (Croatian). */
  error: string | null;
}

/** Copies bill files (PDFs and photos, by path) into bills/ next to the database, for reading as bills. */
export function importBillFiles(dbPath: string, paths: readonly string[]): Promise<ImportedFile[]> {
  return invoke<ImportedFile[]>("bill_import", { dbPath, paths: [...paths] });
}

/** Kinds of bill files the app reads: PDFs, and photos of paper bills as phone cameras save them. */
export const BILL_FILE_EXTENSIONS = ["pdf", "jpg", "jpeg", "png", "webp"];

/** Whether a bill file is a photo (by its name), not a PDF. */
export function isBillImage(name: string): boolean {
  return /\.(jpe?g|png|webp)$/i.test(name);
}

/** The system file dialog for picking one or more bills (PDFs, photos); empty when cancelled. */
export async function pickBillFiles(): Promise<string[]> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({
    multiple: true,
    directory: false,
    filters: [{ name: t("Računi (PDF, fotografije)"), extensions: BILL_FILE_EXTENSIONS }],
  });
  return picked === null ? [] : Array.isArray(picked) ? picked : [picked];
}
