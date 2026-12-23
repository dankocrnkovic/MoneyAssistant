import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@money/db";

const NO_KEY = "Ključ ove datoteke još nije stigao s drugog uređaja.";
/** One bill; what the Rust side says about it on this device, and whether it can read the cloud's copy. */
const rust = vi.hoisted(() => ({ local: false, foreign: false, readable: true, calls: [] as string[] }));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (command: string) => {
    rust.calls.push(command);
    if (command === "files_state") {
      return [{ path: "bills/2026/a.jpg", local: rust.local, foreign: rust.foreign, full: "C:/bills/2026/a.jpg", names: ["n1"], old: [] }];
    }
    if (command === "file_accept" && !rust.readable) throw NO_KEY;
    return null;
  },
}));
vi.mock("@money/db", async (original) => ({
  ...(await original<object>()),
  listFileRefs: async () => [{ path: "bills/2026/a.jpg", sha256: "s" }],
  expiredOrphans: async () => [],
}));
const { ensureFile, syncFiles } = await import("../src/files.ts");

const cloud = new Set<string>();
const store = {
  list: async () => [...cloud], readText: async () => null, writeText: async () => {}, putFile: async () => {}, getFile: async () => {},
  remove: async (p: string) => void cloud.delete(p.replace("files/", "")),
  sendFile: async (p: string) => void cloud.add(p.replace("files/", "")),
};
const db = {} as Db;
const run = (complete = true) => syncFiles(db, "C:/t.db", store, complete, () => false, true);

beforeEach(() => {
  cloud.clear();
  Object.assign(rust, { local: false, foreign: false, readable: true, calls: [] });
});

describe("bill files between devices", () => {
  it("does not send or replace a file of another database in the folder", async () => {
    rust.foreign = true;
    expect(await run()).toMatchObject({ sent: 0, received: 0, failed: 1 });
    expect(cloud.size).toBe(0);
    cloud.add("n1");
    await run();
    expect(rust.calls).not.toContain("file_accept");
    await expect(ensureFile(db, "C:/t.db", "bills/2026/a.jpg", store)).rejects.toThrow("druge baze");
  });

  it("removes a copy nobody can read, and the device that has the file sends it again", async () => {
    cloud.add("n1");
    rust.readable = false;
    // The key may still be on its way, so the copy stays for now.
    expect(await run(false)).toMatchObject({ received: 0, failed: 1 });
    await expect(ensureFile(db, "C:/t.db", "bills/2026/a.jpg", store)).rejects.toBe(NO_KEY);
    expect([...cloud]).toEqual(["n1"]);
    expect(await run()).toMatchObject({ received: 0, failed: 1 });
    expect(cloud.size).toBe(0);
    rust.local = true;
    expect(await run()).toMatchObject({ sent: 1, failed: 0 });
    expect([...cloud]).toEqual(["n1"]);
  });
});
