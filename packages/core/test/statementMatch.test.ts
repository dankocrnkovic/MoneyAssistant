import { describe, expect, it } from "vitest";
import { checkBalance, matchPayments, type DueItem, type EnteredTxn, type Payment } from "../src/statementMatch.ts";

const pay = (date: string, amount: number, name: string | null, over: Partial<Payment> = {}): Payment =>
  ({ date, booked: date, amount, name, payeeId: null, transferAccountId: null, transfer: false, ...over });
const txn = (id: string, date: string, amount: number, payee: string | null, over: Partial<EnteredTxn> = {}): EnteredTxn =>
  ({ id, date, amount, payeeId: null, payee, transferAccountId: null, recurring: false, ...over });
const due = (recurringId: string, instance: number, date: string, amount: number, payee: string | null, over: Partial<DueItem> = {}): DueItem =>
  ({ recurringId, instance, date, amount, payeeId: null, payee, transferAccountId: null, ...over });
const sure = (txnId: string) => ({ kind: "entered", sure: true, txnId });
const ask = (txnId: string) => ({ kind: "entered", sure: false, txnId });

describe("matchPayments with transactions", () => {
  it.each([["2026-12-09", true], ["2026-12-10", true], ["2026-12-12", true], ["2026-12-13", false], ["2026-12-16", false], ["2026-12-17", null]])(
    "a payment of the 10th booked on the 11th, entered on %s", (date, isSure) => {
      const [m] = matchPayments([pay("2026-12-10", -1000, "Kiosk", { booked: "2026-12-11" })], [txn("a", date, -1000, "Kiosk")], []);
      expect(m && (m.kind === "entered" ? m.sure : "")).toBe(isSure);
    });

  it("reaches over the end of a month", () => {
    expect(matchPayments([pay("2026-11-30", -1000, "Kiosk", { booked: "2026-12-01" })], [txn("a", "2026-12-01", -1000, "Kiosk")], [])).toEqual([sure("a")]);
  });

  it("gives each transaction to one payment only", () => {
    const two = [pay("2026-12-10", -1000, "Kiosk"), pay("2026-12-10", -1000, "Kiosk")];
    expect(matchPayments(two, [txn("a", "2026-12-10", -1000, "Kiosk")], [])).toEqual([sure("a"), null]);
    expect(matchPayments(two, [txn("a", "2026-12-10", -1000, "Kiosk"), txn("b", "2026-12-10", -1000, "Kiosk")], [])).toEqual([sure("a"), sure("b")]);
  });

  it("goes by the payee among equal amounts of one day", () => {
    expect(matchPayments([pay("2026-12-10", -1000, "Kiosk"), pay("2026-12-10", -1000, "Pekara")],
      [txn("a", "2026-12-10", -1000, "Pekara"), txn("b", "2026-12-10", -1000, "Kiosk")], [])).toEqual([sure("b"), sure("a")]);
  });

  it("asks when the payee differs or is empty, or the amount is a little off", () => {
    const m = (t: EnteredTxn) => matchPayments([pay("2026-12-10", -3800, "Pumpa Primjer")], [t], [])[0];
    expect(m(txn("a", "2026-12-10", -3800, "Gorivo"))).toEqual(ask("a"));
    expect(m(txn("a", "2026-12-10", -3800, null))).toEqual(ask("a"));
    expect(m(txn("a", "2026-12-13", -3800, "Gorivo"))).toBeNull();
    expect(m(txn("a", "2026-12-10", -3750, "Pumpa"))).toEqual(ask("a"));
    expect(m(txn("a", "2026-12-10", -3000, "Pumpa"))).toBeNull();
    expect(m(txn("a", "2026-12-10", 3800, "Pumpa"))).toBeNull();
  });

  it("asks about an item that was entered by itself with its usual amount", () => {
    expect(matchPayments([pay("2026-12-10", -6120, "Struja d.o.o.")], [txn("a", "2026-12-05", -4500, "Struja", { recurring: true })], [])).toEqual([ask("a")]);
  });

  it("knows the other side of a transfer, and a payee chosen before", () => {
    expect(matchPayments([pay("2026-12-10", 30000, null, { transfer: true })], [txn("a", "2026-12-10", 30000, null, { transferAccountId: "S" })], [])).toEqual([sure("a")]);
    expect(matchPayments([pay("2026-12-10", -3800, "Pumpa", { payeeId: "p" })], [txn("a", "2026-12-10", -3800, "Gorivo", { payeeId: "p" })], [])).toEqual([sure("a")]);
  });
});

