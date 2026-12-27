import type { BillPdf } from "./pdf.ts";
import { hub3Slips } from "./slips.ts";

/**
 * Reads a photo of a paper bill (JPG, PNG, WebP) in the web view, like a PDF: zxing looks for
 * the PDF417 barcode of the HUB3 payment slip, and the text (due date, fallback without a
 * barcode) comes from `ocr`, the OCR of the desktop app (src-tauri/src/ocr.rs), when there is
 * one. Everything runs locally.
 */

/** Longest side the photo is read at: a 12 MP phone photo keeps every barcode module. */
const MAX_SIDE = 4000;
/**
 * zxing finds a PDF417 only when it is nearly level (a few degrees), and a photo taken by hand is
 * often tilted more: these turns (3° apart, nearest first) are tried when the photo as taken has
 * none. A photo without a slip costs them all, about three seconds.
 */
export const DESKEW_ANGLES = [3, 6, 9, 12, 15, 18, 21, 24].flatMap((a) => [-a, a]);

/** Pixel size of an image drawn with its longest side at most `max`. */
export function fitSize(width: number, height: number, max: number): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * The photo decoded upright, as the camera meant it (EXIF orientation). WebView2 takes
 * `imageOrientation: "from-image"`; a WebKit (macOS) that rejects the option decodes through an
 * <img>, which applies the orientation itself.
 */
export async function decodeImage(bytes: Uint8Array): Promise<ImageBitmap> {
  const blob = new Blob([bytes.slice()]);
  try {
    return await createImageBitmap(blob, { imageOrientation: "from-image" });
  } catch (e) {
    if (typeof Image === "undefined") throw e;
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return await createImageBitmap(img);
    } catch {
      throw e;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

/** HUB3 records of the payment slips in a photo, turned by `angles` degrees when there is none as taken. */
export async function photoSlips(bitmap: ImageBitmap, angles: readonly number[] = DESKEW_ANGLES): Promise<string[]> {
  const image = pixels(bitmap, MAX_SIDE, 0);
  let slips = await hub3Slips(image);
  // Uneven light and grain on paper: once more with a global threshold and denoising.
  if (!slips.length) slips = await hub3Slips(image, { binarizer: "GlobalHistogram", tryDenoise: true });
  for (const angle of angles) {
    if (slips.length) break;
    slips = await hub3Slips(pixels(bitmap, MAX_SIDE, angle));
  }
  return slips;
}

export async function readBillImage(bytes: Uint8Array, ocr?: () => Promise<string | null>): Promise<BillPdf> {
  const bitmap = await decodeImage(bytes);
  let slips: string[];
  try {
    slips = await photoSlips(bitmap);
  } finally {
    bitmap.close();
  }
  // Without text the barcode still makes the bill; only the due date waits for the user.
  const text = ocr ? ((await ocr().catch(() => null)) ?? "") : "";
  return { hub3Raw: slips[0] ?? null, hub3Raws: slips, text };
}

/** The photo's pixels, longest side at most `max`, turned by `angle` degrees (on white). */
export function pixels(bitmap: ImageBitmap, max: number, angle: number): ImageData {
  const { width, height } = fitSize(bitmap.width, bitmap.height, max);
  const rad = (angle * Math.PI) / 180;
  const [cos, sin] = [Math.abs(Math.cos(rad)), Math.abs(Math.sin(rad))];
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * cos + height * sin);
  canvas.height = Math.ceil(width * sin + height * cos);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Slika se ne može otvoriti.");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(rad);
  ctx.drawImage(bitmap, -width / 2, -height / 2, width, height);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  canvas.width = canvas.height = 0;
  return image;
}
