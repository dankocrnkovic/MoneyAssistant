import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import {
  addAttachment, adoptSnapshot, checkFolderGroup, connectReplica, expiredOrphans, folderProtection, getSyncMeta, keepPassword,
  listAttachments, listDevices, listFileRefs, listSnapshots, migrate, removeDevice, restoreProtection, runSync, type SyncProtection, type SyncStore,
} from "../src/index.ts";

/** Password protection of the sync folder. */

const root = mkdtempSync(join(tmpdir(), "money-protect-"));
const opened: NodeDb[] = [];
afterAll(() => {
  for (const db of opened) db.close();
  rmSync(root, { recursive: true, force: true });
});
let counter = 0;
const temp = (name: string) => join(root, `${++counter}-${name}`);
const open = (path: string) => {
  const db = new NodeDb(path);
  opened.push(db);
  return db;
};

const P1: SyncProtection = { syncKey: "1".repeat(32), syncSalt: "a1".repeat(16) };
const P2: SyncProtection = { syncKey: "2".repeat(32), syncSalt: "a2".repeat(16) };
const P3: SyncProtection = { syncKey: "3".repeat(32), syncSalt: "a3".repeat(16) };

let dir: string;
/** A write that fails, as if the app was closed or the network went away there. */
let failAt: ((path: string) => boolean) | null;
const at = (p: string) => join(dir, ...p.split("/").filter(Boolean));

/** The folder on disk. Sealed files are only marked with the key and the place; the text is in hex. */
const store: SyncStore = {
  list: async (d) => (existsSync(at(d)) ? readdirSync(at(d)) : []),
  readText: async (p, key) => {
    if (!existsSync(at(p))) return null;
    const text = readFileSync(at(p), "utf8");
    if (!key) return text;
    const mark = `sealed ${key} ${p}\n`;
    return text.startsWith(mark) ? Buffer.from(text.slice(mark.length), "hex").toString("utf8") : null;
  },
  writeText: async (p, text, key) => {
    if (failAt?.(p)) throw new Error("prekid");
    mkdirSync(dirname(at(p)), { recursive: true });
    writeFileSync(`${at(p)}.tmp`, key ? `sealed ${key} ${p}\n${Buffer.from(text, "utf8").toString("hex")}` : text);
    renameSync(`${at(p)}.tmp`, at(p));
  },
  remove: async (p) => rmSync(at(p), { force: true }),
  putFile: async (p, local) => {
    if (failAt?.(p)) throw new Error("prekid");
    mkdirSync(dirname(at(p)), { recursive: true });
    copyFileSync(local, at(p));
  },
  getFile: async (p, local) => copyFileSync(at(p), local),
};

beforeEach(() => {
  dir = join(root, `cloud-${++counter}`);
  failAt = null;
});

/** Every file in the folder, with "/" separators. */
function files(d = ""): string[] {
  return (existsSync(at(d)) ? readdirSync(at(d)) : []).flatMap((n) => {
    const p = d ? `${d}/${n}` : n;
    return statSync(at(p)).isDirectory() ? files(p) : [p];
  }).sort();
}

interface Device { db: NodeDb; id: string; protection: SyncProtection | null }

const run = (d: Device) => runSync(d.db, store, {
  device: { id: d.id, name: d.id, app: "0.3.0" },
  protection: d.protection,
  tempPath: async () => temp("snapshot.db"),
  // The app's copy of a protected database is encrypted (vault.rs); here it is marked by its key.
  copy: async (target) => {
    await d.db.execute(`VACUUM INTO '${target}'`);
    return d.protection ? "one-time key" : null;
  },
  snapshotEveryMs: 7 * 24 * 3600 * 1000,
});

const pay = (d: Device, memo: string) => d.db.execute(
  "INSERT INTO txn (id, account_id, date, amount, seq, memo) VALUES (lower(hex(randomblob(8))), 'A', '2026-12-01', -100, 1, ?)", [memo]);
const memos = async (d: Device) =>
  (await d.db.select<{ memo: string }>("SELECT memo FROM txn ORDER BY memo")).map((r) => r.memo).join(" ");

async function first(protection: SyncProtection | null = null): Promise<Device> {
  const db = open(temp("a.db"));
  await migrate(db);
  await db.execute("INSERT INTO account (id, name, type, currency) VALUES ('A','Tekući','bank','EUR')");
  const d = { db, id: "desktop", protection };
  await run(d);
  return d;
}

