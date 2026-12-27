import type { Db } from "./driver.ts";

/**
 * The shape of the category tree: the INCOME/EXPENSE roots and up to three levels below them.
 * Everything that names a category or adds up what is below it goes through here.
 */

/** Levels of categories below a root. */
export const MAX_CATEGORY_DEPTH = 3;

/** 0 = INCOME/EXPENSE root, 1 = category, 2 and 3 = subcategories. */
export type CategoryDepth = 0 | 1 | 2 | 3;

/** Joins the category `c` of a query with the two above it, for CATEGORY_PATH. */
export const CATEGORY_PARENTS = `
  LEFT JOIN category p ON p.id = c.parent_id
  LEFT JOIN category g ON g.id = p.parent_id`;

/** The name of the category `c` with those above it, without the root: "Car : Fuel : Diesel". */
export const CATEGORY_PATH = `
  CASE WHEN p.id IS NULL OR p.parent_id IS NULL THEN c.name
       WHEN g.id IS NULL OR g.parent_id IS NULL THEN p.name || ' : ' || c.name
       ELSE g.name || ' : ' || p.name || ' : ' || c.name END`;

export interface CategoryRow {
  id: string;
  parentId: string | null;
  name: string;
  kind: "income" | "expense";
  hidden: boolean;
  depth: CategoryDepth;
  /** The name with those above it, without the root; the root's own name for a root. */
  path: string;
  /** A category above it is hidden, so it is hidden too. */
  hiddenAbove: boolean;
}

/**
 * All categories: expenses, then income; in each the roots, then every category followed by its
 * subcategories, by name. Each is listed once even when the tree is damaged (repairCategoryRoots).
 */
export async function loadCategoryRows(db: Db): Promise<CategoryRow[]> {
  const rows = await db.select<{ id: string; parent_id: string | null; name: string; kind: "income" | "expense"; hidden: number }>(
    "SELECT id, parent_id, name, kind, hidden FROM category ORDER BY kind = 'income', name COLLATE NOCASE, id");
  const below = new Map<string | null, typeof rows>();
  for (const r of rows) below.set(r.parent_id, [...(below.get(r.parent_id) ?? []), r]);
  const seen = new Set<string>();
  const out: CategoryRow[] = [];
  const add = (r: (typeof rows)[number], above: CategoryRow | null) => {
    seen.add(r.id);
    const node: CategoryRow = {
      id: r.id, parentId: r.parent_id, name: r.name, kind: r.kind, hidden: !!r.hidden,
      depth: (r.parent_id === null ? 0 : Math.min((above?.depth ?? 0) + 1, MAX_CATEGORY_DEPTH)) as CategoryDepth,
      path: above && above.depth > 0 ? `${above.path} : ${r.name}` : r.name,
      hiddenAbove: !!above && above.depth > 0 && (above.hidden || above.hiddenAbove),
    };
    out.push(node);
    return node;
  };
  const addBelow = (above: CategoryRow) => {
    for (const r of below.get(above.id) ?? []) if (!seen.has(r.id)) addBelow(add(r, above));
  };
  for (const kind of ["expense", "income"]) {
    const roots = (below.get(null) ?? []).filter((r) => r.kind === kind).map((r) => add(r, null));
    roots.forEach(addBelow);
    // Not below any root (a circle, or a parent that is not there).
    for (const r of rows) if (r.kind === kind && r.parent_id !== null && !seen.has(r.id) && !reachesRoot(r.id, rows)) addBelow(add(r, null));
  }
  return out;
}

function reachesRoot(id: string, rows: readonly { id: string; parent_id: string | null }[]): boolean {
  const parent = new Map(rows.map((r) => [r.id, r.parent_id]));
  const passed = new Set<string>();
  for (let cur: string | null | undefined = id; cur !== null; cur = parent.get(cur)) {
    if (cur === undefined || passed.has(cur)) return false;
    passed.add(cur);
  }
  return true;
}
