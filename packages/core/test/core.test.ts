import { describe, expect, it } from "vitest";
import {
  addMonths,
  balance,
  budgetActuals,
  dueDatesUntil,
  formatMoney,
  nextDue,
  parseMoney,
  toCents,
  withRunningBalance,
  type RecurrenceRule,
} from "../src/index.ts";

describe("money", () => {
  it("converts decimals to cents without float drift", () => {
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(-26.635)).toBe(-2664);
    expect(toCents(11631.48)).toBe(1163148);
  });

  it("parses Croatian and plain input", () => {
    expect(parseMoney("1.234,56")).toBe(123456);
    expect(parseMoney("1234,5")).toBe(123450);
    expect(parseMoney("1234.56")).toBe(123456);
    expect(parseMoney("-12")).toBe(-1200);
    expect(parseMoney("1.234.567")).toBe(123456700);
    expect(parseMoney("abc")).toBeNull();
    expect(parseMoney("")).toBeNull();
  });

  it("formats in hr-HR", () => {
    expect(formatMoney(123456)).toBe("1.234,56");
    expect(formatMoney(-5)).toBe("-0,05");
  });
});

describe("dates", () => {
  it("clamps month ends like Money", () => {
    expect(addMonths("2016-07-31", 1)).toBe("2016-08-31");
    expect(addMonths("2016-07-31", 2)).toBe("2016-09-30");
    expect(addMonths("2016-01-31", 1)).toBe("2016-02-29");
    expect(addMonths("2016-01-31", 2)).toBe("2016-03-31");
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
  });
});

describe("balance", () => {
  const tx = [
    { date: "2026-01-02", amount: -500, seq: 2 },
    { date: "2026-01-01", amount: 1000, seq: 5 },
    { date: "2026-01-02", amount: -200, seq: 1 },
  ];
  it("sums with opening and as-of date", () => {
    expect(balance(100, tx)).toBe(400);
    expect(balance(100, tx, "2026-01-01")).toBe(1100);
  });
  it("orders by date then sequence", () => {
    const r = withRunningBalance(0, tx);
    expect(r.map((t) => t.runningBalance)).toEqual([1000, 800, 300]);
  });
});

describe("recurrence", () => {
  const monthly: RecurrenceRule = {
    frequency: "monthly",
    interval: 1,
    anchorDate: "2026-11-25",
    anchorInstance: 123,
    nextInstance: 124,
    endDate: null,
    maxCount: null,
  };
  it("computes next due from the anchor", () => {
    expect(nextDue(monthly)).toBe("2026-12-25");
  });
  it("stops at max count and end date", () => {
    expect(nextDue({ ...monthly, maxCount: 124 })).toBeNull();
    expect(nextDue({ ...monthly, endDate: "2026-12-01" })).toBeNull();
  });
  it("handles once, weekly and every other year", () => {
    expect(nextDue({ ...monthly, frequency: "once", anchorInstance: 0, nextInstance: 0, anchorDate: "2019-02-04" })).toBe("2019-02-04");
    expect(nextDue({ ...monthly, frequency: "once", anchorInstance: 0, nextInstance: 1 })).toBeNull();
    expect(nextDue({ ...monthly, frequency: "weekly", anchorDate: "2023-01-01", anchorInstance: 0, nextInstance: 6 })).toBe("2023-02-12");
    expect(nextDue({ ...monthly, frequency: "yearly", interval: 2, anchorDate: "2026-05-06", anchorInstance: 0, nextInstance: 2 })).toBe("2030-05-06");
  });
  it("lists due dates until a date", () => {
    expect(dueDatesUntil(monthly, "2027-02-28")).toEqual(["2026-12-25", "2027-01-25", "2027-02-25"]);
  });
});

