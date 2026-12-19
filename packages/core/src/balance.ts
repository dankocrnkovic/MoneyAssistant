import type { Cents } from "./money.ts";
import type { IsoDate } from "./dates.ts";

export interface Dated {
  date: IsoDate;
  amount: Cents;
  seq: number;
}

/** Register order: by date, then by entry sequence. */
export function compareRegister(a: Dated, b: Dated): number {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : a.seq - b.seq;
}

/** Balance after all transactions up to and including `asOf` (all when omitted). */
export function balance(opening: Cents, txns: readonly Dated[], asOf?: IsoDate): Cents {
  let sum = opening;
  for (const t of txns) if (asOf === undefined || t.date <= asOf) sum += t.amount;
  return sum;
}

/** Returns the transactions in register order with the running balance after each line. */
export function withRunningBalance<T extends Dated>(
  opening: Cents,
  txns: readonly T[],
): Array<T & { runningBalance: Cents }> {
  let sum = opening;
  return [...txns].sort(compareRegister).map((t) => {
    sum += t.amount;
    return { ...t, runningBalance: sum };
  });
}
