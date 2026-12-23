import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { hub3Slips } from "./slips.ts";
import { joinTextItems } from "./text.ts";

/**
 * Reads a bill PDF in the web view (docs/05-pametni-racuni.md): pdf.js renders each page and
 * zxing (WebAssembly) looks for the PDF417 barcode of a HUB3 payment slip; the page text is
 * collected too (due date, fallback without a barcode). Everything runs locally: the pdf.js
 * worker and the zxing .wasm (zxing.ts) are served by the app itself, never from a CDN.
 */

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface BillPdf {
  /** Text of the first HUB3 barcode exactly as encoded, or null when the PDF has none. */
  hub3Raw: string | null;
  /**
   * Every HUB3 barcode in the PDF, in page order and top to bottom: some issuers put several
   * slips on one page (gas installments for two months).
   */
  hub3Raws?: string[];
  /** Text of the pages read, lines separated by "\n". */
  text: string;
}

/** Render scale: 4 = 288 dpi, about 2.9 px per barcode module at the standard 0.254 mm. */
const SCALE = 4;
const MAX_PAGES = 4;

/** Pages to read, in order: the slip is usually on the first or the last page. */
export function pageOrder(count: number, max: number): number[] {
  const order: number[] = [];
  for (let lo = 1, hi = count; lo <= hi && order.length < max; lo++, hi--) {
    order.push(lo);
    if (hi !== lo && order.length < max) order.push(hi);
  }
  return order;
}

export async function readBillPdf(bytes: Uint8Array, maxPages = MAX_PAGES): Promise<BillPdf> {
  // pdf.js takes ownership of the buffer it is given; keep the caller's bytes intact.
  const task = getDocument({ data: bytes.slice() });
  const pdf = await task.promise;
  try {
    const texts = new Map<number, string>();
    const slips = new Map<number, string[]>();
    for (const n of pageOrder(pdf.numPages, maxPages)) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      texts.set(n, joinTextItems(content.items.filter((i) => "str" in i)));
      slips.set(n, await barcodesOnPage(page));
      page.cleanup();
    }
    const byPage = <T,>(m: Map<number, T>) => [...m.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
    const hub3Raws = [...new Set(byPage(slips).flat())];
    return { hub3Raw: hub3Raws[0] ?? null, hub3Raws, text: byPage(texts).join("\n") };
  } finally {
    await task.destroy();
  }
}

/** Draws the pages of a PDF one below the other in `into`, as wide as it is. */
export async function drawPdf(bytes: Uint8Array, into: HTMLElement, signal: AbortSignal): Promise<void> {
  const task = getDocument({ data: bytes.slice() });
  try {
    const pdf = await task.promise;
    into.replaceChildren();
    for (let n = 1; n <= pdf.numPages && !signal.aborted; n++) {
      const page = await pdf.getPage(n);
      const width = into.clientWidth * Math.min(window.devicePixelRatio || 1, 2);
      const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvas, viewport }).promise;
      if (!signal.aborted) into.append(canvas);
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
}

type Page = Awaited<ReturnType<Awaited<ReturnType<typeof getDocument>["promise"]>["getPage"]>>;

/** HUB3 records of the payment slips on a page, top to bottom. */
async function barcodesOnPage(page: Page): Promise<string[]> {
  const viewport = page.getViewport({ scale: SCALE });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return [];
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, viewport }).promise;
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  canvas.width = canvas.height = 0;
  return hub3Slips(image);
}
