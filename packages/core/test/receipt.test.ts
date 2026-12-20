import { describe, expect, it } from "vitest";
import { fixOcrName, isValidOib, matchPayee, parseFiscalQr, payeeNameFromMerchant, readReceipt } from "../src/receipt.ts";

const JIR = "1a2b3c4d-1234-5678-9abc-def012345678";

describe("parseFiscalQr", () => {
  it("reads the JIR, date-time and the amount in cents", () => {
    expect(parseFiscalQr(`https://porezna.gov.hr/rn?jir=${JIR}&datv=20261220_1432&izn=1234`)).toEqual({
      jir: JIR, zki: null, date: "2026-12-20", time: "14:32", amount: 1234,
    });
  });

  it("reads the ZKI and an amount with a decimal comma (older receipts)", () => {
    const qr = parseFiscalQr("https://porezna.gov.hr/rn?zki=0123456789ABCDEF0123456789abcdef&datv=20210105_0905&izn=45,60");
    expect(qr).toMatchObject({ jir: null, zki: "0123456789abcdef0123456789abcdef", date: "2021-01-05", time: "09:05", amount: 4560 });
  });

  it("is null for other QR codes", () => {
    expect(parseFiscalQr("https://example.com/menu")).toBeNull();
    expect(parseFiscalQr("WIFI:S:Kafic;T:WPA;P:lozinka;;")).toBeNull();
  });
});

describe("isValidOib", () => {
  it("checks the control digit", () => {
    expect(isValidOib("12345678903")).toBe(true);
    expect(isValidOib("12345678904")).toBe(false);
    expect(isValidOib("1234567890")).toBe(false);
  });
});

const SHOP = `KONZUM plus d.o.o.
Marijana Čavića 1a, 10000 Zagreb
OIB: 12345678903
PJ 1234 Zagreb, Ilica 1
Račun br: 1234/PJ12/3
Datum: 20.12.2026 14:32:05
MLIJEKO Z BREGOV 2,8% 1L
2 x 1,29 2,58
KRUH POLUBIJELI 1,99
DETERDŽENT 9,77
UKUPNO EUR 14,34
Način plaćanja: KARTICE
PDV 25% 2,87 osnovica 11,47
Operater: Ana, OIB 98765432106
JIR: ${JIR}`;

const CAFE = `Caffe bar Ribica
Ribica, obrt za ugostiteljstvo, vl. Ivan Horvat
Trg bana Jelačića 5, Zagreb
OIB 55555555551
Račun 15/1/1 20.12.2026. u 9:05
Kava s mlijekom 2 x 2,20 4,40
Za platiti: 4,40 €
Gotovina 10,00
Povrat 5,60`;

describe("readReceipt", () => {
  it("reads a shop receipt", () => {
    const r = readReceipt(SHOP);
    expect(r).toMatchObject({
      merchant: "KONZUM plus d.o.o.", oib: "12345678903", date: "2026-12-20", time: "14:32", total: 1434,
      payment: "card", receiptNumber: "1234/PJ12/3", jir: JIR, conflicts: [],
    });
    expect(r.headerLines).toEqual(["KONZUM plus d.o.o."]);
  });

  it("reads a café receipt: the owner's line as the merchant, cash, not the change", () => {
    const r = readReceipt(CAFE);
    expect(r).toMatchObject({
      merchant: "Ribica, obrt za ugostiteljstvo, vl. Ivan Horvat", oib: "55555555551", date: "2026-12-20",
      time: "09:05", total: 440, payment: "cash", receiptNumber: "15/1/1",
    });
    expect(r.headerLines).toEqual(["Caffe bar Ribica", "Ribica, obrt za ugostiteljstvo, vl. Ivan Horvat"]);
  });

  it("prefers the QR and reports where the text differs", () => {
    const qr = parseFiscalQr(`https://porezna.gov.hr/rn?jir=${JIR}&datv=20261219_2010&izn=1443`);
    const r = readReceipt(SHOP, qr);
    expect(r).toMatchObject({ date: "2026-12-19", time: "20:10", total: 1443, conflicts: ["total", "date"] });
  });

  it("finds the total on the line after its label", () => {
    expect(readReceipt("Pekara\nUKUPNO\n3,50\nPDV 13% 0,40").total).toBe(350);
  });

  it("gives nulls for text that is not a receipt", () => {
    expect(readReceipt("")).toMatchObject({ merchant: null, oib: null, date: null, total: null, payment: null });
  });
});

describe("matchPayee", () => {
  const payees = [
    { name: "Konzum", usage: 40 }, { name: "Caffe bar Mlinar", usage: 3 }, { name: "Ribica", usage: 5 },
    { name: "Konzum Zagreb", usage: 1 }, { name: "Lidl", usage: 10 },
  ];
  it("finds the payee named in the header, the most used on a tie", () => {
    expect(matchPayee(["KONZUM plus d.o.o."], payees)?.name).toBe("Konzum");
    expect(matchPayee(["Caffe bar Ribica", "Ribica, obrt za ugostiteljstvo"], payees)?.name).toBe("Ribica");
  });
  it("does not match on generic words alone", () => {
    expect(matchPayee(["Caffe bar Sidro"], payees)).toBeNull();
    expect(matchPayee([], payees)).toBeNull();
  });
});

describe("payeeNameFromMerchant", () => {
  it("drops the legal form and the owner, and writes capitals as a name", () => {
    expect(payeeNameFromMerchant("KONZUM plus d.o.o.")).toBe("Konzum plus");
    expect(payeeNameFromMerchant("Ribica, obrt za ugostiteljstvo, vl. Ivan Horvat")).toBe("Ribica");
    expect(payeeNameFromMerchant("HEP ELEKTRA d.o.o.")).toBe("HEP Elektra");
    expect(payeeNameFromMerchant("LIDL HRVATSKA d.o.o. k.d.")).toBe("Lidl Hrvatska");
    expect(payeeNameFromMerchant(null)).toBeNull();
  });
});

describe("fixOcrName", () => {
  it("puts back a D read as [) and a zero in capitals, and leaves numbers alone", () => {
    expect(fixOcrName("Beyon[) d.o.o.")).toBe("Beyond d.o.o.");
    expect(fixOcrName("BEYON|) BAR")).toBe("BEYOND BAR");
    expect(fixOcrName("[)M drogerie")).toBe("DM drogerie");
    expect(fixOcrName("K0NZUM plus")).toBe("KONZUM plus");
    expect(fixOcrName("PJ 1001 Zagreb")).toBe("PJ 1001 Zagreb");
  });

  it("cleans the payee name and the header used for matching", () => {
    expect(payeeNameFromMerchant("Beyon[) d.o.o.")).toBe("Beyond");
    expect(payeeNameFromMerchant("CAFFE BAR \"SIDRO\"*")).toBe("Caffe BAR Sidro");
    expect(readReceipt("Beyon[) d.o.o.\nOIB 12345678903").headerLines).toEqual(["Beyond d.o.o."]);
  });
});
