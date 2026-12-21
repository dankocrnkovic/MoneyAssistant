import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { NodeDb } from "@money/db/node";
import { importMoney } from "../src/import.ts";
import { verifyImport } from "../src/verify.ts";

// Uses the user's private Money dump; skipped when it is not present (e.g. on another machine).
const rawPath = resolve(import.meta.dirname, "../../../data/money_raw.sqlite");

describe.skipIf(!existsSync(rawPath))("import from Microsoft Money", () => {
  it("matches Money balances, recurring due dates and budget actuals", async () => {
    const dir = mkdtempSync(join(tmpdir(), "money-import-"));
    const raw = new NodeDb(rawPath, { readOnly: true });
    const app = new NodeDb(join(dir, "money.db"));
    try {
      const stats = await importMoney(raw, app);
      expect(stats.transactions).toBeGreaterThan(0);
      const result = await verifyImport(raw, app);
      expect(result.errors).toEqual([]);
      expect(result.checks).toBeGreaterThan(100);
    } finally {
      raw.close();
      app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("imports a recurring item with an unknown schedule as finished and reports it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "money-import-"));
    copyFileSync(rawPath, join(dir, "raw.sqlite"));
    const raw = new NodeDb(join(dir, "raw.sqlite"));
    const app = new NodeDb(join(dir, "money.db"));
    try {
      const [series] = await raw.select<{ series: number }>("SELECT series FROM v_bill_series WHERE active = 1 LIMIT 1");
      await raw.execute("UPDATE BILL SET frq = 4 WHERE hbillHead = ?", [series.series]);
      const stats = await importMoney(raw, app);
      expect(stats.unknownSchedules).toHaveLength(1);
      expect(stats.unknownSchedules[0].code).toBe(4);
      const [rec] = await app.select<{ finished: number }>("SELECT finished FROM recurring WHERE legacy_id = ?", [series.series]);
      expect(rec.finished).toBe(1);
      expect((await verifyImport(raw, app)).errors).toEqual([]);
    } finally {
      raw.close();
      app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
