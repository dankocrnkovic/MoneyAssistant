import { beforeEach, describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import {
  addInboxBill, deleteRecurring, deleteTransaction, getBillDraft, getInboxBill, ignoreBill, linkBill, listBillRules,
  listInboxBills, listLinkedBills, knownMessageIds, migrate, MIGRATIONS, nextFreeInstance, saveInstanceOverride,
  saveTransaction, setBillVariableLine, reconcileBills, restoreBill, countBillsToHandle, getReadyBill, billsByTransaction,
  markBillsSeen, startBillsSeen, skipRecurring, suggestRecurringForBill, getRecurringDraft, unlinkBill, knownBillAccounts, draftRecurringForBill, saveRecurring, type NewInboxBill,
} from "../src/index.ts";

let db: NodeDb;

const HEP_IBAN = "HR1210010051863000160";
const HOLDING_IBAN = "HR6923600001101234565";

async function addRecurring(id: string, over: Record<string, string | number | null> = {}) {
  const r = {
    id, account_id: "A", payee_id: "P1", category_id: "bills", transfer_account_id: null, amount: -4648,
    memo: "struja", frequency: "monthly", interval: 1, anchor_date: "2026-11-25", anchor_instance: 10,
    next_instance: 11, end_date: null, max_count: null, auto_enter_days: null, finished: 0, ...over,
  };
  const cols = Object.keys(r);
  await db.execute(`INSERT INTO recurring (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, Object.values(r));
}

let fileNo = 0;
const bill = (over: Partial<NewInboxBill> = {}): NewInboxBill => ({
  messageId: `m${++fileNo}`, receivedAt: "2026-12-10", sender: "HEP <e-racun@hep.hr>", subject: "Račun",
  filePath: `bills/2026/m${fileNo}.pdf`, fileSha256: `sha${fileNo}`, hub3Raw: "HRVHUB30\n…", payeeName: "HEP ELEKTRA",
  iban: HEP_IBAN, model: "HR01", reference: "1234567-2612", description: "Račun 12/2026", amount: 5120,
  dueDate: null, extractedBy: "hub3", ...over,
});

beforeEach(async () => {
  db = new NodeDb(":memory:");
  await migrate(db);
  await db.batch([
    { sql: "INSERT INTO account (id, name, type, currency, opening_balance) VALUES ('A','Tekući','bank','EUR',100000)" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('EXP',NULL,'EXPENSE','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('bills','EXP','Bills','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('water','EXP','Water','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('waste','EXP','Waste','expense')" },
    { sql: "INSERT INTO payee (id, name) VALUES ('P1','HEP')" },
    { sql: "INSERT INTO payee (id, name) VALUES ('P2','Zagrebački holding')" },
  ]);
  await addRecurring("HEP");
});

describe("inbox bills", () => {
  it("stores a new bill unlinked until a rule exists, and skips the same PDF", async () => {
    const b = await addInboxBill(db, bill({ fileSha256: "same" }));
    expect(b).toMatchObject({ status: "new", recurringId: null, instance: null, amount: 5120, iban: HEP_IBAN });
    expect(await addInboxBill(db, bill({ fileSha256: "same" }))).toBeNull();
    expect((await listInboxBills(db)).length).toBe(1);
    expect(await knownMessageIds(db)).toEqual(new Set([b!.messageId]));
  });

  it("learns a rule when linked by hand and links the next bill itself", async () => {
    const first = await addInboxBill(db, bill({ reference: "1234567-2611" }));
    await linkBill(db, first!.id, "HEP");
    expect(await getInboxBill(db, first!.id)).toMatchObject({ status: "linked", recurringId: "HEP", instance: 11 });
    expect(await listBillRules(db)).toMatchObject([
      { recurringId: "HEP", sender: "@hep.hr", iban: HEP_IBAN, referencePrefix: "1234567", variableLine: null },
    ]);

    // The next bill goes to the next free instance.
    const second = await addInboxBill(db, bill({ reference: "1234567-2612", receivedAt: "2027-01-10" }));
    expect(second).toMatchObject({ status: "linked", recurringId: "HEP", instance: 12 });
    expect(await listLinkedBills(db)).toEqual([
      { billId: first!.id, recurringId: "HEP", instance: 11, amount: 5120, dueDate: null, ready: true },
      { billId: second!.id, recurringId: "HEP", instance: 12, amount: 5120, dueDate: null, ready: false },
    ]);
    expect((await getReadyBill(db, "HEP"))?.id).toBe(first!.id);
  });

  it("leaves a bill to another account for the user, and learns the account when it is linked by hand", async () => {
    const first = await addInboxBill(db, bill({ reference: "1234567-2611" }));
    await linkBill(db, first!.id, "HEP");
    // The sender and the reference are as on every bill; only the account is someone else's.
    const other = await addInboxBill(db, bill({ reference: "1234567-2612", iban: HOLDING_IBAN, receivedAt: "2027-01-10" }));
    expect(other).toMatchObject({ status: "new", recurringId: null });
    expect((await suggestRecurringForBill(db, other!.id))[0].id).toBe("HEP");
    expect(await knownBillAccounts(db, "HEP")).toEqual([HEP_IBAN]);

    // The issuer did change its account: linked by hand once, the next bill to it links itself.
    await linkBill(db, other!.id, "HEP");
    expect((await knownBillAccounts(db, "HEP")).sort()).toEqual([HEP_IBAN, HOLDING_IBAN].sort());
    const next = await addInboxBill(db, bill({ reference: "1234567-2701", iban: HOLDING_IBAN, receivedAt: "2027-02-10" }));
    expect(next).toMatchObject({ status: "linked", recurringId: "HEP" });
  });

  it("refines the reference prefix from several bills", async () => {
    await addRecurring("VODA", { payee_id: "P2", amount: -2000 });
    const a = await addInboxBill(db, bill({ sender: "r@holding.hr", iban: HOLDING_IBAN, reference: "100-77-2611" }));
    await linkBill(db, a!.id, "VODA");
    const b = await addInboxBill(db, bill({ sender: "r@holding.hr", iban: HOLDING_IBAN, reference: "100-77-2612" }));
    expect(b?.recurringId).toBe("VODA");
    await linkBill(db, b!.id, "VODA"); // relinking keeps its instance and relearns from both bills
    expect(await getInboxBill(db, b!.id)).toMatchObject({ instance: 12 });
    expect((await listBillRules(db, "VODA"))[0].referencePrefix).toBe("100-77");
  });

  it("does not link automatically when two items match equally", async () => {
    await addRecurring("VODA", { payee_id: "P2", amount: -2000 });
    await addRecurring("OTPAD", { payee_id: "P2", amount: -1000 });
    const a = await addInboxBill(db, bill({ sender: "r@holding.hr", iban: HOLDING_IBAN, reference: "100-1" }));
    await linkBill(db, a!.id, "VODA");
    const b = await addInboxBill(db, bill({ sender: "r@holding.hr", iban: HOLDING_IBAN, reference: "200-1" }));
    expect(b?.recurringId).toBe("VODA"); // IBAN + sender: only VODA has a rule yet
    await unlinkBill(db, b!.id);
    await linkBill(db, b!.id, "OTPAD");
    // Now both items have rules for the same IBAN and sender; the reference decides.
    expect((await addInboxBill(db, bill({ sender: "r@holding.hr", iban: HOLDING_IBAN, reference: "200-2" })))?.recurringId).toBe("OTPAD");
    expect((await addInboxBill(db, bill({ sender: "r@holding.hr", iban: HOLDING_IBAN, reference: "300-2" })))?.status).toBe("new");
  });

  it("stores a slip for 0,00 as ignored, without taking an instance", async () => {
    const a = await addInboxBill(db, bill());
    await linkBill(db, a!.id, "HEP");
    const zero = await addInboxBill(db, bill({ amount: 0 }));
    expect(zero).toMatchObject({ status: "ignored", recurringId: null, instance: null });
    expect(await nextFreeInstance(db, "HEP")).toBe(12);
  });

  it("links each bill to the instance nearest its due date, whichever is linked first", async () => {
    // HEP is monthly on the 25th, next instance 11 = 25.12.2026, 12 = 25.01.2027.
    const dec = await addInboxBill(db, bill({ reference: "1234567-2611", dueDate: "2026-12-20" }));
    const jan = await addInboxBill(db, bill({ reference: "1234567-2612", dueDate: "2027-01-20" }));
    await linkBill(db, jan!.id, "HEP");
    expect((await getInboxBill(db, jan!.id))?.instance).toBe(12);
    await linkBill(db, dec!.id, "HEP");
    expect((await getInboxBill(db, dec!.id))?.instance).toBe(11);
    expect((await getReadyBill(db, "HEP"))?.id).toBe(dec!.id);
    // The link dialog shows the date the bill would take.
    const later = await addInboxBill(db, bill({ reference: "1234567-2701", dueDate: "2027-02-20" }));
    expect((await suggestRecurringForBill(db, later!.id)).find((i) => i.id === "HEP")?.dueDate).toBe("2027-02-25");
  });

  it("puts linked bills back in the order of their due dates", async () => {
    const jan = await addInboxBill(db, bill({ reference: "1234567-2612", dueDate: "2027-01-20" }));
    await linkBill(db, jan!.id, "HEP");
    // As linked before due dates counted: January's bill on December's instance.
    await db.execute("UPDATE inbox_bill SET instance = 11 WHERE id = ?", [jan!.id]);
    const dec = await addInboxBill(db, bill({ reference: "1234567-2611", dueDate: "2026-12-20" }));
    await linkBill(db, dec!.id, "HEP");
    expect([(await getInboxBill(db, dec!.id))?.instance, (await getInboxBill(db, jan!.id))?.instance]).toEqual([11, 12]);
  });

  it("tells apart two items on one IBAN whose references start with the month (photos, no sender)", async () => {
        await addRecurring("MALA", { payee_id: "P2", amount: -570 });
    await addRecurring("VELIKA", { payee_id: "P2", amount: -3510 });
    const slip = (reference: string, amount: number, dueDate: string) =>
      addInboxBill(db, bill({ source: "file", messageId: null, sender: null, iban: HOLDING_IBAN, reference, amount, dueDate }));
    const malaNov = await slip("2611-3-1234", 570, "2026-12-20");
    await linkBill(db, malaNov!.id, "MALA");
    // The other flat's slip for the same month must not follow the month to MALA.
    const velikaNov = await slip("2611-1-5678", 3510, "2026-12-20");
    expect(velikaNov?.status).toBe("new");
    await linkBill(db, velikaNov!.id, "VELIKA");
    // Next month's slips link themselves, each to its own item and month.
    const malaDec = await slip("2612-3-1234", 570, "2027-01-20");
    const velikaDec = await slip("2612-1-5678", 3510, "2027-01-20");
    expect([malaDec?.recurringId, malaDec?.instance, velikaDec?.recurringId, velikaDec?.instance])
      .toEqual(["MALA", 12, "VELIKA", 12]);
  });

  it("does not link past the end of a schedule", async () => {
    await addRecurring("ONCE", { frequency: "once", anchor_instance: 0, next_instance: 0, anchor_date: "2026-12-30" });
    const a = await addInboxBill(db, bill());
    await linkBill(db, a!.id, "ONCE");
    expect(await nextFreeInstance(db, "ONCE")).toBeNull();
    const b = await addInboxBill(db, bill());
    await expect(linkBill(db, b!.id, "ONCE")).rejects.toThrow("nema više pojava");
  });
});

describe("entering a bill", () => {
  it("starts from an edited instance and puts the bill amount over it", async () => {
    const draft0 = await getRecurringDraft(db, "HEP");
    await saveInstanceOverride(db, "HEP", 11, { ...draft0!.input, date: "2026-12-28", categoryId: "water", amount: -9999 });
    const b = await addInboxBill(db, bill());
    await linkBill(db, b!.id, "HEP");
    const { draft } = await getBillDraft(db, b!.id);
    expect(draft.input).toMatchObject({ date: "2026-12-28", categoryId: "water", amount: -5120 });
  });

  it("drafts the instance with the bill amount and reference, and marks the bill entered", async () => {
    const b = await addInboxBill(db, bill());
    await linkBill(db, b!.id, "HEP");
    const { draft, notes } = await getBillDraft(db, b!.id);
    expect(notes).toEqual([]);
    expect(draft.instance).toBe(11);
    expect(draft.input).toMatchObject({ amount: -5120, memo: "struja · HR01 1234567-2612", recurring: { id: "HEP", instance: 11 } });

    const txnId = await saveTransaction(db, draft.input);
    expect(await getInboxBill(db, b!.id)).toMatchObject({ status: "entered", txnId });
    expect(await listLinkedBills(db)).toEqual([]);

    await deleteTransaction(db, txnId);
    expect(await getInboxBill(db, b!.id)).toMatchObject({ status: "entered", txnId: null });
  });

  it("adjusts a split template to the bill amount", async () => {
    await addRecurring("HOLD", { payee_id: "P2", category_id: null, amount: -3000, memo: null });
    await db.batch([
      { sql: "INSERT INTO recurring_split (id, recurring_id, line_no, amount, category_id) VALUES ('s1','HOLD',0,-2000,'water')" },
      { sql: "INSERT INTO recurring_split (id, recurring_id, line_no, amount, category_id) VALUES ('s2','HOLD',1,-1000,'waste')" },
    ]);
    const b = await addInboxBill(db, bill({ sender: "r@holding.hr", iban: HOLDING_IBAN, amount: 3250, reference: "1-2" }));
    await linkBill(db, b!.id, "HOLD");
    expect((await getBillDraft(db, b!.id)).draft.input.splits.map((s) => s.amount)).toEqual([-2250, -1000]);

    await setBillVariableLine(db, "HOLD", 1);
    const { draft } = await getBillDraft(db, b!.id);
    expect(draft.input.splits.map((s) => s.amount)).toEqual([-2000, -1250]);
    expect(draft.input.memo).toBe("HR01 1-2");
    await saveTransaction(db, draft.input);

    // A bill that cannot be spread over the lines is left for the user.
    const c = await addInboxBill(db, bill({ sender: "r@holding.hr", iban: HOLDING_IBAN, amount: 1500, reference: "1-3" }));
    expect(c?.recurringId).toBe("HOLD");
    expect((await getBillDraft(db, c!.id)).notes).toEqual(["Raspodjelu splita treba ručno uskladiti s iznosom računa."]);
  });

  it("refuses a bill for a later instance until the earlier one is entered", async () => {
    const a = await addInboxBill(db, bill());
    await linkBill(db, a!.id, "HEP");
    const b = await addInboxBill(db, bill());
    expect(b?.instance).toBe(12);
    await expect(getBillDraft(db, b!.id)).rejects.toThrow("Prvo unesi raniju pojavu");
  });

  it("returns the bill of a skipped instance to the unlinked list", async () => {
    const a = await addInboxBill(db, bill());
    await linkBill(db, a!.id, "HEP");
    await skipRecurring(db, "HEP", 11);
    expect(await getInboxBill(db, a!.id)).toMatchObject({ status: "new", recurringId: null, instance: null });
  });
});

describe("bills already paid", () => {
  const pay = (date: string, amount: number, payeeId = "P1") => saveTransaction(db, {
    accountId: "A", date, amount, payeeId, payeeName: null, categoryId: "bills", transferAccountId: null,
    memo: null, number: null, splits: [],
  });
  const enterInstance = async (date: string, amount: number) => {
    const d = await getRecurringDraft(db, "HEP");
    return saveTransaction(db, { ...d!.input, date, amount });
  };

  it("finds the payment of the template amount and learns the item from it", async () => {
    const txnId = await enterInstance("2026-11-19", -4645); // register holds 46,45, the bill says 46,48
    const b = await addInboxBill(db, bill({ amount: 4648, receivedAt: "2026-11-04T08:00:00Z", dueDate: "2026-11-19", reference: "1234567-2611" }));
    expect(b).toMatchObject({ status: "entered", txnId, recurringId: "HEP", instance: 11 });
    expect(await listBillRules(db)).toMatchObject([{ recurringId: "HEP", iban: HEP_IBAN, referencePrefix: "1234567" }]);
    // The next month's bill links by the learned rule to the next instance.
    expect(await addInboxBill(db, bill({ amount: 5050, receivedAt: "2026-12-03T08:00:00Z" })))
      .toMatchObject({ status: "linked", recurringId: "HEP", instance: 12 });
  });

  it("does not take a payment from before the bill, another payee or another amount", async () => {
    await pay("2026-10-29", -4648); // paid the previous bill
    await pay("2026-11-20", -4648, "P2"); // other payee
    await pay("2026-11-21", -6000); // other amount
    expect((await addInboxBill(db, bill({ amount: 4648, receivedAt: "2026-11-04T08:00:00Z", dueDate: "2026-11-19" })))?.status).toBe("new");
  });

  it("marks a bill paid when the payment is entered later", async () => {
    const b = await addInboxBill(db, bill({ amount: 4648, receivedAt: "2026-11-04T08:00:00Z", dueDate: "2026-11-19" }));
    expect(b?.status).toBe("new");
    const txnId = await pay("2026-11-18", -4648);
    expect(await reconcileBills(db)).toEqual({ paid: 1, linked: 0 });
    expect(await getInboxBill(db, b!.id)).toMatchObject({ status: "entered", txnId, recurringId: null });
  });

  it("finds the bill of a transaction, for the register", async () => {
    const txnId = await pay("2026-11-18", -4648);
    const b = await addInboxBill(db, bill({ amount: 4648, receivedAt: "2026-11-04T08:00:00Z", dueDate: "2026-11-19" }));
    const map = await billsByTransaction(db, "A");
    expect(map.get(txnId)).toEqual({ billId: b!.id, filePath: b!.filePath, payeeName: "HEP ELEKTRA" });
    expect((await billsByTransaction(db, "B")).size).toBe(0);
  });

  it("gives one payment to one bill", async () => {
    const a = await addInboxBill(db, bill({ amount: 207, receivedAt: "2026-11-05T08:00:00Z", payeeName: "ZAGREBAČKI HOLDING", iban: HOLDING_IBAN }));
    const c = await addInboxBill(db, bill({ amount: 207, receivedAt: "2026-11-06T08:00:00Z", payeeName: "ZAGREBAČKI HOLDING", iban: HOLDING_IBAN }));
    await pay("2026-11-19", -207, "P2");
    expect(await reconcileBills(db)).toEqual({ paid: 1, linked: 0 });
    expect([(await getInboxBill(db, a!.id))?.status, (await getInboxBill(db, c!.id))?.status]).toEqual(["entered", "new"]);
  });
});

describe("migration v3", () => {
  it("finishes when an earlier run created the tables but not the version", async () => {
    await db.execute("PRAGMA user_version = 2");
    await migrate(db);
    expect((await db.select<{ user_version: number }>("PRAGMA user_version"))[0].user_version).toBe(MIGRATIONS.length);
  });
});

describe("housekeeping", () => {
  it("unlinks bills and drops rules when the recurring item is deleted", async () => {
    const a = await addInboxBill(db, bill());
    await linkBill(db, a!.id, "HEP");
    await deleteRecurring(db, "HEP");
    expect(await getInboxBill(db, a!.id)).toMatchObject({ status: "new", recurringId: null });
    expect(await listBillRules(db)).toEqual([]);
  });

  it("leaves a bill unlinked by the user alone until the user links it", async () => {
    await linkBill(db, (await addInboxBill(db, bill({ reference: "1234567-2611" })))!.id, "HEP");
    const b = (await addInboxBill(db, bill({ reference: "1234567-2612", receivedAt: "2027-01-10" })))!;
    expect(b.status).toBe("linked");
    await unlinkBill(db, b.id);
    // The screen does this right after, and so does every scan.
    expect(await reconcileBills(db)).toEqual({ paid: 0, linked: 0 });
    expect(await getInboxBill(db, b.id)).toMatchObject({ status: "new", recurringId: null, instance: null });
    // Other bills of the issuer still link themselves, and this one again by hand.
    expect((await addInboxBill(db, bill({ reference: "1234567-2701", receivedAt: "2027-02-10" })))?.status).toBe("linked");
    await linkBill(db, b.id, "HEP");
    expect((await getInboxBill(db, b.id))?.status).toBe("linked");
  });

  it("does not move the bill of a skipped instance to the next one by itself", async () => {
    const a = (await addInboxBill(db, bill()))!;
    await linkBill(db, a.id, "HEP");
    await skipRecurring(db, "HEP", 11);
    await reconcileBills(db);
    expect(await getInboxBill(db, a.id)).toMatchObject({ status: "new", recurringId: null });
  });

  it("ignores a bill, hides it from the default list and brings it back", async () => {
    const a = await addInboxBill(db, bill());
    await ignoreBill(db, a!.id);
    expect(await listInboxBills(db)).toEqual([]);
    expect((await listInboxBills(db, ["ignored"])).length).toBe(1);
    await restoreBill(db, a!.id);
    expect(await getInboxBill(db, a!.id)).toMatchObject({ status: "new" });
  });

  it("counts a bill until it is both seen and linked", async () => {
    const a = await addInboxBill(db, bill());
    expect(await countBillsToHandle(db)).toBe(1); // not seen, not linked
    expect(await markBillsSeen(db, [a!.id])).toBe(true);
    expect(await countBillsToHandle(db)).toBe(1); // seen, not linked
    await linkBill(db, a!.id, "HEP");
    expect(await countBillsToHandle(db)).toBe(0); // seen and linked
    const b = await addInboxBill(db, bill());
    expect(b?.status).toBe("linked");
    expect(await countBillsToHandle(db)).toBe(1); // linked by itself, not seen
    await markBillsSeen(db, [a!.id, b!.id]);
    expect(await countBillsToHandle(db)).toBe(0);
    await unlinkBill(db, b!.id);
    expect(await countBillsToHandle(db)).toBe(1); // needs linking again
  });

  it("does not count paid and ignored bills, seen or not", async () => {
    const a = await addInboxBill(db, bill());
    await linkBill(db, a!.id, "HEP");
    const b = await addInboxBill(db, bill());
    const c = await addInboxBill(db, bill({ iban: HOLDING_IBAN, payeeName: "X", sender: "x@x.hr" }));
    expect(await countBillsToHandle(db)).toBe(3);
    await ignoreBill(db, b!.id);
    await ignoreBill(db, c!.id);
    await saveTransaction(db, (await getBillDraft(db, a!.id)).draft.input);
    expect((await getInboxBill(db, a!.id))?.status).toBe("entered");
    expect(await countBillsToHandle(db)).toBe(0);
  });

  it("takes the bills from before 'seen' existed as seen, once", async () => {
    const a = await addInboxBill(db, bill());
    await linkBill(db, a!.id, "HEP");
    await startBillsSeen(db);
    expect(await countBillsToHandle(db)).toBe(0);
    await addInboxBill(db, bill()); // links itself, after the start
    await startBillsSeen(db);
    expect(await countBillsToHandle(db)).toBe(1);
  });

  it("writes nothing for bills already seen", async () => {
    const a = await addInboxBill(db, bill());
    await markBillsSeen(db, [a!.id]);
    const seq = async () => (await db.select<{ seq: number }>("SELECT seq FROM sync_meta"))[0].seq;
    const before = await seq();
    expect(await markBillsSeen(db, [a!.id])).toBe(false);
    expect(await seq()).toBe(before);
  });

  it("suggests the item with the matching payee first", async () => {
    await addRecurring("VODA", { payee_id: "P2", amount: -2000 });
    const a = await addInboxBill(db, bill({ payeeName: "ZAGREBAČKI HOLDING d.o.o.", iban: HOLDING_IBAN, sender: "r@holding.hr" }));
    expect((await suggestRecurringForBill(db, a!.id)).map((i) => i.id)).toEqual(["VODA", "HEP"]);
  });
});

describe("a new recurring item from a bill", () => {
  const opts = { accountId: "A", today: "2026-12-29" };

  it("is filled in with the issuer, amount and due date, and takes the bill and the later ones", async () => {
    const a = await addInboxBill(db, bill({ payeeName: "PLIN-Opskrba d.o.o.", iban: HOLDING_IBAN, sender: "r@plin.hr", amount: 4791,
      dueDate: "2026-11-05", reference: "555-1" }));
    const draft = await draftRecurringForBill(db, a!.id, opts);
    expect(draft).toMatchObject({ accountId: "A", payeeId: null, payeeName: "PLIN-Opskrba", categoryId: null, amount: -4791,
      memo: null, splits: [], frequency: "monthly", interval: 1, nextDate: "2026-11-05", endDate: null, remaining: null, autoEnterDays: null });
    expect(draft.id).toBeUndefined();

    const id = await saveRecurring(db, { ...draft, categoryId: "bills" });
    await linkBill(db, a!.id, id);
    expect(await getInboxBill(db, a!.id)).toMatchObject({ status: "linked", recurringId: id, instance: 0 });
    const next = await addInboxBill(db, bill({ payeeName: "PLIN-Opskrba d.o.o.", iban: HOLDING_IBAN, sender: "r@plin.hr", amount: 5000,
      dueDate: "2026-12-05", reference: "555-2" }));
    expect(next).toMatchObject({ status: "linked", recurringId: id, instance: 1 });
  });

  it("takes the payee that is there already, with its account and usual category", async () => {
    await db.execute("INSERT INTO account (id, name, type, currency, opening_balance) VALUES ('B','Drugi','bank','EUR',0)");
    await saveTransaction(db, { accountId: "B", date: "2026-10-05", amount: -2000, payeeId: "P2", payeeName: null, categoryId: "water",
      transferAccountId: null, memo: null, number: null, splits: [] });
    const a = await addInboxBill(db, bill({ payeeName: "ZAGREBAČKI HOLDING d.o.o.", iban: HOLDING_IBAN, sender: "r@holding.hr" }));
    expect(await draftRecurringForBill(db, a!.id, opts)).toMatchObject(
      { accountId: "B", payeeId: "P2", payeeName: "Zagrebački holding", categoryId: "water", amount: -5120, nextDate: "2026-12-10" });
  });

  it("leaves empty what the bill does not say", async () => {
    const a = await addInboxBill(db, bill({ payeeName: null, iban: null, sender: '"Vodovod Primjer" <racuni@primjer.hr>', amount: null }));
    expect(await draftRecurringForBill(db, a!.id, opts)).toMatchObject({ payeeName: "Vodovod Primjer", amount: 0 });
    const b = await addInboxBill(db, bill({ payeeName: null, iban: null, sender: "racuni@primjer.hr", amount: null }));
    expect((await draftRecurringForBill(db, b!.id, opts)).amount).toBe(0);
  });
});
