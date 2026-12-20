import { budgetActuals, coverageMap, type Cents } from "@money/core";
import type { Db, Statement } from "./driver.ts";
import { newId } from "./write.ts";

export type BudgetKind = "income" | "expense";
export type BudgetFrequency = "monthly" | "yearly";

export interface BudgetLine {
  itemId: string;
  kind: BudgetKind;
  groupId: string | null;
  group: string | null;
  /** Group kind as imported ("income", "expense", "debt", ...), null without a group. */
  groupKind: string | null;
  /** Shown name: the item's own name, otherwise the category name. */
  name: string;
  /** The item's own name (free-named items such as "Income 1"). */
  customName: string | null;
  /** Category the item covers; null when it is not tied to a (non-root) category. */
  categoryId: string | null;
  /** Planned amount per `frequency`, positive. */
  amount: Cents;
  frequency: BudgetFrequency;
  /** Planned amount for one month, signed (income positive, expense negative). */
  monthlyBudget: Cents;
  /** Actual for the month, signed; null when the item has no category to measure. */
  actual: Cents | null;
}

export interface BudgetTotals {
  /** Planned for the month, signed. */
  plan: Cents;
  /** Everything of this kind in the month (all categories), signed. */
  actual: Cents;
  /** The part of `actual` that falls under budget items with a category. */
  covered: Cents;
  /** The part of `actual` no budget item covers. */
  other: Cents;
}

export interface BudgetMonth {
  lines: BudgetLine[];
  income: BudgetTotals;
  expense: BudgetTotals;
}

/**
 * Active budget for a month ("YYYY-MM"). An item's actual is the categorized amount (split lines
 * instead of split parents) of its category and of subcategories without their own item. Items
 * without a category, or on a root category (Money's free-named income items), have no actual;
 * the totals still count all income and expense of the month, so the actual income is known.
 */
export async function getBudgetMonth(db: Db, month: string): Promise<BudgetMonth> {
  const items = await db.select<{
    id: string; grp: string | null; group_id: string | null; group_kind: string | null; kind: BudgetKind;
    name: string; custom: string | null; amount: number; frequency: BudgetFrequency; category_id: string | null;
    is_root: number | null;
  }>(
    `SELECT i.id, g.name AS grp, i.group_id, g.kind AS group_kind,
            CASE WHEN coalesce(g.kind, c.kind, CASE WHEN i.amount > 0 THEN 'income' END) = 'income'
                 THEN 'income' ELSE 'expense' END AS kind,
            coalesce(i.name, c.name) AS name, i.name AS custom, i.amount, i.frequency,
            i.category_id, c.parent_id IS NULL AS is_root
       FROM budget b
       JOIN budget_item i ON i.budget_id = b.id
       LEFT JOIN budget_group g ON g.id = i.group_id
       LEFT JOIN category c ON c.id = i.category_id
      WHERE b.active = 1
      ORDER BY g.sort_order, name COLLATE NOCASE`,
  );
  const lines = await db.select<{ category_id: string; amount: number }>(
    `SELECT category_id, sum(amount) AS amount FROM (
        SELECT t.category_id, t.amount FROM txn t
         WHERE t.category_id IS NOT NULL AND substr(t.date, 1, 7) = ?
        UNION ALL
        SELECT s.category_id, s.amount FROM txn_split s JOIN txn t ON t.id = s.transaction_id
         WHERE s.category_id IS NOT NULL AND substr(t.date, 1, 7) = ?)
      GROUP BY category_id`,
    [month, month],
  );
  const cats = await db.select<{ id: string; parent_id: string | null; kind: BudgetKind }>(
    "SELECT id, parent_id, kind FROM category");
  const actual = budgetActuals(
    items.map((i) => ({ id: i.id, categoryId: i.category_id, name: i.name, amount: i.amount, frequency: i.frequency })),
    cats.map((c) => ({ id: c.id, parentId: c.parent_id })),
    lines.map((l) => ({ categoryId: l.category_id, amount: l.amount })),
  );
  const out: BudgetLine[] = items.map((i) => {
    const measured = i.category_id !== null && !i.is_root;
    return {
      itemId: i.id,
      kind: i.kind,
      groupId: i.group_id,
      group: i.grp,
      groupKind: i.group_kind,
      name: i.name ?? "",
      customName: i.custom,
      categoryId: measured ? i.category_id : null,
      amount: Math.abs(i.amount),
      frequency: i.frequency,
      monthlyBudget: i.frequency === "yearly" ? Math.round(i.amount / 12) : i.amount,
      actual: measured ? actual.get(i.id) ?? 0 : null,
    };
  });

  const kindOf = new Map(cats.map((c) => [c.id, c.kind]));
  const totals = (kind: BudgetKind): BudgetTotals => {
    const mine = out.filter((l) => l.kind === kind);
    const all = lines.filter((l) => kindOf.get(l.category_id) === kind).reduce((s, l) => s + l.amount, 0);
    const covered = mine.reduce((s, l) => s + (l.actual ?? 0), 0);
    return { plan: mine.reduce((s, l) => s + l.monthlyBudget, 0), actual: all, covered, other: all - covered };
  };
  return { lines: out, income: totals("income"), expense: totals("expense") };
}

