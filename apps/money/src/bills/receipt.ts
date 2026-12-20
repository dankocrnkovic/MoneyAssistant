import { invoke, isTauri } from "@tauri-apps/api/core";
import { parseFiscalQr, type FiscalQr } from "@money/core";
import { pixels } from "./image.ts";
import { readBarcodes } from "./zxing.ts";
import { onAndroid } from "../db.ts";

/**
 * Reads a photo of a fiscal receipt in the web view (docs/06-ai-racuni.md, phase A): zxing looks
 * for the fiscal QR code, and the text comes from the OCR of the desktop app (`receipt_ocr` in
 * src-tauri/src/ocr.rs). Everything runs locally; nothing is saved.
 */
export interface ReceiptPhoto {
  qr: FiscalQr | null;
  text: string;
  /** False when this system has no OCR (the browser in development, systems other than Windows). */
  ocr: boolean;
}

/**
 * The photo's text from the app's OCR; null without one. Android has none yet (ML Kit comes in
 * phase 3 of docs/07-android.md), so the photo is not sent there at all.
 */
export async function receiptOcr(bytes: Uint8Array): Promise<string | null> {
  if (!isTauri() || onAndroid) return null;
  return invoke<string | null>("receipt_ocr", bytes);
}

export async function readReceiptPhoto(bytes: Uint8Array, ocr = receiptOcr): Promise<ReceiptPhoto> {
  const [qr, text] = await Promise.all([fiscalQr(bytes), ocr(bytes)]);
  return { qr, text: text ?? "", ocr: text !== null };
}

/** The fiscal QR in the photo: first at a size zxing reads quickly, then at full detail. */
async function fiscalQr(bytes: Uint8Array): Promise<FiscalQr | null> {
  const bitmap = await createImageBitmap(new Blob([bytes.slice()]), { imageOrientation: "from-image" });
  try {
    for (const max of [1600, 4000]) {
      const results = await readBarcodes(pixels(bitmap, max, 0), { formats: ["QRCode"], tryHarder: true, maxNumberOfSymbols: 4 });
      for (const r of results) {
        const qr = r.isValid ? parseFiscalQr(r.text) : null;
        if (qr) return qr;
      }
      if (Math.max(bitmap.width, bitmap.height) <= max) break;
    }
    return null;
  } finally {
    bitmap.close();
  }
}
