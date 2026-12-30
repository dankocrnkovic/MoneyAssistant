import { merchantKey, type Cents } from "@money/core";
import type { Db, Statement } from "./driver.ts";
import type { SplitInput } from "./write.ts";

/**
 * What a choice made for a payment is remembered as: a setting per payment description (cleaned,
 * see merchantKey) and direction. Settings and not a table of their own: a new schema version
 * would stop the sync to devices that still run an older app.
 */
export const RULE_PREFIX = "statementRule:";
/** A statement that was imported: what each of its rows became (see statements.ts). */
export const IMPORT_PREFIX = "statementImport:";

export interface StatementRule {
  payeeId: string | null;
  categoryId: string | null;
  transferAccountId: string | null;
  /** Lines of a split; the largest one takes the difference to another amount. */
  splits: SplitInput[];
  /** A description it was made from. */
  example: string;
}

interface StoredRule {
  v: 1;
  payeeId: string | null;
  categoryId: string | null;
  transferAccountId: string | null;
  split: { mode: string; lines: SplitInput[] } | null;
  example: string;
}

/** The settings key for a payment; a refund ("+") does not take the rule of a purchase ("-"). */
export const ruleKey = (amount: Cents, description: string): string =>
  `${RULE_PREFIX}${amount < 0 ? "-" : "+"}:${merchantKey(description)}`;

/** The key of the same party in the other direction. */
export const oppositeKey = (key: string): string =>
  key.startsWith(`${RULE_PREFIX}-`) ? key.replace(`${RULE_PREFIX}-`, `${RULE_PREFIX}+`) : key.replace(`${RULE_PREFIX}+`, `${RULE_PREFIX}-`);

export function parseRule(value: string | null): StatementRule | null {
  try {
    const r = JSON.parse(value ?? "") as Partial<StoredRule>;
    return {
      payeeId: r.payeeId ?? null, categoryId: r.categoryId ?? null, transferAccountId: r.transferAccountId ?? null,
      // A way of splitting that a newer version added is left to the user.
      splits: r.split?.mode === "rest" ? r.split.lines : [],
      example: r.example ?? "",
    };
  } catch {
    return null;
  }
}

export const ruleValue = (r: StatementRule): string => JSON.stringify({
  v: 1, payeeId: r.payeeId, categoryId: r.categoryId, transferAccountId: r.transferAccountId,
  split: r.splits.length ? { mode: "rest", lines: r.splits } : null, example: r.example,
} satisfies StoredRule);

/** Values of all settings whose key starts with `prefix`. */
export async function loadSettings(db: Db, prefix: string): Promise<Map<string, string>> {
  const rows = await db.select<{ key: string; value: string | null }>(
    "SELECT key, value FROM setting WHERE substr(key, 1, ?) = ?", [prefix.length, prefix]);
  return new Map(rows.map((r) => [r.key, r.value ?? ""]));
}

export const putSetting = (key: string, value: string): Statement => ({
  sql: "INSERT INTO setting (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  params: [key, value],
});

export const dropSetting = (key: string): Statement => ({ sql: "DELETE FROM setting WHERE key = ?", params: [key] });

/** Forgets what is remembered for a payment. */
export async function forgetStatementRule(db: Db, key: string): Promise<void> {
  if (key.startsWith(RULE_PREFIX)) await db.batch([dropSetting(key)]);
}

/**
 * Statements that take a payee, a category or an account that is being deleted out of the rules,
 * or put its replacement there. A rule that then says nothing is deleted.
 */
export async function replaceInRules(
  db: Db, what: "payee" | "category" | "account", id: string, replacementId: string | null,
): Promise<Statement[]> {
  const out: Statement[] = [];
  const swap = (x: string | null) => (x === id ? replacementId : x);
  for (const [key, value] of await loadSettings(db, RULE_PREFIX)) {
    if (!value.includes(id)) continue;
    const r = parseRule(value);
    if (!r) continue;
    const next: StatementRule = { ...r };
    if (what === "account") next.transferAccountId = swap(r.transferAccountId);
    else if (what === "payee") {
      next.payeeId = swap(r.payeeId);
      next.splits = r.splits.map(({ payeeId, ...l }) => {
        const own = swap(payeeId ?? null);
        return own ? { ...l, payeeId: own } : l;
      });
    } else {
      next.categoryId = swap(r.categoryId);
      next.splits = r.splits.map((l) => ({ ...l, categoryId: swap(l.categoryId) }));
      // Lines without a category are no split any more.
      if (next.splits.some((l) => !l.categoryId)) next.splits = [];
    }
    const empty = !next.payeeId && !next.categoryId && !next.transferAccountId && !next.splits.length;
    out.push(empty ? dropSetting(key) : putSetting(key, ruleValue(next)));
  }
  return out;
}
