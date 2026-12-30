import type { Db, Statement } from "./driver.ts";
import { loadCategoryRows, MAX_CATEGORY_DEPTH, type CategoryRow } from "./categoryTree.ts";
import { replaceInRules } from "./statementRules.ts";
import type { CategoryOption } from "./write.ts";

export interface CategoryNode extends CategoryRow {
  /** Transactions and split lines that use this category directly. */
  usage: number;
  /** Recurring items and budget lines that use this category. */
  references: number;
}

/** Whole category tree (roots, categories, subcategories, hidden included) in display order. */
export async function listCategoryTree(db: Db): Promise<CategoryNode[]> {
  const count = async (tables: readonly string[]) => new Map((await db.select<{ id: string; n: number }>(
    `SELECT id, sum(n) AS n FROM (${tables.map((t) =>
      `SELECT category_id AS id, count(*) AS n FROM ${t} WHERE category_id IS NOT NULL GROUP BY category_id`).join(" UNION ALL ")}) GROUP BY id`,
  )).map((r) => [r.id, r.n]));
  const used = await count(["txn", "txn_split"]);
  const refs = await count(["recurring", "recurring_split", "budget_item"]);
  return (await loadCategoryRows(db)).map((c) => ({ ...c, usage: used.get(c.id) ?? 0, references: refs.get(c.id) ?? 0 }));
}

/** Levels a category takes with everything below it: 1 without subcategories. */
export function categoryHeight(tree: readonly { id: string; parentId: string | null }[], id: string): number {
  const below = tree.filter((n) => n.parentId === id);
  return 1 + Math.max(0, ...below.map((n) => categoryHeight(tree, n.id)));
}

/** Ids of everything below a category. */
export function categoriesBelow(tree: readonly { id: string; parentId: string | null }[], id: string): string[] {
  return tree.filter((n) => n.parentId === id).flatMap((n) => [n.id, ...categoriesBelow(tree, n.id)]);
}

/** Names of the main groups in Money files and in new databases (they cannot be renamed). */
const ROOT_NAMES = ["INCOME", "EXPENSE", "PRIHODI", "RASHODI"];

/**
 * Income and expense have one main group each. A category that lost its parent (deleted on one
 * device while another added a subcategory to it) would count as one more: it goes below the
 * main group of its kind. Every device picks the same group. Then repairDepth. Returns how many
 * were moved.
 */
export async function repairCategoryRoots(db: Db): Promise<number> {
  const roots = await db.select<{ id: string; name: string; kind: string; children: number; grandchildren: number }>(
    `SELECT r.id, r.name, r.kind,
            (SELECT count(*) FROM category c WHERE c.parent_id = r.id) AS children,
            (SELECT count(*) FROM category c JOIN category g ON g.parent_id = c.id WHERE c.parent_id = r.id) AS grandchildren
       FROM category r WHERE r.parent_id IS NULL ORDER BY r.id`);
  const stmts: Statement[] = [];
  let moved = 0;
  for (const kind of ["expense", "income"]) {
    const named = (r: { name: string }) => Number(ROOT_NAMES.includes(r.name.toUpperCase()));
    const [main, ...rest] = roots.filter((r) => r.kind === kind)
      .sort((a, b) => named(b) - named(a) || b.children - a.children);
    for (const r of rest) {
      // A whole second tree: its categories move up one level and stay on the levels they had.
      if (r.grandchildren) stmts.push({ sql: "UPDATE category SET parent_id = ? WHERE parent_id = ?", params: [main.id, r.id] });
      stmts.push({ sql: "UPDATE category SET parent_id = ? WHERE id = ?", params: [main.id, r.id] });
      moved++;
    }
  }
  if (stmts.length) await db.batch(stmts);
  return moved + await repairDepth(db);
}

/**
 * Categories moved on two devices at the same time can end up in a circle (each below the other)
 * or too deep. The first of a circle (by id) goes to the main group, one that is too deep to the
 * lowest category above it that may have subcategories. The same on every device.
 */
