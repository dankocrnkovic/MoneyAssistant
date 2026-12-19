/**
 * Usage: pnpm run import-mny [raw.sqlite] [out.db]
 * Defaults: data/money_raw.sqlite -> data/money.db (the output file is replaced).
 */
import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { NodeDb } from "@money/db/node";
import { importMoney } from "./import.ts";
import { verifyImport } from "./verify.ts";

const root = resolve(import.meta.dirname, "../../..");
const rawPath = resolve(process.argv[2] ?? `${root}/data/money_raw.sqlite`);
const outPath = resolve(process.argv[3] ?? `${root}/data/money.db`);

if (!existsSync(rawPath)) {
  console.error(`Nema ${rawPath}. Prvo pokreni tools/mny-export/export.ps1.`);
  process.exit(1);
}
try {
  for (const f of [outPath, `${outPath}-wal`, `${outPath}-shm`]) rmSync(f, { force: true });
} catch (e) {
  const code = (e as NodeJS.ErrnoException).code;
  if (code === "EPERM" || code === "EBUSY") {
    console.error(`${outPath} je zaključan. Zatvori aplikaciju Money pa pokušaj ponovno.`);
    process.exit(1);
  }
  throw e;
}

const raw = new NodeDb(rawPath, { readOnly: true });
const app = new NodeDb(outPath);
const stats = await importMoney(raw, app);
console.log(`Uvezeno u ${outPath}:`);
console.table(stats);

const result = await verifyImport(raw, app);
raw.close();
app.close();
if (result.errors.length) {
  console.error(`Provjera NIJE prošla (${result.errors.length} od ${result.checks}):`);
  for (const e of result.errors) console.error("  " + e);
  process.exit(1);
}
console.log(`Provjera prošla: ${result.checks} usporedbi s Money podacima.`);
