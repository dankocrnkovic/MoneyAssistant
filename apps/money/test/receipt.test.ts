import { describe, expect, it, vi } from "vitest";
import { parseHub3, type FiscalQr } from "@money/core";
import { readReceiptPhoto } from "../src/bills/receipt.ts";

const photo = new Uint8Array([1]);
const qr: FiscalQr = { jir: null, zki: "abc", date: "2026-12-21", time: "14:58", amount: 1234 };
const fails = (message: string) => () => Promise.reject(new Error(message));

describe("readReceiptPhoto", () => {
  it("returns the QR code and the text", async () => {
    expect(await readReceiptPhoto(photo, async () => "UKUPNO 12,34", async () => qr))
      .toEqual({ qr, slip: null, text: "UKUPNO 12,34", ocr: true, ocrFailed: false });
  });

  it("keeps the QR code when the OCR fails", async () => {
    expect(await readReceiptPhoto(photo, fails("OCR"), async () => qr))
      .toEqual({ qr, slip: null, text: "", ocr: true, ocrFailed: true });
  });

  it("keeps the text when the web view cannot open the photo (HEIC)", async () => {
    expect(await readReceiptPhoto(photo, async () => "UKUPNO 12,34", fails("decode")))
      .toEqual({ qr: null, slip: null, text: "UKUPNO 12,34", ocr: true, ocrFailed: false });
  });

  it("tells about the error when nothing was read", async () => {
    await expect(readReceiptPhoto(photo, fails("OCR"), async () => null)).rejects.toThrow("OCR");
    await expect(readReceiptPhoto(photo, async () => null, fails("decode"))).rejects.toThrow("decode");
  });

  it("without OCR on this system, the QR code alone is fine", async () => {
    expect(await readReceiptPhoto(photo, async () => null, async () => qr))
      .toEqual({ qr, slip: null, text: "", ocr: false, ocrFailed: false });
  });

  it("looks for a payment slip only without a QR code, and keeps it when the OCR fails", async () => {
    const slip = parseHub3(["HRVHUB30", "EUR", "000000000004250", "", "", "", "PRIMJER OSIGURANJE", "", "", "HR1210010051863000160", "HR63", "1-2", "", "Premija"].join("\n"));
    const readSlip = vi.fn(async () => slip);
    expect(await readReceiptPhoto(photo, fails("OCR"), async () => null, readSlip)).toEqual({ qr: null, slip, text: "", ocr: true, ocrFailed: true });
    expect(await readReceiptPhoto(photo, async () => "", async () => qr, readSlip)).toMatchObject({ qr, slip: null });
    expect(readSlip).toHaveBeenCalledOnce();
  });
});
