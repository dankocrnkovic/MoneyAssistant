import { decodeHub3Bytes, parseHub3 } from "@money/core";
import type { ReaderOptions } from "zxing-wasm/full";
import { readBarcodes } from "./zxing.ts";

/**
 * HUB3 records of the payment slips in an image (a rendered PDF page or a photo), top to bottom:
 * PDF417 barcodes that hold a valid HUB3 record. Runs locally (zxing in WebAssembly).
 */
export async function hub3Slips(image: ImageData, options: ReaderOptions = {}): Promise<string[]> {
  const results = await readBarcodes(image, { formats: ["PDF417"], tryHarder: true, maxNumberOfSymbols: 8, ...options });
  const slips = results
    // Photos give partial reads too (failed checksum, no bytes): only whole symbols count.
    .filter((r) => r.isValid && r.bytes)
    .sort((a, b) => a.position.topLeft.y - b.position.topLeft.y)
    // The bytes, not r.text: zxing guesses a charset, HUB3 prescribes UTF-8.
    .map((r) => (r.bytes.length ? decodeHub3Bytes(r.bytes) : r.text))
    .filter((text) => parseHub3(text) !== null);
  // In a photo zxing may find one symbol twice (at two scales): one slip is one bill.
  return [...new Set(slips)];
}
