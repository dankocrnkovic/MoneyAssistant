import { invoke, isTauri } from "@tauri-apps/api/core";
import { parseFiscalQr, parseHub3, type FiscalQr, type Hub3 } from "@money/core";
import { toBase64 } from "./files.ts";
import { decodeImage, DESKEW_ANGLES, photoSlips, pixels } from "./image.ts";
import { readBarcodes } from "./zxing.ts";
import { onAndroid } from "../db.ts";

/**
 * Reads a photo of a fiscal receipt in the web view: zxing looks
 * for the fiscal QR code, or without one for the barcode of a payment slip, and the text comes from the OCR of the desktop app (`receipt_ocr` in
 * src-tauri/src/ocr.rs). Everything runs locally; the dialog keeps a
 * reduced copy of the photo with the saved expense.
 */
export interface ReceiptPhoto {
  qr: FiscalQr | null;
  /** The payment slip in the photo, looked for when there is no fiscal QR code. */
  slip: Hub3 | null;
  text: string;
  /** False when this system has no OCR (the browser in development, Linux). */
  ocr: boolean;
  /** The OCR gave an error; the QR code or the slip was read. */
  ocrFailed: boolean;
}

/**
 * The photo's text from the app's OCR (Windows, macOS, ML Kit on Android); null without one.
 * Android's IPC sends no raw bytes, so there the photo goes as base64.
 */
export async function receiptOcr(bytes: Uint8Array): Promise<string | null> {
  if (!isTauri()) return null;
  if (onAndroid) return invoke<string | null>("receipt_ocr_data", { data: await toBase64(new Blob([bytes.slice()])) });
  return invoke<string | null>("receipt_ocr", bytes);
}

/**
 * The QR code (or the payment slip) and the text, each read on its own: when one fails, the other still fills the form
 * (a HEIC photo from the gallery opens in ML Kit but not in the web view). Fails only when
 * nothing could be read because of an error.
 */
export async function readReceiptPhoto(bytes: Uint8Array, ocr = receiptOcr, readQr = fiscalQr, readSlip = paymentSlip): Promise<ReceiptPhoto> {
  const codes = async () => {
    const qr = await readQr(bytes);
    return { qr, slip: qr ? null : await readSlip(bytes).catch(() => null) };
  };
  const [code, text] = await Promise.allSettled([codes(), ocr(bytes)]);
  const found = code.status === "fulfilled" ? code.value : { qr: null, slip: null };
  if (text.status === "rejected") {
    if (!found.qr && !found.slip) throw text.reason;
    return { ...found, text: "", ocr: true, ocrFailed: true };
  }
  if (code.status === "rejected" && !text.value?.trim()) throw code.reason;
  return { ...found, text: text.value ?? "", ocr: text.value !== null, ocrFailed: false };
}

/** Turns tried for a slip here: fewer than for a bill, since most photos are receipts without one. */
const SLIP_ANGLES = DESKEW_ANGLES.filter((a) => Math.abs(a) <= 9);

/** The first payment slip in the photo. */
async function paymentSlip(bytes: Uint8Array): Promise<Hub3 | null> {
  const bitmap = await decodeImage(bytes);
  try {
    const [raw] = await photoSlips(bitmap, SLIP_ANGLES);
    return raw ? parseHub3(raw) : null;
  } finally {
    bitmap.close();
  }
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
