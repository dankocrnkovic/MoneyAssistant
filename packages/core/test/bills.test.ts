import { describe, expect, it } from "vitest";
import {
  adjustSplits, billFieldsFromHub3, emailAddress, matchBill, referenceMatches, referencePrefix, senderKey, senderMatches,
  suggestRecurring, type BillRuleKey,
} from "../src/index.ts";

describe("senders", () => {
  it("reads the address from a From header", () => {
    expect(emailAddress("HEP Elektra <E-Racun@HEP.hr>")).toBe("e-racun@hep.hr");
    expect(emailAddress("racuni@holding.hr")).toBe("racuni@holding.hr");
    expect(emailAddress("bez adrese")).toBeNull();
  });

  it("keeps the domain for companies and the address for public providers", () => {
    expect(senderKey("HEP <e-racun@hep.hr>")).toBe("@hep.hr");
    expect(senderKey("Upravitelj <upravitelj.zgrade@gmail.com>")).toBe("upravitelj.zgrade@gmail.com");
  });

  it("matches a From header against a key", () => {
    expect(senderMatches("HEP <noreply@hep.hr>", "@hep.hr")).toBe(true);
    expect(senderMatches("<x@nothep.hr>", "@hep.hr")).toBe(false);
    expect(senderMatches("a@gmail.com", "b@gmail.com")).toBe(false);
    expect(senderMatches(null, "@hep.hr")).toBe(false);
  });
});

describe("reference prefix", () => {
  it("takes the first group of a single reference with several groups", () => {
    expect(referencePrefix(["1234567-2611-01"])).toBe("1234567");
    expect(referencePrefix(["12345678"])).toBeNull();
    expect(referencePrefix([""])).toBeNull();
  });

  it("keeps the leading groups shared by several bills", () => {
    expect(referencePrefix(["1234-01-2611", "1234-01-2612"])).toBe("1234-01");
    expect(referencePrefix(["12345678", "12345678"])).toBe("12345678");
    expect(referencePrefix(["2611-555", "2612-555"])).toBe("*-555");
    expect(referencePrefix(["2611-1", "2612-2"])).toBeNull();
  });
  it("skips a leading billing period, which changes with every bill", () => {
    // Building reserve slips: month first, then the flat. Two items share the IBAN.
    expect(referencePrefix(["2611-3-1234"])).toBe("*-3-1234");
    expect(referencePrefix(["2611-3-1234", "2612-3-1234"])).toBe("*-3-1234");
    expect(referencePrefix(["202611-77"])).toBe("*-77");
    expect(referencePrefix(["1234-2611"])).toBe("1234");
    expect(referenceMatches("2612-3-1234", "*-3-1234")).toBe(true);
    expect(referenceMatches("2612-1-5678", "*-3-1234")).toBe(false);
    expect(referenceMatches("3-1234", "*-3-1234")).toBe(false);
  });

  it("matches whole groups only", () => {
    expect(referenceMatches("12-3-9", "12-3")).toBe(true);
    expect(referenceMatches("12-3", "12-3")).toBe(true);
    expect(referenceMatches("12-34", "12-3")).toBe(false);
    expect(referenceMatches(null, "12")).toBe(false);
  });
});

