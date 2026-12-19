import type { Cents } from "./money.ts";
import type { IsoDate } from "./dates.ts";

export type AccountType = "bank" | "cash" | "credit" | "investment" | "loan" | "asset" | "other";

export interface Account {
  id: string;
  name: string;
  type: AccountType;
  currency: string;
  openingBalance: Cents;
  closed: boolean;
  favorite: boolean;
  sortOrder: number;
  notes: string | null;
}

export type CategoryKind = "income" | "expense";

export interface Category {
  id: string;
  parentId: string | null;
  name: string;
  kind: CategoryKind;
  hidden: boolean;
}

export interface Payee {
  id: string;
  name: string;
  hidden: boolean;
}

export interface SplitLine {
  id: string;
  transactionId: string;
  lineNo: number;
  amount: Cents;
  categoryId: string | null;
  payeeId: string | null;
  memo: string | null;
}

/**
 * One register line. A split transaction has categoryId = null and lines in `splits`.
 * A transfer has categoryId = null, transferAccountId set and transferPeerId pointing
 * at the matching transaction in the other account.
 */
export interface Transaction {
  id: string;
  accountId: string;
  date: IsoDate;
  amount: Cents;
  payeeId: string | null;
  categoryId: string | null;
  memo: string | null;
  number: string | null;
  clearedState: 0 | 1 | 2;
  transferAccountId: string | null;
  transferPeerId: string | null;
  recurringId: string | null;
  recurringInstance: number | null;
  /** Stable tiebreaker for ordering transactions on the same date (entry order). */
  seq: number;
}
