import type { Cents } from "./money.ts";

export type BudgetFrequency = "monthly" | "yearly";

export interface BudgetItem {
  id: string;
  categoryId: string | null;
  name: string;
  amount: Cents;
  frequency: BudgetFrequency;
}

export interface CategoryNode {
  id: string;
  parentId: string | null;
}

export interface CategorizedAmount {
  categoryId: string | null;
  amount: Cents;
}

export function monthlyAmount(item: BudgetItem): Cents {
  return item.frequency === "yearly" ? Math.round(item.amount / 12) : item.amount;
}

/**
 * Maps every category to the budget item that covers it: the item on the category itself,
 * otherwise the item on the nearest ancestor (a subcategory with its own item is not
 * counted in its parent's item). Items on root categories (INCOME/EXPENSE) cover nothing.
 */
export function coverageMap(items: readonly BudgetItem[], categories: readonly CategoryNode[]): Map<string, string> {
  const byCat = new Map<string, string>();
  for (const it of items) if (it.categoryId) byCat.set(it.categoryId, it.id);
  const parent = new Map(categories.map((c) => [c.id, c.parentId]));
  const out = new Map<string, string>();
  for (const c of categories) {
    let cur: string | null = c.id;
    while (cur) {
      const p: string | null = parent.get(cur) ?? null;
      if (p === null) break; // roots are not budgetable
      const item = byCat.get(cur);
      if (item) {
        out.set(c.id, item);
        break;
      }
      cur = p;
    }
  }
  return out;
}

/** Sums categorized amounts (split lines, not split parents) per budget item. */
export function budgetActuals(
  items: readonly BudgetItem[],
  categories: readonly CategoryNode[],
  lines: readonly CategorizedAmount[],
): Map<string, Cents> {
  const cover = coverageMap(items, categories);
  const out = new Map<string, Cents>();
  for (const l of lines) {
    if (!l.categoryId) continue;
    const item = cover.get(l.categoryId);
    if (item) out.set(item, (out.get(item) ?? 0) + l.amount);
  }
  return out;
}
