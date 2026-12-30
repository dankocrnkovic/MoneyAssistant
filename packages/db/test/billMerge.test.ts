import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { NodeDb } from "../src/node.ts";
import {
  addInboxBill, connectReplica, countBillsToHandle, adoptSnapshot, exportChanges, getSyncStatus, ignoreBill, importChanges,
  linkBill, listFileRefs, listInboxBills, listSnapshots, markBillsSeen, migrate, reconcileBills, saveTransaction, unlinkBill, writeSnapshot,
  type NewInboxBill, type SyncStore,
} from "../src/index.ts";

/** The same bill read on several devices before they synced: one bill must remain, with what was done to it. */

const root = mkdtempSync(join(tmpdir(), "money-bill-merge-"));
const opened: NodeDb[] = [];
afterAll(() => {
  for (const db of opened) db.close();
  rmSync(root, { recursive: true, force: true });
});
let counter = 0;
const temp = (name: string) => join(root, `${++counter}-${name}`);
const open = (path: string) => {
  const db = new NodeDb(path);
  // Nothing here has to survive a power cut, and the cases are many.
  db.raw.exec("PRAGMA synchronous = OFF; PRAGMA journal_mode = MEMORY");
  opened.push(db);
  return db;
};

/** The shared folder in memory; snapshots are real files. */
function memoryStore(): SyncStore & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    list: async (dir) => [...new Set([...files.keys()]
      .filter((p) => !dir || p.startsWith(`${dir}/`))
      .map((p) => p.slice(dir ? dir.length + 1 : 0).split("/")[0]))],
    readText: async (p) => files.get(p) ?? null,
    writeText: async (p, text) => void files.set(p, text),
    remove: async (p) => void files.delete(p),
    putFile: async (p, local) => void files.set(p, local),
    getFile: async (p, local) => {
      const from = new NodeDb(files.get(p)!);
      await from.execute(`VACUUM INTO '${local}'`);
      from.close();
    },
  };
}

const SHA = "a".repeat(64);
const bill = (over: Partial<NewInboxBill> = {}): NewInboxBill => ({
  messageId: "m1", receivedAt: "2026-12-10T08:00:00.000Z", sender: "City Power <bills@citypower.example>", subject: "Your bill",
  filePath: "bills/2026/m1-0-bill.pdf", fileSha256: SHA, hub3Raw: null, payeeName: "City Power", iban: "HR1210010051863000160",
  model: "HR01", reference: "1234567-2612", description: "Bill 12/2026", amount: 5000, dueDate: "2026-12-20",
  extractedBy: "text", ...over,
});

/** Devices with the same database: a recurring item R (and R2), no bills and no rules yet. */
async function devices(n: number) {
  const store = memoryStore();
  const first = open(temp("a.db"));
  await migrate(first);
  await first.batch([
    { sql: "INSERT INTO account (id, name, type, currency) VALUES ('A','Current','bank','EUR')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('EXP',NULL,'EXPENSE','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('home','EXP','Home','expense')" },
    { sql: "INSERT INTO payee (id, name) VALUES ('P','City Power')" },
    ...["R", "R2"].map((id) => ({
      sql: `INSERT INTO recurring (id, account_id, payee_id, category_id, amount, frequency, anchor_date)
            VALUES ('${id}','A','P','home',-5000,'monthly','2026-12-20')`,
    })),
  ]);
  await connectReplica(first, store, { id: "dev-0", name: "0" });
  await writeSnapshot(first, store, temp("snap.db"));
  const out = [first];
  for (let i = 1; i < n; i++) {
    const [snap] = await listSnapshots(store);
    const path = temp(`${i}.db`);
    await store.getFile(`snapshots/${snap.name}.db`, path);
    const db = open(path);
    await adoptSnapshot(db, `dev-${i}`);
    await connectReplica(db, store, { id: `dev-${i}`, name: String(i) });
    out.push(db);
  }
  return { store, all: out };
}