async function join2(id: string, protection: SyncProtection | null = null): Promise<Device> {
  const [snap] = await listSnapshots(store, protection?.syncKey);
  const path = temp(`${id}.db`);
  await store.getFile(`snapshots/${snap.name}.db`, path);
  const db = open(path);
  await migrate(db);
  await adoptSnapshot(db, id, protection);
  const d = { db, id, protection };
  await run(d);
  return d;
}

/** Nothing in the folder can be read without the key, except how the folder is protected. */
function expectSealed(p: SyncProtection) {
  for (const f of files()) {
    if (f === "group.json") {
      expect(JSON.parse(readFileSync(at(f), "utf8"))).toMatchObject({ group: "encrypted", format: 2, key: p.syncKey, salt: p.syncSalt });
    } else if (f.endsWith(".db")) {
      expect(files()).toContain(f.replace(/\.db$/, ".json.enc"));
    } else {
      expect(f).toMatch(/\.enc$/);
      expect(readFileSync(at(f), "utf8")).toContain(`sealed ${p.syncKey} ${f}\n`);
    }
  }
}
/** The only sealed file in a folder whose password was removed: the proof of that. */
const proof = (p: SyncProtection) => `removed-${p.syncKey}.json.enc`;
const expectReadable = () => expect(files().filter((f) => f.endsWith(".enc") && !f.startsWith("removed-"))).toEqual([]);

/**
 * What someone with access to the cloud, but without the password, can do: a readable package in
 * the folder of `from`, as its next one, with a payment that nobody made.
 */
async function plant(from: Device, memo: string): Promise<string> {
  const meta = await getSyncMeta(from.db);
  const next = String(meta.exportedSeq + 1).padStart(12, "0");
  const path = `replicas/${meta.replicaId}/${next}-${next}.jsonl`;
  const id = `planted-${memo}`;
  await store.writeText(path, [
    { v: 6, replica: meta.replicaId, from: meta.exportedSeq + 1, to: meta.exportedSeq + 1, created: "" },
    { t: "txn", k: [id], h: Date.now() + 3_600_000, r: meta.replicaId, d: 0,
      row: { id, account_id: "A", date: "2026-12-02", amount: -999900, seq: 1, memo } },
  ].map((l) => JSON.stringify(l)).join("\n"));
  return path;
}

/** The same person says that the password was removed: group.json as in a readable folder. */
const unprotect = async (d: Device) =>
  writeFileSync(at("group.json"), JSON.stringify({ group: (await getSyncMeta(d.db)).groupId, created: "" }));

