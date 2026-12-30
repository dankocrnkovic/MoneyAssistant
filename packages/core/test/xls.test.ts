import { describe, expect, it } from "vitest";
import { isXls, readXls, XlsError } from "../src/xls.ts";
import { xlsFile, type Cell } from "./xlsFile.ts";

const ROWS: Cell[][] = [
  ["Promet kroz račun"],
  [],
  [{ date: "2026-12-01" }, "Žuta šalica", 12, 6.4, null, -0.1, { formula: "čaša" }],
  [{ date: "2026-12-01 09:05:07" }, "abc", 1234.5],
];
const READ = [
  { line: 1, fields: ["Promet kroz račun"] },
  { line: 3, fields: ["2026-12-01", "Žuta šalica", "12", "6.40", "", "-0.10", "čaša"] },
  { line: 4, fields: ["2026-12-01 09:05:07", "abc", "1234.50"] },
];

describe("readXls", () => {
  it("reads texts, numbers, dates and results of formulas, from small and ordinary sectors", () => {
    expect(readXls(xlsFile(ROWS))).toEqual([READ]);
    expect(readXls(xlsFile(ROWS, { small: true }))).toEqual([READ]);
  });
  it("reads a text that goes on in the next record with letters of another width", () => {
    expect(readXls(xlsFile([["Kupovina primjer", "Čaj"]], { breakAt: 5 }))[0][0].fields).toEqual(["Kupovina primjer", "Čaj"]);
  });
  it("refuses a damaged file instead of going round in it", () => {
    const file = xlsFile(ROWS);
    expect(isXls(file)).toBe(true);
    expect(isXls(new Uint8Array([0x50, 0x4b, 3, 4]))).toBe(false);
    for (const length of [8, 100, 600, 1500, 2100]) expect(() => readXls(file.slice(0, length)), String(length)).toThrow(XlsError);
    const loop = file.slice();
    // The stream's first sector points at itself.
    loop.set([3, 0, 0, 0], 512 + 3 * 4);
    expect(() => readXls(loop)).toThrow(XlsError);
  });
});