/** Like one run of the app: sends its own changes, then reads the others'. */
async function sync(db: NodeDb, store: SyncStore) {
  await exportChanges(db, store);
  return importChanges(db, store);
}
async function settle(store: SyncStore, dbs: readonly NodeDb[], rounds = 4) {
  for (let i = 0; i < rounds; i++) for (const db of dbs) await sync(db, store);
}
const at = (db: NodeDb, ms: number) => db.execute("UPDATE sync_meta SET hlc = max(hlc, ?)", [ms]);
const FUTURE = Date.UTC(2100, 0, 1);
const rows = (db: NodeDb) => db.select<Record<string, unknown>>("SELECT * FROM inbox_bill ORDER BY file_sha256");
const stamps = (db: NodeDb) => db.select("SELECT pk, hlc, replica, deleted FROM sync_row WHERE tbl = 'inbox_bill' ORDER BY pk");

/** Every device has the same bills, and nothing is left to send or was lost on the way. */
async function same(dbs: readonly NodeDb[]) {
  const [first, ...rest] = dbs;
  for (const db of rest) {
    expect(await rows(db)).toEqual(await rows(first));
    expect(await stamps(db)).toEqual(await stamps(first));
  }
  for (const db of dbs) {
    const s = await getSyncStatus(db);
    expect(s.pending).toBe(0);
    expect(s.conflicts).toBe(0);
    expect(await db.select("PRAGMA foreign_key_check")).toEqual([]);
  }
  return listInboxBills(first, ["new", "linked", "entered", "ignored"]);
}

/** Pays the bill with a transaction entered by hand, as reconcileBills finds it. */
async function pay(db: NodeDb): Promise<string> {
  const id = await saveTransaction(db, {
    accountId: "A", date: "2026-12-18", amount: -5000, payeeId: "P", payeeName: null, categoryId: "home",
    transferAccountId: null, memo: null, number: null, splits: [],
  });
  expect((await reconcileBills(db)).paid).toBe(1);
  return id;
}

/** Runs a case with either device's row getting the smaller id (the one that stays). */
const eitherWay = (name: string, run: (a: NodeDb, b: NodeDb, store: ReturnType<typeof memoryStore>) => Promise<void>) => {
  for (const [label, swap] of [["the first device's row stays", false], ["the second device's row stays", true]] as const) {
    it(`${name} (${label})`, async () => {
      const { store, all: [a, b] } = await devices(2);
      ids = swap ? ["b", "a"] : ["a", "b"];
      await run(a, b, store);
    });
  }
};
let ids = ["a", "b"];
/** Adds the bill with a chosen id prefix, so a test decides which row's id is smaller. */
async function read(db: NodeDb, who: 0 | 1, over: Partial<NewInboxBill> = {}): Promise<string> {
  const b = await addInboxBill(db, bill(over));
  const id = `${ids[who]}-${b!.id}`;
  await db.execute("UPDATE inbox_bill SET id = ? WHERE id = ?", [id, b!.id]);
  return id;
}

