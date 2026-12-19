import { describe, expect, it } from "vitest";
import { decodeHub3Bytes, formatHub3Reference, isValidIban, parseHub3 } from "../src/index.ts";

/** The example record from the HUB 3A specification (verzija 6, rujan 2022), page 10. */
const SPEC_FIELDS = [
  "HRVHUB30",
  "EUR",
  "000000000012355",
  "ŽELJKO SENEKOVIĆ",
  "IVANEČKA ULICA 125",
  "42000 VARAŽDIN",
  "2DBK d.d.",
  "ALKARSKI PROLAZ 13B",
  "21230 SINJ",
  "HR1210010051863000160",
  "HR01",
  "7269-68499637766-00019",
  "COST",
  "Troškovi za 1. mjesec",
];
const SPEC = SPEC_FIELDS.map((f) => `${f}\n`).join("");
const record = (patch: Record<number, string>, fields = SPEC_FIELDS) =>
  fields.map((f, i) => `${patch[i] ?? f}\n`).join("");

describe("parseHub3", () => {
  it("parses the specification example", () => {
    expect(parseHub3(SPEC)).toEqual({
      currency: "EUR",
      amount: 12355,
      payer: { name: "ŽELJKO SENEKOVIĆ", street: "IVANEČKA ULICA 125", place: "42000 VARAŽDIN" },
      payee: { name: "2DBK d.d.", street: "ALKARSKI PROLAZ 13B", place: "21230 SINJ" },
      iban: "HR1210010051863000160",
      model: "HR01",
      reference: "7269-68499637766-00019",
      purpose: "COST",
      description: "Troškovi za 1. mjesec",
      warnings: [],
    });
  });

  it("accepts CR LF, a missing final LF, a BOM and padding spaces", () => {
    const text = "\uFEFF" + SPEC_FIELDS.map((f, i) => (i === 6 ? `  ${f}   ` : f)).join("\r\n");
    const h = parseHub3(text);
    expect(h?.payee.name).toBe("2DBK d.d.");
    expect(h?.description).toBe("Troškovi za 1. mjesec");
    expect(h?.warnings).toEqual([]);
  });

  it("keeps empty optional fields empty", () => {
    const h = parseHub3(record({ 3: "", 4: "", 5: "", 10: "", 11: "", 12: "", 13: "" }));
    expect(h).toMatchObject({ payer: { name: "", street: "", place: "" }, model: "", reference: "", purpose: "", description: "" });
    expect(h?.warnings).toEqual([]);
  });

  it("treats missing trailing fields as empty, with a warning", () => {
    const h = parseHub3(SPEC_FIELDS.slice(0, 12).join("\n"));
    expect(h).toMatchObject({ reference: "7269-68499637766-00019", purpose: "", description: "" });
    expect(h?.warnings).toEqual(["Zapis ima 12 od 14 polja."]);
  });

  it("joins a description written over several lines", () => {
    const h = parseHub3(SPEC + "drugi red\n");
    expect(h?.description).toBe("Troškovi za 1. mjesec drugi red");
    expect(h?.warnings).toContain("Opis plaćanja je u više redaka.");
  });

  it("counts length in characters, not bytes", () => {
    // 30 characters with diacritics (more than 30 bytes) is still within the payer name limit.
    expect(parseHub3(record({ 3: "ČĆŽŠĐ".repeat(6) }))?.warnings).toEqual([]);
    expect(parseHub3(record({ 3: "A".repeat(31) }))?.warnings).toEqual(["Polje „platitelj” je dulje od 30 znakova."]);
  });

  it("reads open (zero) and large amounts", () => {
    expect(parseHub3(record({ 2: "000000000000000" }))?.amount).toBe(0);
    expect(parseHub3(record({ 2: "999999999999999" }))?.amount).toBe(999999999999999);
  });

  it("accepts an unpadded amount with a warning", () => {
    const h = parseHub3(record({ 2: "4648" }));
    expect(h?.amount).toBe(4648);
    expect(h?.warnings).toEqual(["Iznos nije zapisan s 15 znamenki."]);
  });

  it("rejects text that is not a HUB3 record", () => {
    expect(parseHub3("")).toBeNull();
    expect(parseHub3("https://example.com")).toBeNull();
    expect(parseHub3(record({ 0: "HRVHUB20" }))).toBeNull();
    expect(parseHub3(record({ 2: "123,55" }))).toBeNull();
    expect(parseHub3(record({ 2: "" }))).toBeNull();
    expect(parseHub3("HRVHUB30\nEUR")).toBeNull();
  });

  it("flags a non-EUR currency, a bad IBAN, model and purpose", () => {
    const h = parseHub3(record({ 1: "HRK", 9: "HR1210010051863000161", 10: "01", 12: "CO5T" }));
    expect(h).toMatchObject({ currency: "HRK", model: "HR01", purpose: "CO5T" });
    expect(h?.warnings).toEqual([
      "Valuta nije EUR nego HRK.",
      "IBAN primatelja HR1210010051863000161 nije ispravan.",
      "Model je zapisan bez oznake HR.",
      "Neispravna šifra namjene: CO5T.",
    ]);
  });

  it("normalizes IBAN spacing and case", () => {
    const h = parseHub3(record({ 9: "hr12 1001 0051 8630 0016 0" }));
    expect(h?.iban).toBe("HR1210010051863000160");
    expect(h?.warnings).toEqual([]);
  });

  it("uses the right Croatian plural in length warnings", () => {
    expect(parseHub3(record({ 7: "B".repeat(26) }))?.warnings).toEqual(["Polje „adresa primatelja” je dulje od 25 znakova."]);
    expect(parseHub3(record({ 11: "1".repeat(23) }))?.warnings).toEqual(["Polje „poziv na broj” je dulje od 22 znaka."]);
    expect(parseHub3(record({ 12: "COSTS" }))?.warnings).toEqual([
      "Polje „šifra namjene” je dulje od 4 znaka.",
      "Neispravna šifra namjene: COSTS.",
    ]);
  });

  it("accepts a future header version with a warning", () => {
    expect(parseHub3(record({ 0: "HRVHUB31" }))?.warnings).toEqual(["Nepoznata inačica zapisa: HRVHUB31."]);
  });
});

