import type { Db } from "@money/db";
import { backupIfChanged, backupNeeded, loadSettings } from "./settings.ts";
import { hasUnsent, sendUnsent, syncFolder } from "./sync.ts";

/**
 * What the app finishes before its window goes away: changes go to the sync folder, then a backup
 * is made (Settings). Without changes there is nothing to do and the window closes at once.
 * The steps are shown while they run (ClosingDialog.tsx).
 */
export type ClosingStep = "sync" | "backup";
/** "later": not finished now, the next start continues it. */
export type StepState = "waiting" | "running" | "done" | "later" | "failed";
export type ClosingSteps = { step: ClosingStep; state: StepState }[];

/** Closing does not wait for a slow or missing connection longer than this. */
const SYNC_WAIT_MS = 5000;
/** A failed backup stays on the screen this long before the window closes. */
const READ_MS = 3000;

/** Runs the steps this database needs and reports each change; with none, reports nothing. Never throws. */
export async function finishBeforeClose(db: Db, dbPath: string, report: (steps: ClosingSteps) => void): Promise<void> {
  const { backupOnClose, backupDir, backupKeep } = loadSettings();
  const work: { step: ClosingStep; run: () => Promise<StepState> }[] = [];
  // When it is not known whether there are changes, there may be some.
  const sending = !!syncFolder(dbPath) && await hasUnsent(db).catch(() => true);
  if (sending) {
    work.push({
      step: "sync",
      run: async () => {
        const wait = new Promise<false>((r) => setTimeout(() => r(false), SYNC_WAIT_MS));
        return await Promise.race([sendUnsent(db, dbPath), wait]) ? "done" : "later";
      },
    });
  }
  // Sync may also bring changes of other devices, so after it the backup decides for itself.
  if (backupOnClose && backupDir && (sending || await backupNeeded(db, dbPath, backupDir).catch(() => true))) {
    work.push({
      step: "backup",
      run: async () => ((await backupIfChanged(db, dbPath, backupDir, backupKeep))?.error ? "failed" : "done"),
    });
  }
  let steps: ClosingSteps = work.map(({ step }) => ({ step, state: "waiting" }));
  const set = (at: number, state: StepState) => {
    steps = steps.map((s, i) => (i === at ? { ...s, state } : s));
    report(steps);
  };
  for (const [i, { step, run }] of work.entries()) {
    set(i, "running");
    // An error must not keep the window open.
    const state = await run().catch((e): StepState => {
      console.warn(`Closing: ${step} failed`, e);
      return step === "sync" ? "later" : "failed";
    });
    set(i, state);
    if (state === "failed") await new Promise((r) => setTimeout(r, READ_MS));
  }
}