describe("the same bill read on two devices before syncing", () => {
  eitherWay("leaves one bill", async (a, b, store) => {
    await read(a, 0);
    await read(b, 1);
    await settle(store, [a, b]);
    expect(await same([a, b])).toHaveLength(1);
  });

  eitherWay("carries a link over", async (a, b, store) => {
    const id = await read(a, 0);
    await linkBill(a, id, "R");
    await read(b, 1);
    await settle(store, [a, b]);
    expect(await same([a, b])).toMatchObject([{ status: "linked", recurringId: "R", instance: 0 }]);
  });

  eitherWay("carries \"paid\" over, with its transaction", async (a, b, store) => {
    await read(a, 0);
    const txn = await pay(a);
    await at(b, FUTURE); // read later than it was paid
    await read(b, 1);
    await settle(store, [a, b]);
    expect(await same([a, b])).toMatchObject([{ status: "entered", txnId: txn }]);
  });

  eitherWay("carries \"paid\" over although the other device already merged the unpaid bill", async (a, b, store) => {
    await read(a, 0);
    await sync(a, store);
    const txn = await pay(a);
    await at(b, FUTURE);
    await read(b, 1);
    await sync(b, store); // knows only the unpaid bill
    await settle(store, [a, b]);
    expect(await same([a, b])).toMatchObject([{ status: "entered", txnId: txn }]);
  });

  eitherWay("carries \"paid\" over a later link", async (a, b, store) => {
    await read(a, 0);
    await sync(a, store);
    const txn = await pay(a);
    await at(b, FUTURE);
    await linkBill(b, await read(b, 1), "R");
    await sync(b, store);
    await settle(store, [a, b]);
    expect(await same([a, b])).toMatchObject([{ status: "entered", txnId: txn }]);
  });

  eitherWay("keeps an ignored bill ignored", async (a, b, store) => {
    await ignoreBill(a, await read(a, 0));
    await read(b, 1);
    await settle(store, [a, b]);
    expect(await same([a, b])).toMatchObject([{ status: "ignored" }]);
  });

  eitherWay("takes the later of two different links", async (a, b, store) => {
    await linkBill(a, await read(a, 0), "R");
    await at(b, FUTURE);
    await linkBill(b, await read(b, 1), "R2");
    await settle(store, [a, b]);
    expect(await same([a, b])).toMatchObject([{ status: "linked", recurringId: "R2" }]);
  });

  eitherWay("lets a change made after the merge win", async (a, b, store) => {
    await linkBill(a, await read(a, 0), "R");
    await read(b, 1);
    await settle(store, [a, b]);
    const [merged] = await same([a, b]);
    await unlinkBill(b, merged.id);
    await settle(store, [a, b]);
    expect(await same([a, b])).toMatchObject([{ status: "new", recurringId: null }]);
  });

  eitherWay("keeps every slip of a PDF with several, once", async (a, b, store) => {
    await read(a, 0);
    const second = await read(a, 0, { fileSha256: `${SHA}#2`, reference: "1234567-2701", amount: 6000 });
    await linkBill(a, second, "R");
    await read(b, 1);
    await read(b, 1, { fileSha256: `${SHA}#2`, reference: "1234567-2701", amount: 6000 });
    await settle(store, [a, b]);
    const bills = await same([a, b]);
    expect(bills.map((x) => x.fileSha256).sort()).toEqual([SHA, `${SHA}#2`]);
    expect(bills.find((x) => x.fileSha256 !== SHA)).toMatchObject({ status: "linked", recurringId: "R", amount: 6000 });
    expect(await listFileRefs(a)).toEqual([{ path: "bills/2026/m1-0-bill.pdf", sha256: SHA }]);
  });

  eitherWay("keeps it seen when it was seen on either device", async (a, b, store) => {
    const id = await read(a, 0);
    await linkBill(a, id, "R");
    await markBillsSeen(a, [id]);
    await read(b, 1);
    await settle(store, [a, b]);
    await same([a, b]);
    for (const db of [a, b]) expect(await countBillsToHandle(db)).toBe(0);
  });

  eitherWay("does not link a bill again that was unlinked on one device", async (a, b, store) => {
    const id = await read(a, 0);
    await linkBill(a, id, "R");
    await unlinkBill(a, id);
    await read(b, 1);
    await settle(store, [a, b]);
    // The rule learned on the first device is on both by now, and so is the mark.
    for (const db of [a, b]) expect(await reconcileBills(db)).toEqual({ paid: 0, linked: 0 });
    expect(await same([a, b])).toMatchObject([{ status: "new", recurringId: null }]);
  });

  it("is no conflict when the same bill is seen on two devices before they sync", async () => {
    const { store, all: [a, b] } = await devices(2);
    const id = (await addInboxBill(a, bill()))!.id;
    await settle(store, [a, b]);
    for (const db of [a, b]) await markBillsSeen(db, [id]);
    await settle(store, [a, b]);
    await same([a, b]);
  });

  it("leaves one bill on three devices", async () => {
    const { store, all } = await devices(3);
    for (const [i, db] of all.entries()) {
      const stored = (await addInboxBill(db, bill()))!;
      if (i === 1) await linkBill(db, stored.id, "R");
      if (i === 2) await pay(db);
    }
    await settle(store, all);
    expect(await same(all)).toMatchObject([{ status: "entered" }]);
  });

  it("ends the same whatever is done on three devices, in any order", async () => {
    // A small generator with a fixed seed: the same cases on every run.
    let x = 7;
    const pick = (n: number) => (x = (x * 48271) % 2147483647) % n;
    for (let round = 0; round < 25; round++) {
      const { store, all } = await devices(3);
      let paid = false;
      const read = new Set<number>();
      for (let step = 0; step < 14; step++) {
        const i = pick(3);
        const db = all[i];
        if (!read.has(i)) {
          await addInboxBill(db, bill());
          read.add(i);
        }
        const [own] = await listInboxBills(db, ["new", "linked"]);
        const what = pick(6);
        if (what < 2) await sync(db, store);
        else if (own && what === 2) await linkBill(db, own.id, pick(2) ? "R" : "R2");
        else if (own && what === 3) await unlinkBill(db, own.id);
        else if (own && what === 4) await ignoreBill(db, own.id);
        else if (own && what === 5 && !paid) {
          await pay(db);
          paid = true;
        }
      }
      await settle(store, all, 6);
      for (const db of all) {
        expect(await rows(db)).toEqual(await rows(all[0]));
        expect(await stamps(db)).toEqual(await stamps(all[0]));
        expect((await getSyncStatus(db)).pending).toBe(0);
        expect(await db.select("PRAGMA foreign_key_check")).toEqual([]);
      }
      expect(await rows(all[0])).toHaveLength(1);
    }
  }, 60_000);

  eitherWay("repairs what a version without merging left behind", async (a, b, store) => {
    // Up to 0.7.5: each device kept its own row, and the other's went to the conflict list.
    await read(a, 0);
    const txn = await pay(a);
    await read(b, 1);
    for (const db of [a, b]) await exportChanges(db, store);
    for (const db of [a, b]) {
      for (const [path, text] of store.files) {
        const m = /^replicas\/([0-9a-f]{32})\/\d+-(\d+)\.jsonl$/.exec(path);
        if (!m || m[1] === (await db.select<{ r: string }>("SELECT replica_id AS r FROM sync_meta"))[0].r) continue;
        for (const e of text.trim().split("\n").slice(1).map((l) => JSON.parse(l))) {
          if (e.t === "txn") {
            const cols = Object.keys(e.row);
            await db.batch([
              { sql: "UPDATE sync_meta SET applying = 1" },
              { sql: `INSERT INTO txn (${cols}) VALUES (${cols.map(() => "?")})`, params: Object.values(e.row) as string[] },
              { sql: "INSERT INTO sync_row (tbl, pk, hlc, replica) VALUES ('txn', ?, ?, ?)", params: [JSON.stringify(e.k), e.h, e.r] },
              { sql: "UPDATE sync_meta SET applying = 0" },
            ]);
          } else if (e.d) {
            await db.execute("INSERT INTO sync_row (tbl, pk, hlc, replica, deleted) VALUES (?, ?, ?, ?, 1)", [e.t, JSON.stringify(e.k), e.h, e.r]);
          } else if (e.t === "inbox_bill") {
            await db.execute(
              "INSERT INTO sync_conflict (at, tbl, pk, remote_hlc, remote_replica, remote_json, error) VALUES ('', ?, ?, ?, ?, ?, 'UNIQUE')",
              [e.t, JSON.stringify(e.k), e.h, e.r, JSON.stringify(e)]);
          }
        }
        await db.execute("INSERT INTO sync_peer (replica, applied) VALUES (?, ?) ON CONFLICT (replica) DO UPDATE SET applied = excluded.applied", [m[1], Number(m[2])]);
      }
      expect((await getSyncStatus(db)).conflicts).toBe(1);
    }
    await settle(store, [a, b]);
    expect(await same([a, b])).toMatchObject([{ status: "entered", txnId: txn }]);
  });

  eitherWay("sends an older version of the app what it can apply: first the row that goes, then the one that stays", async (a, b, store) => {
    const gone = [await read(a, 0), await read(b, 1)].sort()[1];
    await sync(a, store);
    const before = new Set(store.files.keys());
    await sync(b, store);
    await exportChanges(b, store);
    const last = [...store.files].filter(([p]) => !before.has(p) && p.endsWith(".jsonl")).at(-1)![1];
    const sent = last.trim().split("\n").slice(1).map((l) => JSON.parse(l)).filter((e) => e.t === "inbox_bill");
    expect(sent).toMatchObject([{ k: [gone], d: 1 }, { d: 0, row: { file_sha256: SHA } }]);
  });
});