describe("budget", () => {
  const cats = [
    { id: "EXP", parentId: null },
    { id: "auto", parentId: "EXP" },
    { id: "auto.fuel", parentId: "auto" },
    { id: "auto.ins", parentId: "auto" },
    { id: "food", parentId: "EXP" },
  ];
  it("rolls subcategories into the parent item unless they have their own", () => {
    const items = [
      { id: "i1", categoryId: "auto", name: "Auto", amount: -50000, frequency: "monthly" as const },
      { id: "i2", categoryId: "auto.ins", name: "Osiguranje", amount: -12000, frequency: "yearly" as const },
      { id: "i3", categoryId: "EXP", name: "Root", amount: -1, frequency: "monthly" as const },
    ];
    const act = budgetActuals(items, cats, [
      { categoryId: "auto", amount: -100 },
      { categoryId: "auto.fuel", amount: -200 },
      { categoryId: "auto.ins", amount: -300 },
      { categoryId: "food", amount: -999 },
    ]);
    expect(act.get("i1")).toBe(-300);
    expect(act.get("i2")).toBe(-300);
    expect(act.has("i3")).toBe(false);
  });
});

import { parseHrDate } from "../src/index.ts";

describe("parseHrDate", () => {
  it("reads what a numeric keypad can type: digits only, or a comma for the dot", () => {
    const ref = "2026-12-30";
    expect(parseHrDate("1208", ref)).toBe("2026-08-12");
    expect(parseHrDate("0101", ref)).toBe("2026-01-01");
    expect(parseHrDate("120825", ref)).toBe("2025-08-12");
    expect(parseHrDate("12082025", ref)).toBe("2025-08-12");
    expect(parseHrDate("12,8", ref)).toBe("2026-08-12");
    expect(parseHrDate("12,8,25", ref)).toBe("2025-08-12");
  });

  const ref = "2026-12-19";
  it("accepts full, partial and ISO input", () => {
    expect(parseHrDate("19.12.2026.", ref)).toBe("2026-12-19");
    expect(parseHrDate("5.1.2027", ref)).toBe("2027-01-05");
    expect(parseHrDate("5.1.27", ref)).toBe("2027-01-05");
    expect(parseHrDate("3.11.", ref)).toBe("2026-11-03");
    expect(parseHrDate("3.11", ref)).toBe("2026-11-03");
    expect(parseHrDate("7", ref)).toBe("2026-12-07");
    expect(parseHrDate("2026-02-28", ref)).toBe("2026-02-28");
  });
  it("rejects invalid dates", () => {
    expect(parseHrDate("31.2.2026", ref)).toBeNull();
    for (const s of ["3102", "1213", "112", "12082", "1208202", "0008"]) expect(parseHrDate(s, ref), s).toBeNull();
    expect(parseHrDate("abc", ref)).toBeNull();
    expect(parseHrDate("", ref)).toBeNull();
  });
});

import { evaluateAmount, isExpression } from "../src/index.ts";

describe("evaluateAmount", () => {
  it("evaluates calculator input with precedence", () => {
    expect(evaluateAmount("12,50+7,30")).toBe(1980);
    expect(evaluateAmount("3*19,99")).toBe(5997);
    expect(evaluateAmount("100/3")).toBe(3333);
    expect(evaluateAmount("10+2*3")).toBe(1600);
    expect(evaluateAmount("-5+2")).toBe(-300);
    expect(evaluateAmount("1.234,56 - 34,56")).toBe(120000);
    expect(evaluateAmount("2 × 3,5")).toBe(700);
    expect(evaluateAmount("50")).toBe(5000);
  });
  it("rejects incomplete or invalid input", () => {
    expect(evaluateAmount("12+")).toBeNull();
    expect(evaluateAmount("5/0")).toBeNull();
    expect(evaluateAmount("abc")).toBeNull();
    expect(evaluateAmount("")).toBeNull();
  });
  it("detects expressions", () => {
    expect(isExpression("12+3")).toBe(true);
    expect(isExpression("-12")).toBe(false);
    expect(isExpression("1.234,56")).toBe(false);
  });
});
