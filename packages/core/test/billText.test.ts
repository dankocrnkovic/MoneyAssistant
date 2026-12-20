import { describe, expect, it } from "vitest";
import { dueDateNear, extractBillText, isPayableText } from "../src/index.ts";

describe("extractBillText", () => {
  it("reads a typical utility bill", () => {
    const text = `HEP ELEKTRA d.o.o. Ulica grada Vukovara 37, Zagreb
      Račun broj 12345-2612  Datum računa: 01.12.2026.
      Ukupno bez PDV-a 41,13  PDV 13% 5,35
      UKUPNO ZA PLATITI: 46,48 EUR
      Rok plaćanja: 15.12.2026.
      IBAN: HR12 1001 0051 8630 0016 0  Model: HR01  Poziv na broj: 1234567-2612`;
    expect(extractBillText(text)).toEqual({
      iban: "HR1210010051863000160", model: "HR01", reference: "1234567-2612", amount: 4648, dueDate: "2026-12-15",
    });
  });

  it("reads labels whose diacritics the PDF drew apart", () => {
    const f = extractBillText("Datum ra č una: 30.11.2026\nDatum dospije ć a: 18.12.2026\nZA PLA Ć ANJE 52,10");
    expect(f).toMatchObject({ dueDate: "2026-12-18", amount: 5210 });
  });

  it("handles thousands, non-breaking spaces and the model inside the reference", () => {
    const f = extractBillText("Iznos za plaćanje\u00a01.234,56 €\nPoziv na broj primatelja HR05 77-123-4\nDospijeće 3.1.2027");
    expect(f).toMatchObject({ amount: 123456, model: "HR05", reference: "77-123-4", dueDate: "2027-01-03" });
  });

  it("skips an invalid IBAN and keeps the next valid one", () => {
    expect(extractBillText("HR1210010051863000161 i HR1210010051863000160").iban).toBe("HR1210010051863000160");
  });

  it("prefers the amount to pay over other totals", () => {
    expect(extractBillText("Ukupno: 30,00\nZa uplatu: 33,90").amount).toBe(3390);
  });

  it("ignores impossible dates and missing values", () => {
    const f = extractBillText("Rok plaćanja: 31.02.2026.");
    expect(f).toEqual({ iban: null, model: null, reference: null, amount: null, dueDate: null });
    expect(isPayableText(f)).toBe(false);
  });

  it("needs IBAN and amount to count as payable", () => {
    expect(isPayableText(extractBillText("IBAN HR1210010051863000160 Za platiti 10,00"))).toBe(true);
  });
});

describe("dueDateNear", () => {
  const text = "Akontacijska rata za 10.2026.\nDospijeće 05.11.2026.\nAkontacijska rata za 11.2026.\nDospije ć e 06.12.2026.";
  it("takes the due date that follows the slip's description", () => {
    expect(dueDateNear(text, "Akontacijska rata za 10.2026.")).toBe("2026-11-05");
    expect(dueDateNear(text, "Akontacijska rata za 11.2026.")).toBe("2026-12-06");
  });
  it("gives null without the description or a nearby date", () => {
    expect(dueDateNear(text, "Obračun plina")).toBeNull();
    expect(dueDateNear(text, null)).toBeNull();
    expect(dueDateNear("Rata za 12.2026. bez roka", "Rata za 12.2026.")).toBeNull();
  });
  it("finds it in the OCR of a photo: other punctuation, lost letters, a description cut at 35 characters", () => {
    // Two slips photographed together, as Windows OCR reads them (made-up building and amounts).
    const ocr = [
      "PRIMATELJ (nazivhrne i adresa):", "Pričuva za 11/2026 4 20 EUR", "HR00", "latiti do: 20.12.2026",
      "Prilikom plaćanja molimo obratite pozornost", "Pričuva za 12/2026 - 4 20 EUR", "OTHR", "20.01.2027",
      "Pričuva za 11/2026 - 4,20 EF.,", "20.12.2026",
    ].join("\n");
    // In the barcode: "Pričuva za 11/2026 - 4,20 EUR, platiti do: 20.12.2026" cut to 35 characters.
    expect(dueDateNear(ocr, "Pričuva za 11/2026 - 4,20 EUR, plat")).toBe("2026-12-20");
    expect(dueDateNear(ocr, "Pričuva za 12/2026 - 4,20 EUR, plat")).toBe("2027-01-20");
    expect(dueDateNear(ocr, "Pričuva za 10/2026 - 4,20 EUR, plat")).toBeNull();
  });
});
