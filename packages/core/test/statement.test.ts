import { describe, expect, it } from "vitest";
import { decodeStatement, isTellingKey, merchantKey, merchantName, parseCsv, parseStatementAmount, readStatement } from "../src/statement.ts";

// Every statement here is made up.
const HEAD = "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance";
const csv = (...rows: string[]) => [HEAD, ...rows].join("\n");
const card = (at: string, name: string, amount: string, balance = "", state = "COMPLETED") =>
  `Card Payment,Current,${at},${state === "PENDING" ? "" : at},${name},${amount},0.00,EUR,${state},${balance}`;
const move = (at: string, name: string, amount: string, balance = "") => `Transfer,Current,${at},${at},${name},${amount},0.00,EUR,COMPLETED,${balance}`;

const bytes = (...b: number[]) => new Uint8Array(b);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

describe("decodeStatement", () => {
  it("reads UTF-8, UTF-16 and Windows-1250", () => {
    expect(decodeStatement(bytes(0xef, 0xbb, 0xbf, ...ascii("a"), 0xc4, 0x8d))).toBe("ač");
    expect(decodeStatement(bytes(0xff, 0xfe, 0x61, 0, 0x0d, 0x01))).toBe("ač");
    expect(decodeStatement(bytes(0xe8, 0xe6, 0x9e, 0x9a, 0xf0))).toBe("čćžšđ");
  });
});

describe("parseCsv", () => {
  it("keeps separators, quotes and line breaks inside quotes, and counts the lines", () => {
    expect(parseCsv('a;"b;""c"""\r\n"d\ne";f\r\n\r\ng;h\r\n', ";")).toEqual([
      { fields: ["a", 'b;"c"'], line: 1 }, { fields: ["d\ne", "f"], line: 2 }, { fields: ["g", "h"], line: 5 },
    ]);
  });
});

describe("parseStatementAmount", () => {
  it("reads the ways banks write an amount", () => {
    for (const [text, cents] of [
      ["-12.34", -1234], ["-12,34", -1234], ["-90", -9000], ["38.6", 3860], ["1.234,56", 123456], ["1,234.56", 123456],
      ["\u221212,34", -1234], ["12,34-", -1234], ["(12.34)", -1234], ["1\u00a0234,56", 123456], ["+5", 500], ["0", 0],
    ] as const) expect(parseStatementAmount(text), text).toBe(cents);
    expect(["", "abc", "1.234", "12-5"].map(parseStatementAmount)).toEqual([null, null, null, null]);
  });
});

describe("readStatement", () => {
  const original = csv(
    card("2026-12-01 00:25:29", "Kiosk Primjer", "-90.00", "910.00"),
    card("2026-12-02 09:05:07", '"Trgovina, Primjer"', "-38.60", "871.40"),
    move("2026-12-03 10:00:00", "Top-up by *0000", "300.00", "1171.40"),
  );
  // The same after a spreadsheet: no zeros in front, no decimals, another separator.
  const resaved = [
    HEAD.replaceAll(",", ";"),
    "Card Payment;Current;2026-12-01 0:25:29;2026-12-01 0:25:29;Kiosk Primjer;-90;0;EUR;COMPLETED;910",
    'Card Payment;Current;2026-12-02 9:05:07;2026-12-02 9:05:07;Trgovina, Primjer;-38,6;0;EUR;COMPLETED;871,4',
    "Transfer;Current;2026-12-03 10:00:00;2026-12-03 10:00:00;Top-up by *0000;300;0;EUR;COMPLETED;1171,4",
    "",
  ].join("\r\n");

  it("reads a statement and the same one saved in a spreadsheet alike", () => {
    const [a, b] = [readStatement(original, "EUR"), readStatement(resaved, "EUR")];
    expect(a.rows).toEqual(b.rows);
    expect(a.rows.map((r) => [r.date, r.description, r.amount, r.transfer])).toEqual([
      ["2026-12-01", "Kiosk Primjer", -9000, false], ["2026-12-02", "Trgovina, Primjer", -3860, false], ["2026-12-03", "Top-up by *0000", 30000, true],
    ]);
    expect(a).toMatchObject({ gaps: [], from: "2026-12-01", to: "2026-12-03", startBalance: 100000, endBalance: 117140, unread: [] });
  });

  it("finds the header below a title and columns in any order", () => {
    const s = readStatement("Izvod\nRačun;1\n\nBalance;State;Currency;Amount;Description;Completed Date;Started Date\n5;COMPLETED;eur;-1,5;A b;02.12.2026. 8:00;1. 12. 2026. 8:00", "EUR");
    expect(s.rows[0]).toMatchObject({ started: "2026-12-01 08:00", booked: "2026-12-02", amount: -150, line: 5 });
  });

  it("takes the fee from the amount and keeps the balance right", () => {
    const s = readStatement(csv(
      card("2026-12-01 08:00:00", "A", "-10.00", "90.00"),
      "ATM,Current,2026-12-02 08:00:00,2026-12-02 08:00:00,Cash withdrawal,-20.00,1.50,EUR,COMPLETED,68.50"), "EUR");
    expect(s.rows[1]).toMatchObject({ amount: -2150, fee: 150, transfer: true });
    expect(s).toMatchObject({ gaps: [], startBalance: 10000, endBalance: 6850 });
  });

  it("follows the balances from the newest row down, and says where a row is missing", () => {
    const rows = [card("2026-12-01 08:00:00", "A", "-10.00", "90.00"), card("2026-12-02 08:00:00", "B", "-10.00", "80.00"),
      card("2026-12-04 08:00:00", "C", "-10.00", "60.00")];
    const wanted = { gaps: [{ from: "2026-12-02", to: "2026-12-04" }], startBalance: 10000, endBalance: 6000 };
    expect(readStatement(csv(...rows), "EUR")).toMatchObject(wanted);
    expect(readStatement(csv(...rows.reverse()), "EUR")).toMatchObject(wanted);
  });

  it("leaves out what is not booked, cancelled, in another currency or of another product, and reports bad lines", () => {
    const s = readStatement(csv(
      card("2026-12-01 08:00:00", "A", "-1.00"),
      card("2026-12-02 08:00:00", "B", "-2.00", "", "PENDING"),
      card("2026-12-02 08:00:00", "C", "-3.00", "", "REVERTED"),
      card("2026-12-02 08:00:00", "D", "-4.00").replace("EUR", "USD"),
      card("2026-12-02 08:00:00", "E", "-5.00").replace("Current", "Savings"),
      card("2026-12-02 08:00:00", "F", "x"),
      card("2026-13-02 08:00:00", "G", "-1.00")), "EUR");
    expect(s.rows.map((r) => r.description)).toEqual(["A"]);
    expect(s.left).toEqual({ pending: 1, reverted: 1, currencies: ["USD"], products: ["Savings"] });
    expect(s.unread).toEqual([7, 8]);
    expect(s).toMatchObject({ startBalance: null, endBalance: null, gaps: [] });
  });

  it("knows a day from a month by the whole file, and does not guess", () => {
    const at = (d: string, e: string) => csv(`Card Payment,Current,${d},${d},A,-1,0,EUR,COMPLETED,`, `Card Payment,Current,${e},${e},A,-1,0,EUR,COMPLETED,`);
    expect(readStatement(at("03/04/2026", "25/04/2026"), "EUR").rows[0].date).toBe("2026-04-03");
    expect(readStatement(at("03/04/2026", "03/25/2026"), "EUR").rows[0].date).toBe("2026-03-04");
    expect(() => readStatement(at("03/04/2026", "05/04/2026"), "EUR")).toThrow(/što je dan/);
  });

  it("says why a file is refused", () => {
    expect(() => readStatement("Datum;Iznos\n1.1.2026.;5", "EUR")).toThrow(/nije izvod/);
    expect(() => readStatement(original, "USD")).toThrow("Izvod je u valuti EUR, a račun u USD.");
    expect(() => readStatement(csv(card("2026-12-02 08:00:00", "B", "-2.00", "", "PENDING")), "EUR")).toThrow(/nema proknjiženih/);
  });

  it("tells equal rows apart by their number", () => {
    const day = (name: string) => `Card Payment,Current,2026-12-01,2026-12-01,${name},-10,0,EUR,COMPLETED,`;
    const prints = readStatement(csv(day("Kiosk 12"), day("Kiosk 34"), day("Kafić")), "EUR").rows.map((r) => r.fingerprint);
    expect(prints).toEqual(["2026-12-01|-1000|kiosk", "2026-12-01|-1000|kiosk|2", "2026-12-01|-1000|kafic"]);
  });
});