describe("decodeHub3Bytes", () => {
  it("decodes UTF-8", () => {
    const { TextEncoder } = globalThis as unknown as { TextEncoder: new () => { encode(s: string): Uint8Array } };
    expect(decodeHub3Bytes(new TextEncoder().encode(SPEC))).toBe(SPEC);
  });

  it("falls back to ISO 8859-2 for older slips", () => {
    // "ŠIĆ" in ISO 8859-2: Š = A9, I = 49, Ć = C6.
    expect(decodeHub3Bytes(new Uint8Array([0xa9, 0x49, 0xc6]))).toBe("ŠIĆ");
  });
});

describe("isValidIban", () => {
  it("checks the mod 97 checksum", () => {
    expect(isValidIban("HR1210010051863000160")).toBe(true);
    expect(isValidIban("HR12 1001 0051 8630 0016 0")).toBe(true);
    expect(isValidIban("DE89370400440532013000")).toBe(true);
    expect(isValidIban("HR1210010051863000161")).toBe(false);
  });

  it("requires 21 characters for Croatian IBANs", () => {
    expect(isValidIban("HR121001005186300016")).toBe(false);
    expect(isValidIban("")).toBe(false);
  });
});

describe("formatHub3Reference", () => {
  it("joins model and reference", () => {
    expect(formatHub3Reference({ model: "HR01", reference: "7269-68499637766-00019" })).toBe("HR01 7269-68499637766-00019");
    expect(formatHub3Reference({ model: "HR99", reference: "" })).toBe("HR99");
    expect(formatHub3Reference({ model: "", reference: "" })).toBe("");
  });
});
