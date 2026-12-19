import { beforeEach, describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import {
  cashFlowForecast, clearInstanceOverride, getInstanceOverride, getRecurringDraft, listDueInstances, listUpcoming,
  listUpcomingInstances, migrate, pendingAutoEntries, saveInstanceOverride, saveTransaction, skipRecurring,
} from "../src/index.ts";

let db: NodeDb;

beforeEach(async () => {
  db = new NodeDb(":memory:");
  await migrate(db);
  await db.batch([
    { sql: "INSERT INTO account (id, name, type, currency, opening_balance) VALUES ('A','Tekući','bank','EUR',100000)" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('EXP',NULL,'EXPENSE','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('bills','EXP','Bills','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('water','EXP','Water','expense')" },
    { sql: "INSERT INTO payee (id, name) VALUES ('P','Holding')" },
    { sql: `INSERT INTO recurring (id, account_id, payee_id, category_id, amount, frequency, interval, anchor_date,
              anchor_instance, next_instance, finished)
            VALUES ('R','A','P','bills',-3000,'monthly',1,'2027-01-15',0,0,0)` },
  ]);
});

describe("changing one instance", () => {
  it("lists every instance in a period and applies a change to one of them only", async () => {
    // The bill for March arrived early: other amount, a few days later, split.
    const draft = (await getRecurringDraft(db, "R", 2))!;
    expect(draft).toMatchObject({ instance: 2, dueDate: "2027-03-15", overridden: false });
    await saveInstanceOverride(db, "R", 2, {
      ...draft.input, date: "2027-03-18", amount: -4500, categoryId: null,
      splits: [{ categoryId: "bills", amount: -3000, memo: null }, { categoryId: "water", amount: -1500, memo: null }],
    });
    const list = await listUpcomingInstances(db, "2027-04-30");
    expect(list.map((i) => `${i.instance} ${i.dueDate} ${i.amount} ${i.category}${i.overridden ? " *" : ""}`)).toEqual([
      "0 2027-01-15 -3000 Bills", "1 2027-02-15 -3000 Bills", "2 2027-03-18 -4500 (split) *", "3 2027-04-15 -3000 Bills",
    ]);
    expect((await listDueInstances(db, "2027-03-31")).map((d) => d.amount)).toEqual([-3000, -3000, -4500]);
    const f = await cashFlowForecast(db, { accountIds: ["A"], today: "2027-01-01", until: "2027-03-31", includeOverdue: true, trendMonths: 0 });
    expect(f.items.map((i) => `${i.date} ${i.amount}`)).toEqual(["2027-01-15 -3000", "2027-02-15 -3000", "2027-03-18 -4500"]);
  });

  it("enters the changed instance and drops the change afterwards", async () => {
    const base = (await getRecurringDraft(db, "R"))!;
    await saveInstanceOverride(db, "R", 0, { ...base.input, amount: -3333 });
    const draft = (await getRecurringDraft(db, "R"))!;
    expect(draft).toMatchObject({ overridden: true, input: { amount: -3333, payeeName: "Holding" } });
    expect((await listUpcoming(db))[0].amount).toBe(-3333);
    await saveTransaction(db, draft.input);
    expect(await getInstanceOverride(db, "R", 0)).toBeNull();
    expect((await getRecurringDraft(db, "R"))?.input.amount).toBe(-3000);
  });

  it("skipping uses up the change; clearing returns to the template; past instances are refused", async () => {
    const base = (await getRecurringDraft(db, "R"))!;
    await saveInstanceOverride(db, "R", 1, { ...base.input, date: "2027-02-20", amount: -1 });
    await clearInstanceOverride(db, "R", 1);
    expect((await getRecurringDraft(db, "R", 1))?.overridden).toBe(false);
    await saveInstanceOverride(db, "R", 0, { ...base.input, amount: -1 });
    await skipRecurring(db, "R", 0);
    expect(await getInstanceOverride(db, "R", 0)).toBeNull();
    await expect(saveInstanceOverride(db, "R", 0, base.input)).rejects.toThrow(/već unesena/);
  });

  it("auto-enters an instance on its changed date", async () => {
    await db.execute("UPDATE recurring SET auto_enter_days = 0 WHERE id = 'R'");
    const base = (await getRecurringDraft(db, "R"))!;
    await saveInstanceOverride(db, "R", 0, { ...base.input, date: "2027-01-20" });
    expect(await pendingAutoEntries(db, "2027-01-16")).toEqual([]);
    expect((await pendingAutoEntries(db, "2027-01-20")).map((d) => d.dueDate)).toEqual(["2027-01-20"]);
  });
});
