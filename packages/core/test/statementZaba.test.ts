import { describe, expect, it } from "vitest";
import { merchantKey, merchantName, readStatement, readStatementFile } from "../src/statement.ts";
import { readZabaTexts } from "../src/statementZaba.ts";
import { xlsFile, type Cell } from "./xlsFile.ts";

// Every shop, person, account and amount here is made up.
const HEAD = ["Datum", "Referencija", "Opis", "Uplata", "Isplata", "Saldo", "Valuta"];
const day = (d: number) => ({ date: `2026-12-${String(d).padStart(2, "0")}` });
const sheet = (rows: Cell[][]) => [["Prometi za razdoblje od 30.11.2026 do 30.12.2026"], ["Račun: HR0000000000000000000"], [], [], HEAD, ...rows];
const buy = (shop: string) => `Kupovina ${shop} iva primjer `;

describe("readZabaTexts", () => {
  const read = (...texts: string[]) => readZabaTexts(texts).map((x) => [x.party, x.transfer, x.description.split(" · ")[1] ?? ""]);

  it("finds the shop of a card payment, without the city, the holder and the branch", () => {
    expect(read(
      buy("trgovina p-0123 zagreb hr"), buy("pekarnica kod mosta uz zagreb hr"), buy("primjer.com dublin 4 ie"), buy("www ulaznice hr zagreb hr"),
      buy("dm pm 000 zagreb hr"), "Kupovina oblak ireland dublin 4 ie iva primjer usd 6,25 tečaj zaba 29.12.2026. 1 eur = 1.000000 usd ",
      "Kupovina papirnica split hr pero drugi ", "Kupovina alat doo buzin hr iva primjer b000000000000001 ",
    )).toEqual([
      ["Trgovina", false, ""], ["Pekarnica Kod Mosta Uz", false, ""], ["primjer.com", false, ""], ["Www Ulaznice HR", false, ""],
      ["DM", false, ""], ["Oblak Ireland", false, "USD 6,25"],
      ["Papirnica", false, ""], ["Alat doo", false, ""],
    ]);
    expect(read(buy("trgovina primjer zagreb hr"))[0][0]).toBe("Trgovina Primjer");
  });

  it("tells bills from money sent to people and own accounts", () => {
    const by = "Kreditni transfer nacionalni u eurima on-line bankarstvom (m-zaba)";
    expect(read(
      `${by} struja primjer d.o.o. hr0000000000000000001 elec hr01 000-111-2 obveza za 11.2026 `,
      `${by} zavod za primjere hr0000000000000000002 hr63 5924-1 dopunsko `,
      `${by} ana primjer hr0000000000000000003 prijenos na moj račun `,
      "Kreditni transfer nac. u eurima on-line bankarstvom (mobilne aplikacije) - izipay ana primjer hr0000000000000000003 kava ",
      "Izvršenje trajnog naloga br. 17 ana primjer hr0000000000000000003 hr99 stanarina ",
      buy("revolut**0000* dublin ie"),
      "Troškovi učinjeni mastercard karticom ",
    )).toEqual([
      ["Struja Primjer d.o.o.", false, "obveza za 11.2026"], ["Zavod Za Primjere", false, "dopunsko"], ["Ana Primjer", true, "prijenos na moj račun"],
      ["Ana Primjer", true, "kava"], ["Ana Primjer", true, "stanarina"], ["Revolut**0000*", true, ""], ["Troškovi Učinjeni Mastercard Karticom", true, ""],
    ]);
  });

  it("finds who paid, also where nothing marks the end of the name", () => {
    expect(read(
      "Osobno primanje isplaćeno u cijelosti firma primjer d.o.o. sala hr69 40002-000-100 plaća za 11.2026 ",
      "Nagrada firma primjer d.o.o. sala hr69 40002-000-270 nagrada 2026 ",
      "M-zaba uplata ana primjer za kino ",
      "Uplata banka primjer d.d. hr05 160000000-0000000000 keks pay - pero p šalje iva p za \"ručak\" ",
    )).toEqual([
      ["Firma Primjer d.o.o.", false, "plaća za 11.2026"], ["Firma Primjer d.o.o.", false, "nagrada"], ["Ana Primjer", true, "za kino"],
      ["Pero P", true, 'KEKS Pay "ručak"'],
    ]);
  });

  it("gives the same shop one key, whatever its branch", () => {
    const [a, b] = readZabaTexts([buy("trgovina p-0123 zagreb hr"), buy("trgovina p-0456 split hr")]);
    expect(merchantKey(a.party)).toBe(merchantKey(b.party));
    expect(merchantName(a.party)).toBe("Trgovina");
  });
});

describe("readStatementFile", () => {
  const rows: Cell[][] = [
    [day(1), "B001", buy("trgovina zagreb hr"), 0, 6.4, 93.6, "EUR"],
    [day(2), "I002", "Osobno primanje isplaćeno u cijelosti firma d.o.o. sala hr69 1-2 plaća ", 1000.5, 0, 1094.1, "EUR"],
    [day(3), "B003", buy("trgovina zagreb hr"), 0, -1, 1095.1, "EUR"],
    [day(3), "B004", buy("kiosk zagreb hr"), 0, 5, 7, "USD"],
  ];

  it("knows the bank by the columns, in an .xls file and as text", () => {
    const s = readStatementFile(xlsFile(sheet(rows)), "EUR");
    expect(s).toMatchObject({ format: "zaba", from: "2026-12-01", to: "2026-12-03", startBalance: 10000, endBalance: 109510, gaps: [], unread: [] });
    expect(s.left.currencies).toEqual(["USD"]);
    expect(s.rows.map((r) => [r.date, r.amount, r.party, r.fingerprint, r.line])).toEqual([
      ["2026-12-01", -640, "Trgovina", "zaba|B001|-640", 6], ["2026-12-02", 100050, "Firma d.o.o.", "zaba|I002|100050", 7],
      ["2026-12-03", 100, "Trgovina", "zaba|B003|100", 8],
    ]);
    const text = [HEAD.join(";"), `01.12.2026.;B001;${buy("trgovina zagreb hr")};0;6,40;93,60;EUR`].join("\n");
    expect(readStatement(text, "EUR").rows[0]).toMatchObject({ date: "2026-12-01", amount: -640, fingerprint: "zaba|B001|-640" });
  });

  it("follows balances of one day in any order, and tells when a row is missing", () => {
    const [a, b, c] = rows;
    const mixed = [a, [day(2), ...c.slice(1)], b];
    expect(readStatementFile(xlsFile(sheet(mixed)), "EUR")).toMatchObject({ gaps: [], startBalance: 10000, endBalance: 109510 });
    expect(readStatementFile(xlsFile(sheet([a, c])), "EUR").gaps).toEqual([{ from: "2026-12-01", to: "2026-12-03" }]);
  });

  it("does without the balance when it cannot be read", () => {
    const s = readStatementFile(xlsFile(sheet(rows.slice(0, 2).map((r) => r.map((c, i) => (i === 5 ? "***" : c))))), "EUR");
    expect(s).toMatchObject({ startBalance: null, endBalance: null, gaps: [] });
  });

  it("says when the file is something else", () => {
    expect(() => readStatementFile(xlsFile([["Popis", "za kupovinu"]]), "EUR")).toThrow("Ova datoteka nije izvod");
    expect(() => readStatementFile(xlsFile(sheet(rows)).slice(0, 700), "EUR")).toThrow("Ova datoteka nije izvod");
    expect(() => readStatementFile(xlsFile(sheet(rows.slice(3))), "EUR")).toThrow("Izvod je u valuti USD, a račun u EUR.");
  });
});
