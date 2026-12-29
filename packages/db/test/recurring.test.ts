import { beforeEach, describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import {
  deleteRecurring,
  enterAutoEntries,
  getRecurring,
  saveRecurring,
  type RecurringInput,
  getRecurringDraft,
  getTransaction,
  listAccounts,
  listDueInstances,
  listUpcoming,
  migrate,
  pendingAutoEntries,
  saveTransaction,
  skipRecurring,
} from "../src/index.ts";

let db: NodeDb;

async function addRecurring(id: string, over: Record<string, string | number | null> = {}) {
  const r = {
    id, account_id: "A", payee_id: "P1", category_id: "bills", transfer_account_id: null, amount: -4648,
    memo: "struja", frequency: "monthly", interval: 1, anchor_date: "2026-11-25", anchor_instance: 10,
    next_instance: 11, end_date: null, max_count: null, auto_enter_days: null, finished: 0, ...over,
  };
  const cols = Object.keys(r);
  await db.execute(`INSERT INTO recurring (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`, Object.values(r));
}

beforeEach(async () => {
  db = new NodeDb(":memory:");
  await migrate(db);
  await db.batch([
    { sql: "INSERT INTO account (id, name, type, currency, opening_balance) VALUES ('A','Tekući','bank','EUR',100000)" },
    { sql: "INSERT INTO account (id, name, type, currency, opening_balance) VALUES ('B','Štednja','bank','EUR',0)" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('EXP',NULL,'EXPENSE','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('bills','EXP','Bills','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('water','EXP','Water','expense')" },
    { sql: "INSERT INTO payee (id, name) VALUES ('P1','HEP')" },
  ]);
});

const balances = async () => Object.fromEntries((await listAccounts(db)).map((a) => [a.id, a.balance]));

describe("recurring items", () => {
  it("enters the next instance from the template and advances the schedule", async () => {
    await addRecurring("R");
    const draft = await getRecurringDraft(db, "R");
    expect(draft?.dueDate).toBe("2026-12-25");
    expect(draft?.input).toMatchObject({ amount: -4648, categoryId: "bills", payeeName: "HEP", memo: "struja" });

    // The user may change amount and date before entering.
    const id = await saveTransaction(db, { ...draft!.input, amount: -5000, date: "2026-12-20" });
    const row = (await db.select<{ recurring_id: string; recurring_instance: number }>(
      "SELECT recurring_id, recurring_instance FROM txn WHERE id = ?", [id]))[0];
    expect(row).toEqual({ recurring_id: "R", recurring_instance: 11 });
    expect((await getRecurringDraft(db, "R"))?.dueDate).toBe("2027-01-25");
    expect(await balances()).toEqual({ A: 95000, B: 0 });
  });

  it("refuses to enter the same instance twice", async () => {
    await addRecurring("R");
    const draft = (await getRecurringDraft(db, "R"))!;
    await saveTransaction(db, draft.input);
    await expect(saveTransaction(db, draft.input)).rejects.toThrow(/već unesena/);
    expect((await db.select("SELECT id FROM txn")).length).toBe(1);
  });

  it("skips an instance without a transaction", async () => {
    await addRecurring("R");
    await skipRecurring(db, "R", 11);
    expect((await getRecurringDraft(db, "R"))?.dueDate).toBe("2027-01-25");
    expect(await db.select("SELECT id FROM txn")).toEqual([]);
  });

  it("finishes one-off and bounded items", async () => {
    await addRecurring("ONCE", { frequency: "once", anchor_date: "2026-12-01", anchor_instance: 0, next_instance: 0 });
    await addRecurring("LAST", { max_count: 12 });
    await saveTransaction(db, (await getRecurringDraft(db, "ONCE"))!.input);
    await skipRecurring(db, "LAST", 11);
    expect(await getRecurringDraft(db, "ONCE")).toBeNull();
    expect(await getRecurringDraft(db, "LAST")).toBeNull();
    expect(await listUpcoming(db)).toEqual([]);
  });

  it("enters split and transfer templates", async () => {
    await addRecurring("S", { category_id: null, amount: -3000 });
    await db.batch([
      { sql: "INSERT INTO recurring_split (id, recurring_id, line_no, amount, category_id) VALUES ('s1','S',0,-1000,'water')" },
      { sql: "INSERT INTO recurring_split (id, recurring_id, line_no, amount, category_id) VALUES ('s2','S',1,-2000,'bills')" },
    ]);
    await addRecurring("X", { category_id: null, transfer_account_id: "B", amount: -10000 });
    const splitId = await saveTransaction(db, (await getRecurringDraft(db, "S"))!.input);
    await saveTransaction(db, (await getRecurringDraft(db, "X"))!.input);
    expect((await getTransaction(db, splitId))?.splits.map((s) => s.amount)).toEqual([-1000, -2000]);
    expect(await balances()).toEqual({ A: 87000, B: 10000 });
  });

  it("auto-enters every due instance of auto-enter items, including missed ones", async () => {
    await addRecurring("AUTO", { auto_enter_days: 0, anchor_date: "2026-10-05", anchor_instance: 0, next_instance: 0 });
    await addRecurring("MANUAL", { anchor_date: "2026-10-05", anchor_instance: 0, next_instance: 0 });
    const pending = await pendingAutoEntries(db, "2026-12-19");
    expect(pending.map((p) => p.dueDate)).toEqual(["2026-10-05", "2026-11-05", "2026-12-05"]);
    expect((await enterAutoEntries(db, "2026-12-19")).map((d) => d.dueDate)).toEqual(["2026-10-05", "2026-11-05", "2026-12-05"]);
    expect(await pendingAutoEntries(db, "2026-12-19")).toEqual([]);
    expect((await getRecurringDraft(db, "AUTO"))?.dueDate).toBe("2027-01-05");
    expect((await getRecurringDraft(db, "MANUAL"))?.dueDate).toBe("2026-10-05");
  });
});

describe("editing recurring items", () => {
  const base: RecurringInput = {
    accountId: "A", payeeId: null, payeeName: "Netflix", categoryId: "bills", transferAccountId: null,
    amount: -1399, memo: null, splits: [], frequency: "monthly", interval: 1, nextDate: "2027-01-10",
    endDate: null, remaining: null, autoEnterDays: null,
  };

  it("creates an item with a new payee and schedules it", async () => {
    const id = await saveRecurring(db, base);
    expect((await getRecurringDraft(db, id))?.dueDate).toBe("2027-01-10");
    expect(await getRecurring(db, id)).toMatchObject({ ...base, id, payeeId: expect.any(String) });
    expect((await db.select("SELECT name FROM payee WHERE name = 'Netflix'")).length).toBe(1);
    await skipRecurring(db, id, 0);
    expect((await getRecurringDraft(db, id))?.dueDate).toBe("2027-02-10");
  });

  it("re-anchors an edited schedule at the next instance, keeping entered instances", async () => {
    await addRecurring("R");
    const entered = await saveTransaction(db, (await getRecurringDraft(db, "R"))!.input); // instance 11
    const cur = (await getRecurring(db, "R"))!;
    expect(cur.nextDate).toBe("2027-01-25");
    await saveRecurring(db, { ...cur, frequency: "yearly", nextDate: "2027-03-01", remaining: 2, amount: -6000 });
    const draft = (await getRecurringDraft(db, "R"))!;
    expect(draft).toMatchObject({ instance: 12, dueDate: "2027-03-01" });
    expect(draft.input.amount).toBe(-6000);
    await skipRecurring(db, "R", 12);
    expect((await getRecurringDraft(db, "R"))?.dueDate).toBe("2028-03-01");
    await skipRecurring(db, "R", 13);
    expect(await getRecurringDraft(db, "R")).toBeNull(); // two remaining were used up
    expect((await db.select("SELECT recurring_instance FROM txn WHERE id = ?", [entered]))[0])
      .toEqual({ recurring_instance: 11 });
  });

  it("stores split templates and validates the input", async () => {
    const id = await saveRecurring(db, {
      ...base, categoryId: null, amount: -3000,
      splits: [{ categoryId: "water", amount: -1000, memo: null }, { categoryId: "bills", amount: -2000, memo: "x" }],
    });
    expect((await getRecurring(db, id))?.splits.map((s) => s.amount)).toEqual([-1000, -2000]);
    await expect(saveRecurring(db, { ...base, amount: 0 })).rejects.toThrow(/iznos/);
    await expect(saveRecurring(db, { ...base, endDate: "2026-01-01" })).rejects.toThrow(/Završetak/);
    await expect(saveRecurring(db, { ...base, transferAccountId: "A", categoryId: null })).rejects.toThrow(/drugi račun/);
  });

  it("stores a transfer out of an account or into it, without a payee, and changes one back", async () => {
    const transfer = { ...base, payeeName: null, categoryId: null, transferAccountId: "B", nextDate: "2026-10-10" };
    const out = await saveRecurring(db, { ...transfer, amount: -10000 });
    const into = await saveRecurring(db, { ...transfer, amount: 2500 });
    expect(await getRecurring(db, out)).toMatchObject({ transferAccountId: "B", categoryId: null, payeeId: null, amount: -10000 });
    for (const id of [out, into]) await saveTransaction(db, (await getRecurringDraft(db, id))!.input);
    expect(await balances()).toEqual({ A: 92500, B: 7500 });
    await saveRecurring(db, { ...(await getRecurring(db, out))!, transferAccountId: null, categoryId: "bills" });
    expect(await getRecurring(db, out)).toMatchObject({ transferAccountId: null, categoryId: "bills" });
  });

  it("deletes an item and unlinks its transactions", async () => {
    await addRecurring("R");
    const t = await saveTransaction(db, (await getRecurringDraft(db, "R"))!.input);
    await deleteRecurring(db, "R");
    expect(await listUpcoming(db)).toEqual([]);
    expect((await db.select("SELECT recurring_id FROM txn WHERE id = ?", [t]))[0]).toEqual({ recurring_id: null });
  });
});

describe("due instances", () => {
  it("lists every unpaid instance up to a date, overdue ones included", async () => {
    await addRecurring("M"); // monthly, next 2026-12-25
    await addRecurring("W", { frequency: "weekly", anchor_date: "2026-12-07", anchor_instance: 0, next_instance: 0, amount: -100 });
    await addRecurring("DONE", { finished: 1 });
    const list = await listDueInstances(db, "2027-01-03");
    expect(list.map((d) => `${d.recurringId} ${d.dueDate}`)).toEqual([
      "W 2026-12-07", "W 2026-12-14", "W 2026-12-21", "M 2026-12-25", "W 2026-12-28",
    ]);
  });
});

