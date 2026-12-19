import { existsSync, mkdtempSync, rmSync } from "node:fs";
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
});