describe("matchBill", () => {
  const hep: BillRuleKey = { recurringId: "HEP", sender: "@hep.hr", iban: "HR1210010051863000160", referencePrefix: "1234567" };
  const water: BillRuleKey = { recurringId: "VODA", sender: "@holding.hr", iban: "HR2", referencePrefix: "100" };
  const waste: BillRuleKey = { recurringId: "OTPAD", sender: "@holding.hr", iban: "HR2", referencePrefix: "200" };

  it("links on IBAN and sender", () => {
    const m = matchBill({ iban: "HR1210010051863000160", sender: "HEP <x@hep.hr>", reference: "9-9" }, [hep, water]);
    expect(m.recurringId).toBe("HEP");
    expect(m.candidates).toEqual([{ recurringId: "HEP", iban: true, sender: true, reference: false }]);
  });

  it("does not link a bill to another account by itself, however well the rest fits", () => {
    const m = matchBill({ iban: "HR9999999999999999999", sender: "HEP <x@hep.hr>", reference: "1234567-2612" }, [hep]);
    expect(m.recurringId).toBeNull();
    expect(m.candidates).toEqual([{ recurringId: "HEP", iban: false, sender: true, reference: true }]);
    // A bill that names no account (a photo without a barcode) has nowhere else to send the money.
    expect(matchBill({ iban: null, sender: "HEP <x@hep.hr>", reference: "1234567-2612" }, [hep]).recurringId).toBe("HEP");
  });

  it("does not link on the IBAN alone", () => {
    expect(matchBill({ iban: "HR1210010051863000160", sender: "a@b.hr", reference: null }, [hep]).recurringId).toBeNull();
  });

  it("tells items of one issuer apart by the reference", () => {
    expect(matchBill({ iban: "HR2", sender: "r@holding.hr", reference: "200-5" }, [water, waste]).recurringId).toBe("OTPAD");
  });

  it("leaves an ambiguous bill for the user", () => {
    const m = matchBill({ iban: "HR2", sender: "r@holding.hr", reference: "300-5" }, [water, waste]);
    expect(m.recurringId).toBeNull();
    expect(m.candidates.map((c) => c.recurringId).sort()).toEqual(["OTPAD", "VODA"]);
  });

  it("finds nothing without rules", () => {
    expect(matchBill({ iban: "HR2", sender: null, reference: null }, [])).toEqual({ recurringId: null, candidates: [] });
  });
});

describe("adjustSplits", () => {
  const lines = [
    { categoryId: "voda", amount: -2000, memo: null },
    { categoryId: "otpad", amount: -1000, memo: null },
    { categoryId: "naknada", amount: -319, memo: "fiksno" },
  ];

  it("puts the difference on the largest line by default", () => {
    expect(adjustSplits(lines, -3500)?.map((l) => l.amount)).toEqual([-2181, -1000, -319]);
  });

  it("uses the chosen variable line", () => {
    expect(adjustSplits(lines, -3500, 1)?.map((l) => l.amount)).toEqual([-2000, -1181, -319]);
  });

  it("leaves equal amounts alone and gives up when the line would flip", () => {
    expect(adjustSplits(lines, -3319)).toEqual(lines);
    expect(adjustSplits(lines, -1000, 2)).toBeNull();
    expect(adjustSplits([], -100)).toEqual([]);
  });
});

describe("suggestRecurring", () => {
  const items = [
    { id: "plin", payee: "Gradska Plinara Zagreb", amount: -1453 },
    { id: "struja", payee: "HEP", amount: -4648 },
    { id: "voda", payee: "Zagrebački holding", amount: -3319 },
  ];

  it("prefers a matching payee name, then a close amount", () => {
    expect(suggestRecurring({ payeeName: "ZAGREBACKI HOLDING d.o.o.", amount: 9999 }, items)[0].id).toBe("voda");
    expect(suggestRecurring({ payeeName: "Nepoznato d.o.o.", amount: 4700 }, items)[0].id).toBe("struja");
  });
});

describe("billFieldsFromHub3", () => {
  it("maps a barcode to bill fields", () => {
    const raw = ["HRVHUB30", "EUR", "000000000004648", "", "", "", "HEP ELEKTRA d.o.o.", "", "", "HR1210010051863000160",
      "HR01", "1234567-2611", "", "Račun 11/2026", ""].join("\n");
    expect(billFieldsFromHub3(raw)).toMatchObject({
      payeeName: "HEP ELEKTRA d.o.o.", iban: "HR1210010051863000160", model: "HR01", reference: "1234567-2611",
      description: "Račun 11/2026", amount: 4648,
    });
    expect(billFieldsFromHub3("nije barkod")).toBeNull();
  });
});