describe("a protected sync folder", () => {
  it("is sealed from the start when the database has a password", async () => {
    const a = await first(P1);
    await pay(a, "a1");
    await run(a);
    expectSealed(P1);
    expect(await folderProtection(store)).toEqual(P1);
    const b = await join2("phone", P1);
    expect(await memos(b)).toBe("a1");
    await pay(b, "b1");
    await run(b);
    await run(a);
    expect(await memos(a)).toBe("a1 b1");
    expect((await listDevices(store, (await getSyncMeta(a.db)).replicaId, P1.syncKey)).map((d) => d.name)).toEqual(["phone"]);
    expectSealed(P1);
    // Taking a device off the list writes its file sealed too.
    await removeDevice(store, (await getSyncMeta(b.db)).replicaId, P1.syncKey);
    expect(await listDevices(store, (await getSyncMeta(a.db)).replicaId, P1.syncKey)).toEqual([]);
    expectSealed(P1);
  });

  it("is converted when a password is set, and other devices wait for it without writing", async () => {
    const a = await first();
    const b = await join2("phone");
    const c = await join2("laptop");
    await pay(b, "b1");
    await run(b);
    await pay(b, "b2"); // not sent yet
    a.protection = P1;
    await pay(a, "a1");
    await run(a);
    expectSealed(P1);
    expect(await memos(a)).toBe("a1 b1");

    const before = files();
    await expect(run(b)).rejects.toMatchObject({ code: "password-needed" });
    expect(files()).toEqual(before);
    b.protection = P1;
    await run(b);
    expect(await memos(b)).toBe("a1 b1 b2");
    // The third device gets everything, also what was sent before the change.
    c.protection = P1;
    await run(c);
    expect(await memos(c)).toBe("a1 b1 b2");
    await run(a);
    expect(await memos(a)).toBe("a1 b1 b2");
    expectSealed(P1);
  });

  it("stops the versions without protection before they write anything", async () => {
    const a = await first();
    a.protection = P1;
    await run(a);
    // connectReplica up to 0.2.1: reads group.json and compares the group.
    const { group } = JSON.parse(readFileSync(at("group.json"), "utf8")) as { group: string };
    expect(group).not.toBe((await getSyncMeta(a.db)).groupId);
    expect(files().some((f) => /\.jsonl?$/.test(f) && f !== "group.json")).toBe(false);
  });

  it("seals a device's own late files, and takes nobody else's readable ones", async () => {
    const a = await first();
    const b = await join2("phone");
    const mine = (await getSyncMeta(b.db)).replicaId;
    a.protection = P1;
    await run(a);
    // OneDrive brings the phone's readable package only after the desktop converted the folder.
    b.protection = null;
    await pay(b, "b1");
    const [row] = await b.db.select<{ seq: number }>("SELECT max(seq) AS seq FROM sync_row");
    const range = `${String((await getSyncMeta(b.db)).exportedSeq + 1).padStart(12, "0")}-${String(row.seq).padStart(12, "0")}`;
    const [txn] = await b.db.select<Record<string, string>>("SELECT * FROM txn");
    const [mark] = await b.db.select<{ pk: string; hlc: number; replica: string }>("SELECT pk, hlc, replica FROM sync_row WHERE tbl = 'txn' AND deleted = 0 ORDER BY seq DESC LIMIT 1");
    await store.writeText(`replicas/${mine}/${range}.jsonl`, [
      { v: 6, replica: mine, from: 1, to: row.seq, created: "" },
      { t: "txn", k: JSON.parse(mark.pk) as string[], h: mark.hlc, r: mark.replica, d: 0, row: txn },
    ].map((l) => JSON.stringify(l)).join("\n"));
    await b.db.execute("UPDATE sync_meta SET exported_seq = ?", [row.seq]);
    await run(a);
    expect(await memos(a)).toBe("");
    b.protection = P1;
    await run(b);
    expectSealed(P1);
    await run(a);
    expect(await memos(a)).toBe("b1");
  });

  it("follows a changed password", async () => {
    const a = await first(P1);
    const b = await join2("phone", P1);
    await pay(b, "b1");
    await run(b);
    a.protection = P2;
    await pay(a, "a1");
    await run(a);
    expectSealed(P2);
    expect(files().filter((f) => f.startsWith("group-"))).toEqual([`group-${P2.syncKey}.json.enc`]);
    await expect(run(b)).rejects.toMatchObject({ code: "password-needed" });
    b.protection = P2;
    await run(b);
    expect(await memos(b)).toBe("a1 b1");
    expect(await memos(a)).toBe("a1 b1");
  });

  it("becomes readable again when the password is removed, after the others confirm", async () => {
    const a = await first(P1);
    const b = await join2("phone", P1);
    await pay(a, "a1");
    a.protection = null;
    await run(a);
    expectReadable();
    expect(files()).toContain(proof(P1));
    const before = files();
    await expect(run(b)).rejects.toMatchObject({ code: "password-removed" });
    expect(files()).toEqual(before);
    b.protection = null;
    await run(b);
    expect(await memos(b)).toBe("a1");
    expectReadable();
  });

  it("is protected again when another device keeps the password", async () => {
    const a = await first(P1);
    const b = await join2("phone", P1);
    a.protection = null;
    await pay(a, "a1");
    await run(a);
    await expect(run(b)).rejects.toMatchObject({ code: "password-removed" });
    // The app first gives the database a new key from the same password. Stopped there, it asks again.
    b.protection = P2;
    await expect(run(b)).rejects.toMatchObject({ code: "password-removed" });
    await keepPassword(b.db, store);
    // What A sent before (its retired file keys, say) is read before the folder is converted, and counts.
    expect((await run(b)).imported.packages).toBe(1);
    expect(await memos(b)).toBe("a1");
    expectSealed(P2);
    await expect(run(a)).rejects.toMatchObject({ code: "password-needed" });
  });

  it("does not believe a readable group.json without the proof that the password was removed", async () => {
    const a = await first(P1);
    const b = await join2("phone", P1);
    await pay(b, "b1");
    await run(b);
    await run(a);
    const sealed = files();
    await unprotect(a);
    const planted = await plant(b, "podmetnuto");
    const before = files();

    await expect(run(a)).rejects.toMatchObject({ code: "folder-unprotected" });
    expect(files()).toEqual(before);
    // A proof that was not made with the key, or made for another place, is none.
    writeFileSync(at(proof(P1)), `sealed ${P2.syncKey} removed-${P1.syncKey}.json.enc\n${Buffer.from("{}").toString("hex")}`);
    await expect(run(a)).rejects.toMatchObject({ code: "folder-unprotected" });
    writeFileSync(at(proof(P1)), readFileSync(at(`group-${P1.syncKey}.json.enc`), "utf8"));
    await expect(run(a)).rejects.toMatchObject({ code: "folder-unprotected" });
    rmSync(at(proof(P1)));
    // Neither choice of the user reads what was planted: keeping needs the proof...
    await expect(keepPassword(a.db, store)).rejects.toMatchObject({ code: "folder-unprotected" });
    await expect(run(a)).rejects.toMatchObject({ code: "folder-unprotected" });
    expect(await memos(a)).toBe("b1");
    // ...and without it the folder is only marked as protected again.
    await restoreProtection(a.db, store, P1);
    expect(await folderProtection(store)).toEqual(P1);
    await pay(a, "a1");
    await run(a);
    await run(b);
    expect(await memos(a)).toBe("a1 b1");
    expect(await memos(b)).toBe("a1 b1");
    // The planted file stays as it was: readable, and nobody's.
    expect(files().filter((f) => !f.endsWith(".enc") && !f.endsWith(".db") && f !== "group.json")).toEqual([planted]);
    for (const f of sealed) if (f.startsWith("replicas/")) expect(files()).toContain(f);
  });

  it("stops when a version without the proof removed the password, and can go either way", async () => {
    for (const keep of [true, false]) {
      dir = join(root, `cloud-${++counter}`);
      const a = await first(P1);
      const b = await join2("phone", P1);
      a.protection = null;
      await pay(a, "a1");
      await run(a);
      rmSync(at(proof(P1))); // versions up to 0.9.0 left none
      await expect(run(b)).rejects.toMatchObject({ code: "folder-unprotected" });
      if (keep) {
        await restoreProtection(b.db, store, P1);
        await run(b);
        expect(await folderProtection(store)).toEqual(P1);
        expect(await memos(b)).toBe("");
        // A sealed snapshot for a device that has to start again.
        expect((await listSnapshots(store, P1.syncKey)).length).toBe(1);
        await expect(run(a)).rejects.toMatchObject({ code: "password-needed" });
      } else {
        // "Remove here too": the password is typed and removed on this device.
        b.protection = null;
        await run(b);
        expect(await memos(b)).toBe("a1");
        expectReadable();
      }
    }
  });

  it("does not take the proof of an earlier removal for a new one", async () => {
    const a = await first(P1);
    const b = await join2("phone", P1);
    a.protection = null;
    await run(a);
    const old = { group: readFileSync(at("group.json"), "utf8"), proof: readFileSync(at(proof(P1)), "utf8") };
    await expect(run(b)).rejects.toMatchObject({ code: "password-removed" });
    await keepPassword(b.db, store);
    b.protection = P2;
    await run(b);
    expectSealed(P2);
    expect(files()).not.toContain(proof(P1));

    // Someone who kept the old files puts them back, with a payment of their own.
    writeFileSync(at("group.json"), old.group);
    writeFileSync(at(proof(P1)), old.proof);
    await plant(a, "podmetnuto");
    await expect(run(b)).rejects.toMatchObject({ code: "folder-unprotected" });
    await expect(keepPassword(b.db, store)).rejects.toMatchObject({ code: "folder-unprotected" });
    expect(await memos(b)).toBe("");
  });

  it("does not seal readable files put into a protected folder when the password changes", async () => {
    const a = await first(P1);
    const b = await join2("phone", P1);
    const mine = (await getSyncMeta(a.db)).replicaId;
    const inMine = await plant(a, "u moju mapu");
    const inTheirs = await plant(b, "u tuđu mapu");
    a.protection = P2;
    await pay(a, "a1");
    await run(a);
    // Still this replica: the planted package is not taken for a later state of its own.
    expect((await getSyncMeta(a.db)).replicaId).toBe(mine);
    expect(await memos(a)).toBe("a1");
    await expect(run(b)).rejects.toMatchObject({ code: "password-needed" });
    b.protection = P2;
    await run(b);
    expect(await memos(b)).toBe("a1");
    // The planted files stay readable, and nothing sealed holds what was in them.
    for (const f of [inMine, inTheirs]) expect(files()).toContain(f);
    for (const f of files().filter((n) => n.endsWith(".enc"))) {
      const text = readFileSync(at(f), "utf8");
      expect(Buffer.from(text.slice(text.indexOf("\n") + 1), "hex").toString("utf8")).not.toContain("planted-");
    }
  });

  it("refuses a protected folder of another database", async () => {
    await first(P1);
    const x = open(temp("other.db"));
    await migrate(x);
    await expect(connectReplica(x, store, { id: "x", name: "x" }, P1)).rejects.toMatchObject({ code: "other-group" });
    await expect(checkFolderGroup(x, store)).rejects.toMatchObject({ code: "other-group" });
  });

  it("does not take a damaged group.json for a new folder", async () => {
    const a = await first();
    writeFileSync(at("group.json"), "{\"group\":");
    const before = files();
    await expect(run(a)).rejects.toThrow("group.json");
    expect(files()).toEqual(before);
  });

  it("finishes a conversion interrupted anywhere", async () => {
    for (const from of [null, P1]) {
      // One more write succeeds each time, until the whole conversion goes through.
      for (let allowed = 0, done = false; !done; allowed++) {
        dir = join(root, `cloud-${++counter}`);
        failAt = null;
        const a = await first(from);
        const b = await join2("phone", from);
        await pay(b, "b1");
        await run(b);
        await pay(a, "a1");
        a.protection = P2;
        let writes = 0;
        failAt = () => writes++ >= allowed;
        done = await run(a).then(() => true, () => false);
        failAt = null;
        // Before it is finished the password changes once more: nothing may stay behind.
        if (allowed % 2) a.protection = P3;
        await run(a);
        expectSealed(a.protection);
        b.protection = a.protection;
        await run(b);
        expect(await memos(b)).toBe("a1 b1");
        expect((await getSyncMeta(a.db)).folderKey).toBe(a.protection.syncKey);
        expect(allowed).toBeLessThan(30);
      }
    }
  }, 60_000);
});

