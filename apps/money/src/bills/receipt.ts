import { invoke, isTauri } from "@tauri-apps/api/core";
import { parseFiscalQr, type FiscalQr } from "@money/core";
import { decodeImage, pixels } from "./image.ts";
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
  /** False when this system has no OCR (the browser in development, Linux). */
  ocr: boolean;
}

/**
 * The photo's text from the app's OCR (Windows, macOS, ML Kit on Android); null without one.
 * Android's IPC sends no raw bytes, so there the photo goes as base64.
 */
export async function receiptOcr(bytes: Uint8Array): Promise<string | null> {
  if (!isTauri()) return null;
  if (onAndroid) return invoke<string | null>("receipt_ocr_data", { data: await toBase64(bytes) });
  return invoke<string | null>("receipt_ocr", bytes);
}

/** Base64 of the bytes, without building a huge string by hand. */
function toBase64(bytes: Uint8Array): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error("Slika se ne može otvoriti."));
    reader.readAsDataURL(new Blob([bytes.slice()]));
  });
}

export async function readReceiptPhoto(bytes: Uint8Array, ocr = receiptOcr): Promise<ReceiptPhoto> {
  const [qr, text] = await Promise.all([fiscalQr(bytes), ocr(bytes)]);
  return { qr, text: text ?? "", ocr: text !== null };
}

/** The fiscal QR in the photo: first at a size zxing reads quickly, then at full detail. */
async function fiscalQr(bytes: Uint8Array): Promise<FiscalQr | null> {
  const bitmap = await decodeImage(bytes);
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
