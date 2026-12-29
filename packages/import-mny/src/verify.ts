/**
 * Cross-checks the imported app database against the SQL views over the raw Money dump
 * (tools/mny-export/views.sql). The views and the app code are independent implementations,
 * and the view results were confirmed by hand against Microsoft Money.
 */
import { toCents } from "@money/core";
import { getBudgetMonth, listAccounts, listUpcoming } from "@money/db";
import type { Db } from "@money/db";

export interface VerifyResult {
  checks: number;
  errors: string[];
}

export async function verifyImport(raw: Db, app: Db): Promise<VerifyResult> {
  const errors: string[] = [];
  let checks = 0;
  const legacy = async (table: string) =>
    new Map((await app.select<{ id: string; legacy_id: number }>(`SELECT id, legacy_id FROM ${table}`))
      .map((r) => [r.id, r.legacy_id]));

  // Balances
  const accLegacy = await legacy("account");
  const expectedBal = new Map((await raw.select<{ hacct: number; balance: number }>("SELECT hacct, balance FROM v_balance"))
    .map((r) => [r.hacct, toCents(r.balance)]));
  for (const a of await listAccounts(app)) {
    checks++;
    const exp = expectedBal.get(accLegacy.get(a.id)!);
    if (exp !== a.balanceWithFuture) errors.push(`Saldo ${a.name}: očekivano ${exp}, dobiveno ${a.balanceWithFuture}`);
  }

  // Investment accounts became a portfolio: what went in minus what came out must equal
  // the investment accounts' balance in Money.
  const invest = await raw.select<{ hacct: number }>("SELECT hacct FROM ACCT WHERE at = 5");
  if (invest.length) {
    checks++;
    const exp = invest.reduce((s, a) => s + (expectedBal.get(a.hacct) ?? 0), 0);
    const [{ net }] = await app.select<{ net: number }>(
      `SELECT coalesce(sum(CASE WHEN action IN ('buy','deposit') THEN amount WHEN action IN ('sell','withdraw') THEN -amount
                                WHEN action = 'interest' THEN amount ELSE 0 END), 0) AS net FROM holding_txn`);
    if (net !== exp) errors.push(`Portfelj: očekivano neto uloženo ${exp}, dobiveno ${net}`);
  }

  // Upcoming recurring items
  const recLegacy = await legacy("recurring");
  const expectedDue = new Map((await raw.select<{ series: number; next_due: string }>(
    // Items with a schedule the importer does not know come in as finished (see ImportStats.unknownSchedules).
    `SELECT series, next_due FROM v_bill_series
     WHERE active = 1 AND frequency IN ('once', 'daily', 'weekly', 'monthly', 'yearly')`)).map((r) => [r.series, r.next_due]));
  const upcoming = await listUpcoming(app);
  checks++;
  if (upcoming.length !== expectedDue.size) errors.push(`Aktivnih ponavljajućih: očekivano ${expectedDue.size}, dobiveno ${upcoming.length}`);
  for (const u of upcoming) {
    checks++;
    const exp = expectedDue.get(recLegacy.get(u.id)!);
    if (exp !== u.dueDate) errors.push(`Rok ${u.payee}: očekivano ${exp}, dobiveno ${u.dueDate}`);
  }

  // Budget actuals for every month with data in the active (Essential) budget
  const [{ hbgt }] = await raw.select<{ hbgt: number }>("SELECT hbgt FROM BGT WHERE bm = 1");
  const months = await raw.select<{ month: string }>(
    "SELECT DISTINCT month FROM v_budget_actual WHERE hbgt = ? ORDER BY month", [hbgt]);
  const itemNames = new Map((await raw.select<{ hbgtitm: number; sguid: string }>("SELECT hbgtitm, sguid FROM BGT_ITM"))
    .map((r) => [r.sguid.replace(/[{}]/g, "").toLowerCase(), r.hbgtitm]));
  for (const { month } of months) {
    const exp = new Map((await raw.select<{ hbgtitm: number; actual: number }>(
      "SELECT hbgtitm, actual FROM v_budget_actual WHERE hbgt = ? AND month = ?", [hbgt, month]))
      .map((r) => [r.hbgtitm, toCents(r.actual)]));
    for (const line of (await getBudgetMonth(app, month)).lines) {
      if (line.actual === null) continue;
      checks++;
      const e = exp.get(itemNames.get(line.itemId)!) ?? 0;
      if (e !== line.actual) errors.push(`Budžet ${month} ${line.name}: očekivano ${e}, dobiveno ${line.actual}`);
    }
  }
  return { checks, errors };
}
