import { describe, expect, it } from "vitest";
import { isTellingKey, merchantKey, readStatementFile } from "../src/statement.ts";
import { readPbzText } from "../src/statementPbz.ts";
import { xlsFile, type Cell } from "./xlsFile.ts";

// Every shop, person, account and amount here is made up.
const HEAD = ["DATUM", "VRSTA TRANSAKCIJE", "OPIS PLAĆANJA", "IZNOS", "VALUTA"];
const at = (d: number) => ({ date: `2026-12-${String(d).padStart(2, "0")} 01:00:00` });
const sheet = (rows: Cell[][]) => [[], ["", "TRANSAKCIJSKI RAČUN:"], ["", "HR0000000000000000000"], ["", "OD:", "DO:"], [" ", "17.12.2026", "30.12.2026"], [], HEAD, ...rows];
const ROWS: Cell[][] = [
  [at(30), "POS plaćanje", "REZERVACIJA POS PLAĆANJE TRGOVINA        ZAGREB          HR", -30, " EUR "],
  [at(29), "POS plaćanje", "PBZ POS PBZ1TRGOVINA ZAGREB", -12.2, " EUR "],
  [at(29), "POS plaćanje", "PBZ POS PBZ1TRGOVINA ZAGREB", -12.2, " EUR "],
  [at(21), "Plaća/Mirovina", "iva primjer-BOŽIĆNICA", 400, " EUR "],
  [at(18), "Ostalo", "za ručak", 80, " EUR "],
];

describe("readPbzText", () => {
  it("finds the shop of a card payment", () => {
    const shop = (text: string) => readPbzText("POS plaćanje", text);
    expect(shop("PBZ POS PBZ1TRGOVINA ZAGREB")).toEqual({ party: "Trgovina", description: "Trgovina", transfer: false });
    expect(shop("POS KIOSK NA UGLU VELIKA GORICA").party).toBe("Kiosk Na Uglu");
    expect(shop("POS KIOSK").party).toBe("Kiosk");
    expect(shop("POS Revolut**0000* Dublin")).toMatchObject({ party: "Revolut**0000*", transfer: true });
  });
  it("remembers a choice for the kind when nobody is named", () => {
    const [a, b] = ["PBZ ATM PBZ POSLOVNICA PRIMJER 1 ZAGREB", "PBZ ATM TRG SPLIT"].map((x) => readPbzText("Isplata ATM", x));
    expect(a).toEqual({ party: "Podizanje gotovine", description: "Podizanje gotovine · PBZ POSLOVNICA PRIMJER 1 ZAGREB", transfer: true });
    expect(b.party).toBe(a.party);
    expect(readPbzText("Plaća/Mirovina", "iva primjer-BOŽIĆNICA")).toMatchObject({ party: "Plaća ili Mirovina", transfer: false });
    expect(readPbzText("#WithPay uplata", "Plaćeno preko #withPAY")).toMatchObject({ party: "#WithPay uplata", transfer: true });
    const remembered = ["Isplata ATM", "Plaća/Mirovina", "#WithPay uplata"].map((kind) => isTellingKey(merchantKey(readPbzText(kind, "").party)));
    // #withPAY is someone else each time.
    expect(remembered).toEqual([true, true, false]);
  });
  it("asks about money of which only the message is known", () => {
    expect(readPbzText("Ostalo", "za ručak")).toEqual({ party: "za ručak", description: "za ručak", transfer: true });
    expect(readPbzText("Ostalo", "")).toMatchObject({ party: "Ostalo", transfer: true });
  });
});

describe("readStatementFile", () => {
  it("knows PBZ by the columns, and leaves out what is only reserved", () => {
    const s = readStatementFile(xlsFile(sheet(ROWS)), "EUR");
    expect(s).toMatchObject({ format: "pbz", from: "2026-12-18", to: "2026-12-29", startBalance: null, endBalance: null, gaps: [], unread: [], left: { pending: 1 } });
    expect(s.rows.map((r) => [r.date, r.amount, r.party])).toEqual([
      ["2026-12-29", -1220, "Trgovina"], ["2026-12-29", -1220, "Trgovina"], ["2026-12-21", 40000, "Plaća ili Mirovina"], ["2026-12-18", 8000, "za ručak"]]);
    expect(new Set(s.rows.map((r) => r.fingerprint)).size).toBe(4);
  });
  it("gives a row the same fingerprint in another period", () => {
    const [all, part] = [ROWS, ROWS.slice(3)].map((r) => readStatementFile(xlsFile(sheet(r)), "EUR").rows.map((x) => x.fingerprint));
    expect(all.slice(2)).toEqual(part);
  });
  it("names the lines it cannot read", () => {
    expect(readStatementFile(xlsFile(sheet([...ROWS, [at(17), "Ostalo", "x", "abc", "EUR"], ["Ukupno"]])), "EUR").unread).toEqual([13]);
    expect(() => readStatementFile(xlsFile(sheet(ROWS.slice(0, 1))), "EUR")).toThrow("Na izvodu nema proknjiženih stavki.");
  });
});