describe("bill files", () => {
  it("lists every file once and remembers unreferenced ones for 30 days", async () => {
    const db = open(":memory:");
    await migrate(db);
    await db.batch([
      { sql: "INSERT INTO account (id, name, type, currency) VALUES ('A','Tekući','bank','EUR')" },
      { sql: "INSERT INTO txn (id, account_id, date, amount, seq) VALUES ('t1', 'A', '2026-12-01', -100, 1)" },
      ...["", "#2"].map((n) => ({
        sql: "INSERT INTO inbox_bill (id, received_at, file_path, file_sha256, extracted_by) VALUES (?, '2026-12-01', 'bills/2026/a.pdf', ?, 'hub3')",
        params: [`b${n}`, "a".repeat(64) + n],
      })),
    ]);
    await addAttachment(db, { txnId: "t1", filePath: "bills/2026/receipt-b.jpg", sha256: "b".repeat(64), name: "receipt.jpg", size: 5 });
    expect((await listFileRefs(db)).sort((x, y) => x.path.localeCompare(y.path))).toEqual([
      { path: "bills/2026/a.pdf", sha256: "a".repeat(64) }, { path: "bills/2026/receipt-b.jpg", sha256: "b".repeat(64) }]);
    expect((await listAttachments(db, "A")).get("t1")).toHaveLength(1);
    expect((await listAttachments(db, "B")).size).toBe(0);
    await db.execute("DELETE FROM txn WHERE id = 't1'");
    expect((await listAttachments(db)).size).toBe(0);
    expect((await db.select("SELECT 1 FROM sync_row WHERE tbl = 'attachment' AND deleted = 1"))).toHaveLength(1);

    const day = (n: number) => new Date(Date.UTC(2026, 11, n));
    expect(await expiredOrphans(db, ["x", "y"], 30, day(1))).toEqual([]);
    expect(await expiredOrphans(db, ["x"], 30, day(20))).toEqual([]); // y is in use again
    expect(await expiredOrphans(db, ["x", "y"], 30, day(31))).toEqual(["x"]);
  }, 60_000);
});