/** A transaction line counted in a budget item's actual amount (a split line on its own). */
export interface BudgetItemTransaction {
  /** The transaction (for a split line: the split transaction). */
  txnId: string;
  date: string;
  account: string;
  payee: string | null;
  /** The line's category (the item's own one or a subcategory it covers). */
  category: string | null;
  memo: string | null;
  /** As stored: negative for spending, positive for income and refunds. */
  amount: number;
}

/**
 * The lines behind a budget item's actual amount in `month` (YYYY-MM): the same rule as
 * getBudgetMonth, i.e. the item's category and the subcategories without an item of their own,
 * split lines counted by their own category. Newest first. Empty for an item without a category
 * or on a root category (those are not measured).
 */
export async function budgetItemTransactions(db: Db, itemId: string, month: string): Promise<BudgetItemTransaction[]> {
  const items = await db.select<{ id: string; category_id: string | null; name: string; amount: number; frequency: "monthly" | "yearly" }>(
    `SELECT i.id, i.category_id, coalesce(i.name, '') AS name, i.amount, i.frequency
       FROM budget b JOIN budget_item i ON i.budget_id = b.id WHERE b.active = 1`);
  const cats = await db.select<{ id: string; parent_id: string | null }>("SELECT id, parent_id FROM category");
  const cover = coverageMap(
    items.map((i) => ({ id: i.id, categoryId: i.category_id, name: i.name, amount: i.amount, frequency: i.frequency })),
    cats.map((c) => ({ id: c.id, parentId: c.parent_id })),
  );
  const covered = [...cover].filter(([, item]) => item === itemId).map(([cat]) => cat);
  if (!covered.length) return [];
  const marks = covered.map(() => "?").join(", ");
  return db.select<BudgetItemTransaction>(
    `SELECT l.txn_id AS txnId, t.date, a.name AS account, p.name AS payee, c.name AS category, l.memo, l.amount
       FROM (SELECT t.id AS txn_id, t.category_id, t.payee_id, t.memo, t.amount, 0 AS line_no FROM txn t
              WHERE t.category_id IN (${marks}) AND substr(t.date, 1, 7) = ?
             UNION ALL
             SELECT s.transaction_id, s.category_id, coalesce(s.payee_id, t.payee_id), coalesce(s.memo, t.memo), s.amount, s.line_no
               FROM txn_split s JOIN txn t ON t.id = s.transaction_id
              WHERE s.category_id IN (${marks}) AND substr(t.date, 1, 7) = ?) l
       JOIN txn t ON t.id = l.txn_id
       JOIN account a ON a.id = t.account_id
       LEFT JOIN payee p ON p.id = l.payee_id
       LEFT JOIN category c ON c.id = l.category_id
      ORDER BY t.date DESC, t.seq DESC, l.line_no`,
    [...covered, month, ...covered, month],
  );
}

