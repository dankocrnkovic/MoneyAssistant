import { beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@money/db";
import { NodeDb } from "../../../packages/db/src/node.ts";

const files = new Set<string>();
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (cmd: string, args: { path?: string }) =>
    cmd === "backup_exists" ? files.has(args.path!) : cmd === "prune_backups" ? 0 : null,
}));
const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
});
const { backupIfChanged } = await import("../src/settings.ts");

let db: NodeDb;
/** Closing the app: the copy is only noted in `files`, not written. */
const close = async (dir = "/backup") => {
  const execute = db.execute.bind(db);
  db.execute = async (sql, params) => {
    const target = /^VACUUM INTO '(.+)'$/.exec(sql)?.[1];
    if (target) files.add(target);
    else await execute(sql, params);
  };
  try {
    return await backupIfChanged(db, "/data/money.db", dir, 10);
  } finally {
    db.execute = execute;
  }
};

beforeEach(async () => {
  files.clear();
  store.clear();
  db = new NodeDb(":memory:");
  await migrate(db);
});

describe("backupIfChanged", () => {
  it("makes no second copy of the same content, and one again after a change", async () => {
    expect((await close())?.error).toBeNull();
    expect(await close()).toBeNull();
    await db.execute("INSERT INTO account (id, name, type, currency) VALUES ('A','Tekući','bank','EUR')");
    expect((await close())?.path).toMatch(/^\/backup\/money-\d{8}-\d{6}\.db$/);
    expect(await close()).toBeNull();
  });

  it("makes a copy when the last one is gone or was made in another folder", async () => {
    await close();
    files.clear();
    expect(await close()).not.toBeNull();
    expect(await close("/other")).not.toBeNull();
  });
});