async function repairDepth(db: Db): Promise<number> {
  const rows = await db.select<{ id: string; parent_id: string | null; kind: string }>("SELECT id, parent_id, kind FROM category ORDER BY id");
  const byId = new Map(rows.map((r) => [r.id, r]));
  /** From the category up to its root; null when there is no root above it. */
  const upTo = (id: string): string[] | null => {
    const path: string[] = [];
    for (let r = byId.get(id); r; r = byId.get(r.parent_id!)) {
      if (path.includes(r.id)) return null;
      path.push(r.id);
      if (r.parent_id === null) return path;
    }
    return null;
  };
  const moved: Statement[] = [];
  const move = (r: (typeof rows)[number], parentId: string) => {
    r.parent_id = parentId;
    moved.push({ sql: "UPDATE category SET parent_id = ? WHERE id = ?", params: [parentId, r.id] });
  };
  for (const r of rows) {
    if (upTo(r.id)) continue;
    const root = rows.find((x) => x.parent_id === null && x.kind === r.kind);
    // Only a category of the circle itself: those hanging below it come along.
    if (root && inCircle(r.id, (id) => byId.get(id)?.parent_id ?? null)) move(r, root.id);
  }
  for (const r of rows) {
    const path = upTo(r.id);
    // The path has the category itself, those above it and the root.
    if (path && path.length - 1 > MAX_CATEGORY_DEPTH) move(r, path[path.length - MAX_CATEGORY_DEPTH]);
  }
  if (moved.length) await db.batch(moved);
  return moved.length;
}

function inCircle(id: string, parentOf: (id: string) => string | null): boolean {
  const passed = new Set<string>();
  for (let cur = parentOf(id); cur !== null && !passed.has(cur); cur = parentOf(cur)) {
    if (cur === id) return true;
    passed.add(cur);
  }
  return false;
}

async function getNode(db: Db, id: string): Promise<CategoryNode> {
  const node = (await listCategoryTree(db)).find((n) => n.id === id);
  if (!node) throw new Error("Kategorija ne postoji.");
  return node;
}

async function assertUniqueName(db: Db, parentId: string, name: string, exceptId: string | null): Promise<string> {
  const clean = name.trim();
  if (!clean) throw new Error("Naziv ne može biti prazan.");
  const [dup] = await db.select<{ id: string }>(
    "SELECT id FROM category WHERE parent_id = ? AND lower(name) = lower(?) AND id IS NOT ?", [parentId, clean, exceptId]);
  if (dup) throw new Error(`Kategorija „${clean}” već postoji na tom mjestu.`);
  return clean;
}

/** Adds a category under a root or, as a subcategory, under a category. Returns its id. */
export async function createCategory(db: Db, parentId: string, name: string): Promise<string> {
  const parent = await getNode(db, parentId);
  if (parent.depth >= MAX_CATEGORY_DEPTH) throw new Error("Kategorije mogu imati najviše tri razine.");
  const clean = await assertUniqueName(db, parentId, name, null);
  const id = globalThis.crypto.randomUUID();
  await db.batch([{
    sql: "INSERT INTO category (id, parent_id, name, kind, hidden) VALUES (?, ?, ?, ?, 0)",
    params: [id, parentId, clean, parent.kind],
  }]);
  return id;
}

/** The parts of a typed category: "Car : Fuel" or "Car:Fuel" is Fuel below Car. */
const categoryParts = (text: string): string[] => text.split(":").map((p) => p.trim()).filter(Boolean);

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** What adding a category typed while entering a transaction comes to (see planCategory). */
export interface CategoryPlan {
  /** "new": it will be added; "hidden": it is there, but hidden; "exists": it is there. */
  status: "new" | "hidden" | "exists" | "empty" | "too-deep";
  /** The whole name with those above it, as in the list of categories. */
  path: string;
  /** The category, or the lowest one above it, that is already there (a root at the least). */
  found: CategoryRow | null;
  /** Names to add below `found`, from the top one. */
  names: string[];
  /** Hidden categories that will show again: the category itself and those above it. */
  unhide: CategoryRow[];
}