export interface BudgetGroupOption {
  id: string;
  name: string;
  kind: BudgetKind;
}

/** Groups of the active budget usable for new items (income or expense groups). */
export async function listBudgetGroups(db: Db): Promise<BudgetGroupOption[]> {
  return db.select<BudgetGroupOption>(
    `SELECT g.id, g.name, g.kind FROM budget_group g JOIN budget b ON b.id = g.budget_id
      WHERE b.active = 1 AND g.kind IN ('income', 'expense') ORDER BY g.sort_order, g.name COLLATE NOCASE`);
}

export interface BudgetItemInput {
  id?: string;
  kind: BudgetKind;
  categoryId: string | null;
  /** Own name; required when there is no category. */
  name: string | null;
  groupId: string | null;
  /** Planned amount per frequency, positive (the sign follows from `kind`). */
  amount: Cents;
  frequency: BudgetFrequency;
}

/** Creates or updates an item of the active budget (creating the budget if there is none). */
export async function saveBudgetItem(db: Db, input: BudgetItemInput): Promise<string> {
  const name = input.name?.trim() || null;
  const errors: string[] = [];
  if (!input.categoryId && !name) errors.push("Odaberi kategoriju ili upiši naziv stavke.");
  if (!Number.isSafeInteger(input.amount) || input.amount < 0) errors.push("Neispravan iznos.");
  if (input.frequency !== "monthly" && input.frequency !== "yearly") errors.push("Neispravna učestalost.");
  if (input.categoryId) {
    const [c] = await db.select<{ kind: string; parent_id: string | null }>(
      "SELECT kind, parent_id FROM category WHERE id = ?", [input.categoryId]);
    if (!c || c.parent_id === null) errors.push("Odaberi kategoriju s popisa.");
    else if (c.kind !== input.kind) errors.push(input.kind === "income" ? "Odaberi prihodnu kategoriju." : "Odaberi kategoriju rashoda.");
  }
  if (input.groupId) {
    const [g] = await db.select<{ kind: string }>("SELECT kind FROM budget_group WHERE id = ?", [input.groupId]);
    if (!g || g.kind !== input.kind) errors.push("Grupa ne odgovara vrsti stavke.");
  }
  if (errors.length) throw new Error(errors.join(" "));

  const stmts: Statement[] = [];
  let [budget] = await db.select<{ id: string }>("SELECT id FROM budget WHERE active = 1 LIMIT 1");
  if (!budget) {
    budget = { id: newId() };
    stmts.push({ sql: "INSERT INTO budget (id, name, active) VALUES (?, 'Budžet', 1)", params: [budget.id] });
  }
  if (input.categoryId) {
    const [dup] = await db.select<{ id: string }>(
      "SELECT id FROM budget_item WHERE budget_id = ? AND category_id = ? AND id <> ?",
      [budget.id, input.categoryId, input.id ?? ""]);
    if (dup) throw new Error("Za ovu kategoriju već postoji stavka budžeta.");
  }
  const id = input.id ?? newId();
  const signed = input.kind === "income" ? input.amount : -input.amount;
  if (input.id) {
    const [existing] = await db.select<{ category_id: string | null }>(
      "SELECT category_id FROM budget_item WHERE id = ?", [input.id]);
    if (!existing) throw new Error("Stavka budžeta više ne postoji.");
    // A free-named item keeps its (root) category when none is picked.
    stmts.push({
      sql: `UPDATE budget_item SET category_id = ?, name = ?, group_id = ?, amount = ?, frequency = ? WHERE id = ?`,
      params: [input.categoryId ?? (name ? existing.category_id : null), name, input.groupId, signed, input.frequency, id],
    });
  } else {
    stmts.push({
      sql: `INSERT INTO budget_item (id, budget_id, group_id, category_id, name, amount, frequency)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [id, budget.id, input.groupId, input.categoryId, name, signed, input.frequency],
    });
  }
  await db.batch(stmts);
  return id;
}

export async function deleteBudgetItem(db: Db, id: string): Promise<void> {
  await db.execute("DELETE FROM budget_item WHERE id = ?", [id]);
}
