import type { Db, Statement } from "./driver.ts";

export interface CategoryNode {
  id: string;
  parentId: string | null;
  name: string;
  kind: "income" | "expense";
  hidden: boolean;
  /** 0 = INCOME/EXPENSE root, 1 = category, 2 = subcategory. */
  depth: 0 | 1 | 2;
  /** Transactions and split lines that use this category directly. */
  usage: number;
  /** Recurring items and budget lines that use this category. */
  references: number;
}

/** Whole category tree (roots, categories, subcategories, hidden included) in display order. */
export async function listCategoryTree(db: Db): Promise<CategoryNode[]> {
  const rows = await db.select<{
    id: string; parent_id: string | null; name: string; kind: "income" | "expense"; hidden: number;
    depth: number; usage: number; refs: number;
  }>(
    `WITH used AS (
        SELECT category_id AS id, count(*) AS n FROM txn WHERE category_id IS NOT NULL GROUP BY category_id
        UNION ALL
        SELECT category_id, count(*) FROM txn_split WHERE category_id IS NOT NULL GROUP BY category_id
     ), refs AS (
        SELECT category_id AS id, count(*) AS n FROM recurring WHERE category_id IS NOT NULL GROUP BY category_id
        UNION ALL
        SELECT category_id, count(*) FROM recurring_split WHERE category_id IS NOT NULL GROUP BY category_id
        UNION ALL
        SELECT category_id, count(*) FROM budget_item WHERE category_id IS NOT NULL GROUP BY category_id
     )
     SELECT c.id, c.parent_id, c.name, c.kind, c.hidden,
            CASE WHEN c.parent_id IS NULL THEN 0 WHEN p.parent_id IS NULL THEN 1 ELSE 2 END AS depth,
            coalesce((SELECT sum(n) FROM used WHERE used.id = c.id), 0) AS usage,
            coalesce((SELECT sum(n) FROM refs WHERE refs.id = c.id), 0) AS refs,
            CASE WHEN c.parent_id IS NULL THEN c.name WHEN p.parent_id IS NULL THEN c.name ELSE p.name END AS top
       FROM category c LEFT JOIN category p ON p.id = c.parent_id
      ORDER BY c.kind = 'income', top COLLATE NOCASE, depth, c.name COLLATE NOCASE`,
  );
  // Roots first within their kind, so the list reads ROOT, categories, subcategories. By kind, not
  // by root: every category is listed once even if a kind has two roots (repairCategoryRoots).
  const nodes = rows.map((r) => ({
    id: r.id, parentId: r.parent_id, name: r.name, kind: r.kind, hidden: !!r.hidden,
    depth: r.depth as 0 | 1 | 2, usage: r.usage, references: r.refs,
  }));
  return (["expense", "income"] as const).flatMap((kind) => {
    const ofKind = nodes.filter((n) => n.kind === kind);
    return [...ofKind.filter((n) => n.depth === 0), ...ofKind.filter((n) => n.depth > 0)];
  });
}

/** Names of the main groups in Money files and in new databases (they cannot be renamed). */
const ROOT_NAMES = ["INCOME", "EXPENSE", "PRIHODI", "RASHODI"];

/**
 * Income and expense have one main group each. A category that lost its parent (deleted on one
 * device while another added a subcategory to it) would count as one more: it goes below the
 * main group of its kind. Every device picks the same group. Returns how many were moved.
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
      // A whole second tree: its categories move up one level, so there are never three.
      if (r.grandchildren) stmts.push({ sql: "UPDATE category SET parent_id = ? WHERE parent_id = ?", params: [main.id, r.id] });
      stmts.push({ sql: "UPDATE category SET parent_id = ? WHERE id = ?", params: [main.id, r.id] });
      moved++;
    }
  }
  if (stmts.length) await db.batch(stmts);
  return moved;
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

/** Adds a category under a root (→ category) or under a category (→ subcategory). Returns its id. */
export async function createCategory(db: Db, parentId: string, name: string): Promise<string> {
  const parent = await getNode(db, parentId);
  if (parent.depth > 1) throw new Error("Potkategorija ne može imati svoje potkategorije.");
  const clean = await assertUniqueName(db, parentId, name, null);
  const id = globalThis.crypto.randomUUID();
  await db.batch([{
    sql: "INSERT INTO category (id, parent_id, name, kind, hidden) VALUES (?, ?, ?, ?, 0)",
    params: [id, parentId, clean, parent.kind],
  }]);
  return id;
}

export async function renameCategory(db: Db, id: string, name: string): Promise<void> {
  const node = await getNode(db, id);
  if (node.depth === 0) throw new Error("Glavne grupe (prihodi/rashodi) ne mogu se preimenovati.");
  const clean = await assertUniqueName(db, node.parentId!, name, id);
  await db.batch([{ sql: "UPDATE category SET name = ? WHERE id = ?", params: [clean, id] }]);
}

/**
 * Moves a category under another parent. A category with subcategories can only move between
 * roots (it stays top-level). Moving to the other root changes income/expense for it and its children.
 */
export async function moveCategory(db: Db, id: string, newParentId: string): Promise<void> {
  const tree = await listCategoryTree(db);
  const node = tree.find((n) => n.id === id);
  const parent = tree.find((n) => n.id === newParentId);
  if (!node || !parent) throw new Error("Kategorija ne postoji.");
  if (node.depth === 0) throw new Error("Glavne grupe se ne mogu premještati.");
  if (parent.id === id) throw new Error("Kategorija ne može biti sama sebi nadređena.");
  if (parent.depth > 1) throw new Error("Odredište mora biti glavna grupa ili kategorija.");
  const hasChildren = tree.some((n) => n.parentId === id);
  if (hasChildren && parent.depth !== 0) throw new Error("Kategorija s potkategorijama mora ostati na prvoj razini.");
  await assertUniqueName(db, newParentId, node.name, id);
  await db.batch([
    { sql: "UPDATE category SET parent_id = ?, kind = ? WHERE id = ?", params: [newParentId, parent.kind, id] },
    { sql: "UPDATE category SET kind = ? WHERE parent_id = ?", params: [parent.kind, id] },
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
  stmts.push({ sql: "DELETE FROM category WHERE id = ?", params: [id] });
  await db.batch(stmts);
}
