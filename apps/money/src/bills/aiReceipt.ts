import {
  aiReceiptFields, askAboutReceipt, linesByCategory, parseAiReceipt, readReceipt, slipFields,
  type AiReceipt, type ReceiptFields, type ReceiptLines,
} from "@money/core";
import type { CategoryOption } from "@money/db";
import { aiAsk, AiFailure } from "../ai.ts";
import type { AiUse } from "../aiModels.ts";
import { decodeImage, fitSize } from "./image.ts";
import { readReceiptPhoto, type ReceiptPhoto } from "./receipt.ts";

/** Longest side of the photo sent: small print of a long receipt stays readable. */
const MAX_SIDE = 2048;

/**
 * The photo as sent: smaller, upright and saved again as JPEG, which also drops what the camera
 * wrote into it (place, time, device). Base64.
 */
export async function reducedPhoto(bytes: Uint8Array): Promise<string> {
  const bitmap = await decodeImage(bytes);
  try {
    const { width, height } = fitSize(bitmap.width, bitmap.height, MAX_SIDE);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    const url = canvas.toDataURL("image/jpeg", 0.85);
    canvas.width = canvas.height = 0;
    return url.slice(url.indexOf(",") + 1);
  } finally {
    bitmap.close();
  }
}

/** Sends the photo with the names to choose from to the provider; throws an AiFailure. */
export async function askAi(
  provider: string, use: AiUse, bytes: Uint8Array, categories: readonly CategoryOption[], payees: readonly { id: string; name: string }[],
  ask = aiAsk, prepare = reducedPhoto,
): Promise<AiReceipt> {
  const { question, codes } = askAboutReceipt(categories, payees);
  const image = await prepare(bytes).catch(() => {
    throw new AiFailure("image");
  });
  const answer = await ask(provider, use, question, image);
  let receipt: AiReceipt | null;
  try {
    receipt = parseAiReceipt(answer, codes);
  } catch {
    throw new AiFailure("response");
  }
  if (!receipt) throw new AiFailure("not_receipt");
  return receipt;
}

export interface ReceiptReading {
  /** What was read on the device; null when that failed and only the AI read the receipt. */
  photo: ReceiptPhoto | null;
  fields: ReceiptFields;
  /** Set when the AI read the receipt. */
  ai: {
    receipt: AiReceipt;
    lines: ReceiptLines;
    /** Without a QR code or slip: a total or date read differently on the device. */
    localTotal: ReceiptFields["total"];
    localDate: ReceiptFields["date"];
  } | null;
  /** Why the AI did not, when it was asked. */
  aiError: unknown;
}

/**
 * Reads the photo on the device and, when `ask` is given, with the AI at the same time. The AI
 * only adds: without its answer the receipt is read as always. Fails only when neither read it.
 * `skip` settles when the user no longer waits for the AI; the photo is sent by then.
 */
export async function readReceiptWithAi(
  bytes: Uint8Array, ask: (() => Promise<AiReceipt>) | null, readLocal: (bytes: Uint8Array) => Promise<ReceiptPhoto> = readReceiptPhoto,
  skip?: Promise<null>,
): Promise<ReceiptReading> {
  const [device, answer] = await Promise.allSettled([readLocal(bytes), ask ? (skip ? Promise.race([ask(), skip]) : ask()) : null]);
  const receipt = answer.status === "fulfilled" ? answer.value : null;
  const aiError: unknown = answer.status === "rejected" ? answer.reason : null;
  if (device.status === "rejected" && !receipt) throw device.reason;

  const photo = device.status === "fulfilled" ? device.value : null;
  const qr = photo?.qr ?? null;
  const printed = readReceipt(photo?.text ?? "", qr);
  const local = photo?.slip ? slipFields(photo.slip, printed) : printed;
  if (!receipt) return { photo, fields: local, ai: null, aiError };

  const fields = aiReceiptFields(receipt, qr, local);
  const differs = <T,>(own: T | null, ai: T | null) => (own !== null && ai !== null && own !== ai ? own : null);
  return {
    photo,
    fields,
    ai: {
      receipt,
      lines: linesByCategory(receipt.items, fields.total ?? receipt.items.reduce((s, i) => s + i.amount, 0)),
      localTotal: local.slip || qr?.amount != null ? null : differs(local.total, receipt.total),
      localDate: local.slip || qr?.date ? null : differs(local.date, receipt.date),
    },
    aiError: null,
  };
}