/** Looks a typed name up below a category (null: below the main group of the kind). */
export function planCategory(tree: readonly CategoryRow[], kind: "income" | "expense", parentId: string | null, text: string): CategoryPlan {
  const parts = categoryParts(text);
  let found = tree.find((n) => (parentId ? n.id === parentId : n.depth === 0 && n.kind === kind)) ?? null;
  let i = 0;
  for (; found && i < parts.length; i++) {
    const next = tree.find((n) => n.parentId === found!.id && sameName(n.name, parts[i]));
    if (!next) break;
    found = next;
  }
  const names = parts.slice(i);
  const unhide: CategoryRow[] = [];
  for (let up = found; up && up.depth > 0; up = tree.find((n) => n.id === up!.parentId) ?? null) if (up.hidden) unhide.push(up);
  const above = found && found.depth > 0 ? [found.path] : [];
  return {
    status: !parts.length || !found ? "empty" : found.depth + names.length > MAX_CATEGORY_DEPTH ? "too-deep"
      : names.length ? "new" : unhide.length ? "hidden" : "exists",
    path: [...above, ...names].join(" : "), found, names, unhide,
  };
}

/**
 * Where a text typed into the category field most likely belongs: "Car : Tolls" goes below Car
 * when there is one, and a name that a single hidden category has, to that category's place.
 */
export function suggestCategoryPlace(tree: readonly CategoryRow[], kind: "income" | "expense", text: string): { parentId: string | null; name: string } {
  const parts = categoryParts(text);
  if (parts.length > 1) {
    // The last part stays the name, also when it is there already.
    const { found, names } = planCategory(tree, kind, null, parts.slice(0, -1).join(" : "));
    return { parentId: found && found.depth > 0 ? found.id : null, name: [...names, parts[parts.length - 1]].join(" : ") };
  }
  const name = parts[0] ?? "";
  const hidden = tree.filter((n) => n.depth > 0 && n.kind === kind && (n.hidden || n.hiddenAbove) && sameName(n.name, name));
  return { parentId: hidden.length === 1 && hidden[0].depth > 1 ? hidden[0].parentId : null, name };
}

/**
 * Adds what planCategory says (with the categories above it that are not there yet) and shows
 * hidden ones again; one that is there is only returned. All in one transaction.
 */
export async function addCategory(db: Db, kind: "income" | "expense", parentId: string | null, text: string): Promise<CategoryOption> {
  const plan = planCategory(await loadCategoryRows(db), kind, parentId, text);
  if (plan.status === "empty") throw new Error("Naziv ne može biti prazan.");
  if (plan.status === "too-deep") throw new Error("Kategorije mogu imati najviše tri razine.");
  const stmts: Statement[] = plan.unhide.map((c) => ({ sql: "UPDATE category SET hidden = 0 WHERE id = ?", params: [c.id] }));
  let id = plan.found!.id;
  for (const name of plan.names) {
    const child = globalThis.crypto.randomUUID();
    stmts.push({
      sql: "INSERT INTO category (id, parent_id, name, kind, hidden) VALUES (?, ?, ?, ?, 0)",
      params: [child, id, name, plan.found!.kind],
    });
    id = child;
  }
  if (stmts.length) await db.batch(stmts);
  const c = (await loadCategoryRows(db)).find((n) => n.id === id);
  if (!c || c.depth === 0) throw new Error("Kategorija ne postoji.");
  return { id, name: c.name, kind: c.kind, path: c.path, depth: c.depth };
}

