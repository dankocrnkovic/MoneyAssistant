/**
 * Page text from pdf.js text items. Some PDFs (HEP bills, for one) draw a letter with a
 * diacritic as its own item, right next to the letters around it; joining every item with a
 * space then gives "Datum dospije ć a". A space goes only where the page has a gap.
 */
export interface TextItemLike {
  str: string;
  /** PDF transform [a, b, c, d, x, y]. */
  transform: number[];
  /** Width in page units. */
  width: number;
  hasEOL: boolean;
}

export function joinTextItems(items: readonly TextItemLike[]): string {
  let out = "";
  let prev: { end: number; y: number; size: number } | null = null;
  for (const item of items) {
    const [, , c, d, x, y] = item.transform;
    const size = Math.hypot(c, d) || 10;
    if (prev && out && !out.endsWith("\n")) {
      const sameLine = Math.abs(y - prev.y) < Math.max(size, prev.size) * 0.5;
      const gap = x - prev.end;
      if (!sameLine) out += "\n";
      else if (gap > Math.min(size, prev.size) * 0.15 && !out.endsWith(" ") && !item.str.startsWith(" ")) out += " ";
    }
    out += item.str;
    prev = { end: x + item.width, y, size };
    if (item.hasEOL) {
      out += "\n";
      prev = null;
    }
  }
  return out;
}
