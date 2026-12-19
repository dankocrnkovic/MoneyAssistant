import { describe, expect, it } from "vitest";
import { joinTextItems, type TextItemLike } from "../src/bills/text.ts";

/** An item at x on line y, 10 units high, 5 units per character. */
const item = (str: string, x: number, y = 700, hasEOL = false): TextItemLike =>
  ({ str, transform: [10, 0, 0, 10, x, y], width: str.length * 5, hasEOL });

describe("joinTextItems", () => {
  it("joins pieces that touch and spaces pieces with a gap", () => {
    // "Datum dospije" + "ć" + "a: 18.12.2026", drawn side by side, then a gap before "EUR".
    const items = [item("Datum dospije", 0), item("ć", 65), item("a: 18.12.2026", 70), item("EUR", 150)];
    expect(joinTextItems(items)).toBe("Datum dospijeća: 18.12.2026 EUR");
  });

  it("breaks lines on hasEOL and on a new baseline", () => {
    const items = [item("Ukupno", 0, 700, true), item("46,48", 0, 680), item("Rok", 0, 660)];
    expect(joinTextItems(items)).toBe("Ukupno\n46,48\nRok");
  });

  it("does not double spaces already in the text", () => {
    expect(joinTextItems([item("Iznos ", 0), item("12,00", 40)])).toBe("Iznos 12,00");
  });
});