describe("matchPayments with items that are due", () => {
  const power = (instance: number, date: string, amount = -4500) => due("r", instance, date, amount, "Struja");
  it("takes one with the same amount, and asks about another", () => {
    expect(matchPayments([pay("2026-12-10", -4500, "STRUJA d.o.o.")], [], [power(3, "2026-12-15")])).toEqual([{ kind: "due", sure: true, recurringId: "r", instance: 3 }]);
    expect(matchPayments([pay("2026-12-10", -5100, "STRUJA d.o.o.")], [], [power(3, "2026-12-15")])).toEqual([{ kind: "due", sure: false, recurringId: "r", instance: 3 }]);
    expect(matchPayments([pay("2026-12-10", -4500, "STRUJA d.o.o.")], [], [power(3, "2026-12-18")])).toEqual([null]);
    expect(matchPayments([pay("2026-12-10", -4500, "Voda")], [], [power(3, "2026-12-10")])).toEqual([null]);
  });
  it("prefers what is entered already", () => {
    expect(matchPayments([pay("2026-12-10", -4500, "Struja")], [txn("a", "2026-12-10", -4500, "Struja")], [power(3, "2026-12-10")])).toEqual([sure("a")]);
  });
  it("takes a purchase entered some days before it was booked, when the statement has only that day", () => {
    const entered = [{ id: "t", date: "2026-12-05", amount: -900, payeeId: null, payee: "Kiosk", transferAccountId: null, recurring: false }];
    const p = pay("2026-12-08", -900, "Kiosk");
    expect(matchPayments([p], entered, [])).toEqual([{ kind: "entered", sure: false, txnId: "t" }]);
    expect(matchPayments([{ ...p, bookedOnly: true }], entered, [])).toEqual([{ kind: "entered", sure: true, txnId: "t" }]);
    expect(matchPayments([{ ...p, bookedOnly: true }], [{ ...entered[0], date: "2026-12-11" }], [])).toEqual([{ kind: "entered", sure: false, txnId: "t" }]);
  });
  it("asks about an item paid long after it was due, but not about one paid long before", () => {
    expect(matchPayments([pay("2026-12-25", -4500, "STRUJA d.o.o.")], [], [power(3, "2026-12-10")])).toEqual([{ kind: "due", sure: false, recurringId: "r", instance: 3 }]);
    expect(matchPayments([pay("2026-12-25", -4500, "STRUJA d.o.o.")], [], [power(3, "2026-11-30")])).toEqual([null]);
    expect(matchPayments([pay("2026-12-01", -4500, "STRUJA d.o.o.")], [], [power(3, "2026-12-10")])).toEqual([null]);
  });
  it("enters overdue instances in their order", () => {
    const m = matchPayments([pay("2026-12-12", -4500, "Struja"), pay("2026-11-11", -4500, "Struja")], [],
      [power(2, "2026-11-10"), power(3, "2026-12-10"), power(4, "2027-01-10")]);
    expect(m.map((x) => x?.kind === "due" && x.instance)).toEqual([3, 2]);
  });
  it("does not pass over an earlier instance", () => {
    expect(matchPayments([pay("2026-12-12", -4500, "Struja")], [], [power(2, "2026-11-10"), power(3, "2026-12-10")])).toEqual([null]);
  });
  it("only asks about a transfer that may be with another account", () => {
    const item = due("r", 1, "2026-12-10", -10000, null, { transferAccountId: "S" });
    expect(matchPayments([pay("2026-12-10", -10000, "Ana Primjer", { transfer: true })], [], [item])).toMatchObject([{ sure: false }]);
    expect(matchPayments([pay("2026-12-10", -9000, "Ana Primjer", { transfer: true })], [], [item])).toEqual([null]);
    expect(matchPayments([pay("2026-12-10", -10000, null, { transfer: true, transferAccountId: "S" })], [], [item])).toMatchObject([{ sure: true }]);
  });
});

describe("checkBalance", () => {
  const base = { opening: 10000, start: 9000, end: 7000, from: "2026-12-01", to: "2026-12-10", earlier: new Map(), corrected: new Map() };
  // The bank: 90,00 − 5,00 − 15,00 = 70,00. Before the statement: 100,00 − 10,00.
  const before = { id: "old", date: "2026-11-20", amount: -1000 };
  const rows = [{ amount: -500, txn: "a" }, { amount: -1500, txn: "new" as const }];
  const a = { id: "a", date: "2026-11-30", amount: -500 };

  it("agrees when everything is there", () => {
    expect(checkBalance({ ...base, txns: [before, a], rows })).toEqual(
      { app: 7000, bank: 7000, difference: 0, before: 0, missing: [], unwritten: 0, amounts: 0 });
  });
  it("tells what a difference is made of", () => {
    const extra = { id: "x", date: "2026-12-05", amount: -300 };
    const later = { id: "y", date: "2026-12-11", amount: -9999 };
    const r = checkBalance({ ...base, opening: 10200, txns: [before, { ...a, amount: -400 }, extra, later], rows: [rows[0], { amount: -1500, txn: null }] });
    expect(r).toMatchObject({ before: 200, missing: [extra], unwritten: -1500, amounts: 100 });
    expect(r.difference).toBe(200 - 300 + 1500 + 100);
    expect(r.app - r.bank).toBe(r.difference);
    expect(checkBalance({ ...base, txns: [before, { ...a, amount: -400 }], rows, corrected: new Map([["a", -500]]) }).difference).toBe(0);
  });
  it("counts what earlier statements brought as from before, also within these days", () => {
    const earlier = new Map([["e", -200], ["m", -30]]);
    // m stands for rows of both statements (rounding up).
    const r = checkBalance({ ...base, opening: 10230, txns: [before, a, { id: "e", date: "2026-12-01", amount: -200 }, { id: "m", date: "2026-12-09", amount: -80 }],
      end: 6950, rows: [...rows, { amount: -50, txn: "m" }], earlier });
    expect(r).toMatchObject({ difference: 0, before: 0, missing: [], amounts: 0 });
  });
});
