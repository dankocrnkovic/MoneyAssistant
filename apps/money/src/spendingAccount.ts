import type { AccountSummary } from "@money/db";

/** Account types an everyday transaction is paid from (as in @money/db receipts.ts). */
const SPENDING_TYPES = ["bank", "cash", "credit", "other"];

/** The account a new transaction starts with: `preferredId` when it is open, the default one, else a favorite. "" without any. */
export function spendingAccountId(accounts: readonly AccountSummary[], preferredId?: string): string {
  const open = accounts.filter((a) => !a.closed);
  return (open.find((a) => a.id === preferredId) ?? open.find((a) => a.isDefault)
    ?? open.find((a) => a.favorite && SPENDING_TYPES.includes(a.type)) ?? open.find((a) => SPENDING_TYPES.includes(a.type)) ?? open[0])?.id ?? "";
}
