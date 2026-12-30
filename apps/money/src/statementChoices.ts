import { adjustSplits } from "@money/core";
import { defaultChoice, newChoice, type ReviewRow, type StatementChoice, type StatementReview } from "@money/db";

/** What the user has chosen so far for the rows of a statement (StatementImport.tsx). */
export interface Chosen {
  choices: ReadonlyMap<number, StatementChoice>;
  /** Rows the user decided or changed: what is chosen for another row does not change them. */
  touched: ReadonlySet<number>;
}

export type NewChoice = StatementChoice & { kind: "new" };

/** "check": the user has to say what it is. */
export type StatementTab = "check" | "new" | "entered" | "roundUp" | "skipped";

/** Where a row is listed. It stays there when it is decided, so nothing moves under the user's hand. */
export function tabOf(r: ReviewRow): StatementTab {
  switch (r.state) {
    case "roundUp": case "skipped": return r.state;
    case "imported": case "entered": return "entered";
    default: return defaultChoice(r) ? "new" : "check";
  }
}

export function startChoices(review: StatementReview): Chosen {
  const choices = new Map<number, StatementChoice>();
  for (const r of review.rows) {
    const c = r.state === "roundUp" ? null : defaultChoice(r);
    if (c) choices.set(r.row.index, c);
  }
  return { choices, touched: new Set() };
}

/** Sets or clears (null) the choice of one row. */
export function choose(chosen: Chosen, r: ReviewRow, choice: StatementChoice | null): Chosen {
  const choices = new Map(chosen.choices);
  if (choice) choices.set(r.row.index, choice); else choices.delete(r.row.index);
  return { choices, touched: new Set([...chosen.touched, r.row.index]) };
}

/** New rows with the same description that the user has not decided yet: a remembered choice is theirs too. */
export function sameRows(review: StatementReview, chosen: Chosen, r: ReviewRow): ReviewRow[] {
  return review.rows.filter((o) => o !== r && r.ruleKey !== null && o.ruleKey === r.ruleKey && o.state === "new" && !chosen.touched.has(o.row.index));
}

/**
 * Changes what a new row will be. Another payee or category than the remembered one is an
 * exception, until the user says that it is to be remembered; what is to be remembered is taken
 * by the other rows with the same description too.
 */
export function change(review: StatementReview, chosen: Chosen, r: ReviewRow, patch: Partial<NewChoice>): Chosen {
  const now = chosen.choices.get(r.row.index);
  const from = now?.kind === "new" ? now : newChoice(r);
  const exception = r.suggestion.from === "rule" && !chosen.touched.has(r.row.index);
  const next: NewChoice = { ...from, ...patch, remember: patch.remember ?? (from.remember && !exception) };
  const others = next.remember ? sameRows(review, chosen, r) : [];
  const out = choose(chosen, r, next);
  const choices = new Map(out.choices);
  for (const o of others) {
    const splits = adjustSplits(next.splits, o.row.amount);
    // Its amount does not fit the split: that one is left to the user.
    if (splits) choices.set(o.row.index, { ...next, splits });
  }
  return { ...out, choices };
}

/** The choices after the account was read again: those the user made stay where they still fit. */
export function carryOver(chosen: Chosen, review: StatementReview): Chosen {
  const start = startChoices(review);
  const choices = new Map(start.choices);
  const touched = new Set<number>();
  for (const r of review.rows) {
    const i = r.row.index;
    if (!chosen.touched.has(i) || r.state === "imported" || r.state === "roundUp") continue;
    const c = chosen.choices.get(i);
    if (c?.kind === "match" && c.txnId !== r.txn?.id) continue;
    if (c?.kind === "due" && c.recurringId !== r.due?.recurringId) continue;
    if (c) choices.set(i, c); else choices.delete(i);
    touched.add(i);
  }
  return { choices, touched };
}

/** Rows still waiting for the user (the rounding up is decided as a whole, elsewhere). */
export const undecided = (review: StatementReview, chosen: Chosen): ReviewRow[] =>
  review.rows.filter((r) => (tabOf(r) === "check" || tabOf(r) === "new") && !chosen.choices.has(r.row.index));