export async function renameCategory(db: Db, id: string, name: string): Promise<void> {
  const node = await getNode(db, id);
  if (node.depth === 0) throw new Error("Glavne grupe (prihodi/rashodi) ne mogu se preimenovati.");
  const clean = await assertUniqueName(db, node.parentId!, name, id);
  await db.batch([{ sql: "UPDATE category SET name = ? WHERE id = ?", params: [clean, id] }]);
}

/**
 * Moves a category, with everything below it, under another parent, when it fits in the levels
 * there are. Moving to the other root changes income/expense for all of them.
 */
export async function moveCategory(db: Db, id: string, newParentId: string): Promise<void> {
  const tree = await listCategoryTree(db);
  const node = tree.find((n) => n.id === id);
  const parent = tree.find((n) => n.id === newParentId);
  if (!node || !parent) throw new Error("Kategorija ne postoji.");
  if (node.depth === 0) throw new Error("Glavne grupe se ne mogu premještati.");
  if (parent.id === id) throw new Error("Kategorija ne može biti sama sebi nadređena.");
  const below = categoriesBelow(tree, id);
  if (below.includes(newParentId)) throw new Error("Kategorija se ne može premjestiti u vlastitu potkategoriju.");
  if (parent.depth + categoryHeight(tree, id) > MAX_CATEGORY_DEPTH) throw new Error("Kategorije mogu imati najviše tri razine.");
  await assertUniqueName(db, newParentId, node.name, id);
  await db.batch([
    { sql: "UPDATE category SET parent_id = ?, kind = ? WHERE id = ?", params: [newParentId, parent.kind, id] },
    ...below.map((b) => ({ sql: "UPDATE category SET kind = ? WHERE id = ?", params: [parent.kind, b] })),
  ]);
}

export async function setCategoryHidden(db: Db, id: string, hidden: boolean): Promise<void> {
  const node = await getNode(db, id);
  if (node.depth === 0) throw new Error("Glavne grupe se ne mogu sakriti.");
  await db.batch([{ sql: "UPDATE category SET hidden = ? WHERE id = ?", params: [hidden ? 1 : 0, id] }]);
}

/**
 * Deletes a category. If anything uses it, `replacementId` is required and every transaction,
 * split line, recurring item and budget line is moved there first (all in one transaction).
 */
export async function deleteCategory(db: Db, id: string, replacementId: string | null): Promise<void> {
  const tree = await listCategoryTree(db);
  const node = tree.find((n) => n.id === id);
  if (!node) throw new Error("Kategorija ne postoji.");
  if (node.depth === 0) throw new Error("Glavne grupe se ne mogu obrisati.");
  if (tree.some((n) => n.parentId === id)) throw new Error("Najprije premjesti ili obriši potkategorije.");
  const used = node.usage + node.references > 0;
  if (used && !replacementId) throw new Error("Kategorija se koristi: odaberi kategoriju u koju se prebacuju transakcije.");
  const stmts: Statement[] = [];
  if (replacementId) {
    const repl = tree.find((n) => n.id === replacementId);
    if (!repl || repl.depth === 0 || repl.id === id) throw new Error("Neispravna zamjenska kategorija.");
    for (const table of ["txn", "txn_split", "recurring", "recurring_split"]) {
      stmts.push({ sql: `UPDATE ${table} SET category_id = ? WHERE category_id = ?`, params: [replacementId, id] });
    }
    // Budget: keep the replacement's own line if it has one in the same budget, else re-point this one.
    stmts.push({
      sql: `DELETE FROM budget_item WHERE category_id = ? AND budget_id IN
              (SELECT budget_id FROM budget_item WHERE category_id = ?)`,
      params: [id, replacementId],
    });
    stmts.push({ sql: "UPDATE budget_item SET category_id = ? WHERE category_id = ?", params: [replacementId, id] });
  }
  stmts.push(...(await replaceInRules(db, "category", id, replacementId)));
  stmts.push({ sql: "DELETE FROM category WHERE id = ?", params: [id] });
  await db.batch(stmts);
}
