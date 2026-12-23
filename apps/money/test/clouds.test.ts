import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate } from "@money/db";
import { NodeDb } from "../../../packages/db/src/node.ts";

/** The Rust side: a folder on disk, a OneDrive for each account and one Google Drive, as maps from path to content. */
const fake = vi.hoisted(() => {
  const storage = new Map<string, string>();
  Object.assign(globalThis, {
    isTauri: true,
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    },
  });
  return { disk: new Map<string, string>(), drive: new Map<string, string>(), driveError: "", driveBuiltIn: true, clouds: new Map<string, Map<string, string>>(), account: null as string | null, next: "", picked: 0, snapshot: "" };
});

vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.0.0" }));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (command: string, a: Record<string, string> = {}) => {
    switch (command) {
      case "sync_device_name": return "Test";
      case "sync_temp_path": return fake.snapshot;
      case "gdrive_available": return fake.driveBuiltIn;
      case "onedrive_account": return fake.account;
      case "onedrive_sign_in": return (fake.account = fake.next);
      case "onedrive_sign_out": return void (fake.account = null);
    }
    const [, where, what] = /^(sync|onedrive|gdrive)_(list|read_text|write_text|remove|put_file)$/.exec(command) ?? [];
    if (!where) return null;
    if (where === "onedrive" && !fake.account) throw "Nisi prijavljen u OneDrive.";
    if (where === "gdrive" && fake.driveError) throw fake.driveError;
    const files = where === "sync" ? fake.disk : where === "gdrive" ? fake.drive : fake.clouds.get(fake.account!) ?? new Map<string, string>();
    switch (what) {
      case "list": return [...new Set([...files.keys()].filter((k) => k.startsWith(`${a.rel}/`)).map((k) => k.slice(a.rel.length + 1).split("/")[0]))];
      case "read_text": return files.get(a.rel) ?? null;
      case "write_text": return void files.set(a.rel, a.text);
      case "remove": return void files.delete(a.rel);
      default: return void files.set(a.rel, "file");
    }
  },
}));

const { availableClouds, cloudFolderState, cloudOf, CLOUDS, connectOneDriveDirectly, databaseFromCloud, hasUnsent, needsSignIn, sendUnsent, setSyncFolder, syncFolder, syncNow } = await import("../src/sync.ts");

const root = mkdtempSync(join(tmpdir(), "money-onedrive-"));
const opened: NodeDb[] = [];
afterAll(() => {
  for (const db of opened) db.close();
  rmSync(root, { recursive: true, force: true });
});

const DIR = "C:\\Users\\Ana\\OneDrive\\Apps\\Money Assistant";
let path = "";
let db: NodeDb;
beforeEach(async () => {
  fake.disk.clear();
  fake.drive.clear();
  fake.driveError = "";
  fake.clouds.clear();
  fake.account = null;
  fake.next = "ana@example.com";
  fake.snapshot = join(root, "snapshot.db");
  path = join(root, `${opened.length}.db`);
  db = new NodeDb(path);
  opened.push(db);
  await migrate(db);
  await db.execute("INSERT INTO account (id, name, type, currency) VALUES ('A','Tekući','bank','EUR')");
  setSyncFolder(path, DIR);
});

describe("OneDrive directly", () => {
  it("takes over from the OneDrive program and goes on where it stopped", async () => {
    expect((await syncNow(db, path))!.error).toBeNull();
    const cloud = new Map(fake.disk);
    fake.clouds.set("ana@example.com", cloud);
    expect(await connectOneDriveDirectly(db, path, DIR)).toBe("ana@example.com");
    expect(syncFolder(path)).toBe(CLOUDS.onedrive.dir);

    const before = new Set(cloud.keys());
    const onDisk = fake.disk.size;
    await db.execute("INSERT INTO account (id, name, type, currency) VALUES ('B','Gotovina','cash','EUR')");
    const run = await syncNow(db, path);
    expect(run).toMatchObject({ error: null, exported: 1, behind: false });
    expect([...cloud.keys()].filter((k) => !before.has(k))).toHaveLength(1);
    expect(fake.disk.size).toBe(onDisk);
  });

  it("keeps the folder on disk when the account is another one", async () => {
    await expect(connectOneDriveDirectly(db, path, DIR)).rejects.toThrow("nema ove baze");
    expect(syncFolder(path)).toBe(DIR);
    expect(fake.account).toBeNull();
  });

  it("waits until the OneDrive program has sent everything", async () => {
    await syncNow(db, path);
    fake.clouds.set("ana@example.com", new Map(fake.disk));
    await db.execute("INSERT INTO account (id, name, type, currency) VALUES ('B','Gotovina','cash','EUR')");
    await expect(connectOneDriveDirectly(db, path, DIR)).rejects.toThrow("još šalje datoteke");
    expect(syncFolder(path)).toBe(DIR);
  });

  it("knows when to sign in again, and says when there is nothing to download", async () => {
    setSyncFolder(path, CLOUDS.onedrive.dir);
    expect(needsSignIn(await syncNow(db, path))).toBe(true);
    fake.account = "ana@example.com";
    await expect(databaseFromCloud("onedrive")).rejects.toThrow("još nema snimke");
  });
});

