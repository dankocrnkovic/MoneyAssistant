import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@money/db";

const fake = vi.hoisted(() => ({
  folder: null as string | null, settings: { backupOnClose: false, backupDir: null as string | null, backupKeep: 10 },
  unsent: true, changed: true,
  send: async (): Promise<boolean> => true,
  backup: async (): Promise<{ error: string | null } | null> => null,
  calls: [] as string[],
}));
vi.mock("../src/sync.ts", () => ({
  syncFolder: () => fake.folder, hasUnsent: async () => fake.unsent, sendUnsent: () => (fake.calls.push("sync"), fake.send()),
}));
vi.mock("../src/settings.ts", () => ({
  loadSettings: () => fake.settings, backupNeeded: async () => fake.changed, backupIfChanged: () => (fake.calls.push("backup"), fake.backup()),
}));
const { finishBeforeClose } = await import("../src/closing.ts");

/** The steps after each change, like "sync:running backup:waiting". */
async function close(): Promise<string[]> {
  const seen: string[] = [];
  const done = finishBeforeClose({} as Db, "/data/money.db", (steps) => seen.push(steps.map((s) => `${s.step}:${s.state}`).join(" ")));
  await vi.runAllTimersAsync();
  await done;
  return seen;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  fake.folder = "onedrive:Apps/Money Assistant";
  fake.settings = { backupOnClose: true, backupDir: "/backup", backupKeep: 10 };
  fake.unsent = fake.changed = true;
  fake.send = async () => true;
  fake.backup = async () => null;
  fake.calls = [];
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("finishBeforeClose", () => {
  it("sends the changes, then makes the backup", async () => {
    expect(await close()).toEqual([
      "sync:running backup:waiting", "sync:done backup:waiting", "sync:done backup:running", "sync:done backup:done",
    ]);
    expect(fake.calls).toEqual(["sync", "backup"]);
  });

  it("has nothing to show without sync and backups", async () => {
    fake.folder = null;
    fake.settings.backupOnClose = false;
    expect(await close()).toEqual([]);
    expect(fake.calls).toEqual([]);
  });

  it("skips what has no changes: with none at all, the window closes at once", async () => {
    fake.unsent = false;
    expect(await close()).toEqual(["backup:running", "backup:done"]);
    fake.changed = false;
    fake.calls = [];
    expect(await close()).toEqual([]);
    expect(fake.calls).toEqual([]);
  });

  it("does not wait long for the cloud, and still makes the backup", async () => {
    fake.send = () => new Promise(() => {});
    expect((await close()).at(-1)).toBe("sync:later backup:done");
    fake.send = async () => false;
    expect((await close()).at(-1)).toBe("sync:later backup:done");
  });

  it("says when the backup failed, and lets the window close", async () => {
    fake.backup = async () => ({ error: "disk full" });
    expect((await close()).at(-1)).toBe("sync:done backup:failed");
    fake.backup = async () => { throw new Error("broken"); };
    expect((await close()).at(-1)).toBe("sync:done backup:failed");
  });
});