describe("rounding up", () => {
  const up = (...rows: string[]) => readStatement(csv(...rows), "EUR").rows.filter((r) => r.roundUp).map((r) => r.amount);
  const SAVE = "To EUR Savings";
  it("is what follows a card payment and fills it up to a whole euro", () => {
    expect(up(
      card("2026-12-01 08:00:00", "A", "-9.40"), move("2026-12-01 08:00:01", SAVE, "-0.60"),
      card("2026-12-01 09:00:00", "B", "-12.00"), move("2026-12-01 09:00:02", SAVE, "-1.00"),
      card("2026-12-01 10:00:00", "C", "-0.50"), move("2026-12-01 10:00:00", SAVE, "-0.50"),
      // Doubled.
      card("2026-12-01 11:00:00", "D", "-3.20"), move("2026-12-01 11:00:00", SAVE, "-1.60"),
    )).toEqual([-60, -100, -50, -160]);
  });
  it("is found after a payment that is not booked yet, and on the edge of a statement", () => {
    expect(up(move("2026-12-01 00:00:01", SAVE, "-0.25"),
      card("2026-12-02 08:00:00", "A", "-9.40", "", "PENDING"), move("2026-12-02 08:00:01", SAVE, "-0.60"))).toEqual([-25, -60]);
  });
  it("is not a transfer of the user's own", () => {
    expect(up(
      card("2026-12-01 08:00:00", "A", "-9.40"), move("2026-12-01 08:00:01", SAVE, "-0.60"),
      move("2026-12-05 08:00:00", SAVE, "-50.00"), move("2026-12-05 09:00:00", "To Ana Primjer", "-0.60"),
    )).toEqual([-60]);
  });
});

describe("merchantKey and merchantName", () => {
  it.each([
    ["Dostavko*DOSTAVKO ZAQWX1PLM*Zagreb", "dostavko", "Dostavko"],
    ["PAYPAL *IGRAONICA", "igraonica", "Igraonica"],
    ["TRGOVINA PRIMJER 0123 d.o.o.", "trgovina primjer", "Trgovina Primjer"],
    ["Pekara Žličica", "pekara zlicica", "Pekara Žličica"],
    ["primjer.hr", "primjer.hr", "primjer.hr"],
    ["Transfer to Ana Primjer", "transfer to ana primjer", "Ana Primjer"],
    ["Top-up by *0000", "top-up by *0000", null],
  ])("%s", (text, key, name) => {
    expect(merchantKey(text)).toBe(key);
    expect(merchantName(text)).toBe(name);
  });
  it("remembers nothing for what names nobody", () => {
    expect(["transfer", "paypal", "top up", "", "ab", "eur 12"].map(isTellingKey)).toEqual(Array(6).fill(false));
    expect(["dostavko", "top-up by *0000", "transfer to ana primjer"].map(isTellingKey)).toEqual([true, true, true]);
  });
});