describe("changes that wait", () => {
  const add = (id: string) => db.execute("INSERT INTO account (id, name, type, currency) VALUES (?,'Gotovina','cash','EUR')", [id]);

  it("are known, sent, and then there are none", async () => {
    expect(await hasUnsent(db)).toBe(true); // the first run is still to come
    expect(await sendUnsent(db, path)).toBe(true);
    expect(await hasUnsent(db)).toBe(false);
    await add("B");
    expect(await hasUnsent(db)).toBe(true);
    expect(await sendUnsent(db, path)).toBe(true);
    expect(await hasUnsent(db)).toBe(false);
  });

  it("include a change made while a run was already on its way", async () => {
    await syncNow(db, path);
    await add("B");
    // The other account comes just as the package with the first one is written.
    let late: Promise<unknown> | undefined;
    const write = vi.spyOn(fake.disk, "set").mockImplementation((key, text) => {
      if (key.endsWith(".jsonl")) late ??= add("C");
      return Map.prototype.set.call(fake.disk, key, text) as typeof fake.disk;
    });
    void syncNow(db, path);
    expect(await sendUnsent(db, path)).toBe(true);
    write.mockRestore();
    await late;
    expect(await hasUnsent(db)).toBe(false);
    expect([...fake.disk.values()].some((text) => text.includes('"C"'))).toBe(true);
  });

  it("stay when the cloud cannot be reached", async () => {
    setSyncFolder(path, CLOUDS.onedrive.dir);
    expect(await sendUnsent(db, path)).toBe(false);
    expect(await hasUnsent(db)).toBe(true);
  });
});

describe("Google Drive", () => {
  it("syncs through its own folder", async () => {
    expect(await cloudFolderState(db, "gdrive")).toBe("empty");
    setSyncFolder(path, CLOUDS.gdrive.dir);
    expect(cloudOf(syncFolder(path))).toBe("gdrive");
    expect((await syncNow(db, path))!.error).toBeNull();
    await db.execute("INSERT INTO account (id, name, type, currency) VALUES ('B','Gotovina','cash','EUR')");
    expect(await syncNow(db, path)).toMatchObject({ error: null, exported: 1 });
    expect(fake.drive.has("group.json")).toBe(true);
    expect(fake.disk.size).toBe(0);
    expect(await cloudFolderState(db, "gdrive")).toBe("same");
    await expect(databaseFromCloud("gdrive")).rejects.toMatchObject({ message: expect.any(String) });
  });

  it("is offered only when the app has a client for it", async () => {
    expect(await availableClouds()).toEqual(["onedrive", "gdrive"]);
    fake.driveBuiltIn = false;
    expect(await availableClouds()).toEqual(["onedrive"]);
    fake.driveBuiltIn = true;
  });

  it("knows the errors of the native side that a sign-in solves", async () => {
    setSyncFolder(path, CLOUDS.gdrive.dir);
    const rust = ["google", "gdrive"].map((f) => readFileSync(new URL(`../src-tauri/src/${f}.rs`, import.meta.url), "utf8")).join("");
    for (const error of rust.match(/"(Prijava u Google Drive je istekla|Nisi prijavljen u Google|Aplikacija nema dopuštenje)[^"]*"/g)!) {
      fake.driveError = JSON.parse(error);
      expect(needsSignIn(await syncNow(db, path)), error).toBe(true);
    }
    fake.driveError = "Google Drive nije dostupan: x";
    expect(needsSignIn(await syncNow(db, path))).toBe(false);
  });
});
