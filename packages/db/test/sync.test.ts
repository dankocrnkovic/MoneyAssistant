import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readStatement } from "@money/core";
import { NodeDb } from "../src/node.ts";
import {
  adoptSnapshot, connectReplica, countBillsToHandle, createCategory, deleteCategory, deleteTransaction, enterAutoEntries, exportChanges, folderState, getSyncMeta, getSyncStatus,
  getInboxBill, getTransaction, importChanges, linkBill, listAccounts, listCategoryTree, listDevices, listSnapshots, markBillsSeen, migrate, QUOTE_SOURCE, recurringInstanceId, removeDevice,
  defaultChoice, importStatement, newChoice, reviewStatement, savePrices, saveRecurring, saveTransaction,
  setDefaultAccount, SyncError, writeSnapshot, type SyncStore, type TransactionInput,
} from "../src/index.ts";

const root = mkdtempSync(join(tmpdir(), "money-sync-"));
const opened: NodeDb[] = [];
afterAll(() => {
  for (const db of opened) db.close();
  rmSync(root, { recursive: true, force: true });
});
const open = (path: string) => {
  const db = new NodeDb(path);
  opened.push(db);
  return db;
};
let counter = 0;
const temp = (name: string) => join(root, `${++counter}-${name}`);

/** The shared folder as the desktop app sees it: plain files on disk. */
function folderStore(dir: string): SyncStore {
  const at = (p: string) => join(dir, ...p.split("/").filter(Boolean));
  return {
    list: async (d) => {
      try {
        return readdirSync(at(d));
      } catch {
        return [];
      }
    },
    // Sealing is the app's (src-tauri/src/crypt.rs); here a mark with the key and the place, in hex.
    readText: async (p, key) => {
      let text: string;
      try {
        text = readFileSync(at(p), "utf8");
      } catch {
        return null;
      }
      if (!key) return text;
      const mark = `sealed ${key} ${p}\n`;
      return text.startsWith(mark) ? Buffer.from(text.slice(mark.length), "hex").toString("utf8") : null;
    },
    writeText: async (p, text, key) => {
      mkdirSync(dirname(at(p)), { recursive: true });
      writeFileSync(`${at(p)}.tmp`, key ? `sealed ${key} ${p}\n${Buffer.from(text, "utf8").toString("hex")}` : text);
      renameSync(`${at(p)}.tmp`, at(p));
    },
    remove: async (p) => rmSync(at(p), { force: true }),
    putFile: async (p, local) => {
      mkdirSync(dirname(at(p)), { recursive: true });
      copyFileSync(local, at(p));
    },
    getFile: async (p, local) => copyFileSync(at(p), local),
  };
}

const tx = (over: Partial<TransactionInput> = {}): TransactionInput => ({
  accountId: "A", date: "2026-12-01", amount: -1000, payeeId: null, payeeName: "Konzum", categoryId: "food",
  transferAccountId: null, memo: null, number: null, splits: [], ...over,
});

/** A desktop database with the folder's group created and a first snapshot. */
async function firstDevice(store: SyncStore) {
  const db = open(temp("desktop.db"));
  await migrate(db);
  await db.batch([
    { sql: "INSERT INTO account (id, name, type, currency) VALUES ('A','Tekući','bank','EUR')" },
    { sql: "INSERT INTO account (id, name, type, currency) VALUES ('G','Gotovina','cash','EUR')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('EXP',NULL,'EXPENSE','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('food','EXP','Hrana','expense')" },
    { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('home','EXP','Kućanstvo','expense')" },
  ]);
  expect(await connectReplica(db, store, { id: "dev-desktop", name: "Desktop" })).toEqual({ snapshot: true, key: "", imported: null });
  await writeSnapshot(db, store, temp("snap.db"));
  return db;
}

/** A second device that starts from the newest snapshot. */
async function joinFromSnapshot(store: SyncStore, deviceId: string) {
  const [snap] = await listSnapshots(store);
  const path = temp(`${deviceId}.db`);
  await store.getFile(`snapshots/${snap.name}.db`, path);
  const db = open(path);
  await migrate(db);
  await adoptSnapshot(db, deviceId);
  expect(await connectReplica(db, store, { id: deviceId, name: deviceId })).toEqual({ snapshot: false, key: "", imported: null });
  return db;
}

async function sync(db: NodeDb, store: SyncStore) {
  await exportChanges(db, store);
  return importChanges(db, store);
}

const memos = async (db: NodeDb) =>
  (await db.select<{ memo: string | null }>("SELECT memo FROM txn ORDER BY memo")).map((r) => r.memo);
/** Makes the next change on `db` count as later than anything before (clock far ahead). */
const later = (db: NodeDb, ms: number) => db.execute("UPDATE sync_meta SET hlc = max(hlc, ?)", [ms]);

function setup() {
  const dir = join(root, `cloud-${++counter}`);
  return folderStore(dir);
}

describe("sync", () => {
  it("records changes with the triggers", async () => {
    const db = new NodeDb(":memory:");
    await migrate(db);
    await db.batch([
      { sql: "INSERT INTO account (id, name, type, currency) VALUES ('A','Tekući','bank','EUR')" },
      { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('food',NULL,'Hrana','expense')" },
      { sql: "INSERT INTO category (id, parent_id, name, kind) VALUES ('home',NULL,'Kućanstvo','expense')" },
    ]);
    const id = await saveTransaction(db, tx({ splits: [
      { categoryId: "food", amount: -600, memo: null }, { categoryId: "home", amount: -400, memo: null }], categoryId: null }));
    const rows = await db.select<{ tbl: string; pk: string; deleted: number }>("SELECT tbl, pk, deleted FROM sync_row ORDER BY seq");
    expect(rows.map((r) => r.tbl)).toEqual(["account", "category", "category", "payee", "txn"]);
    expect(rows[4].pk).toBe(JSON.stringify([id]));
    await deleteTransaction(db, id);
    expect((await db.select<{ deleted: number }>("SELECT deleted FROM sync_row WHERE tbl = 'txn'"))[0].deleted).toBe(1);
    expect((await getSyncStatus(db)).pending).toBe(5);
  });

  it("tells what a folder holds before joining it", async () => {
    const store = setup();
    const fresh = open(temp("fresh.db"));
    await migrate(fresh);
    expect(await folderState(fresh, store)).toBe("empty");
    const a = await firstDevice(store);
    expect(await folderState(a, store)).toBe("same");
    expect(await folderState(fresh, store)).toBe("other");
    expect(await folderState(await firstDevice(setup()), store)).toBe("other");
    // Turned off and on again in a folder that was emptied meanwhile.
    expect(await folderState(a, setup())).toBe("empty");
    // The other device moved the database to a new folder: this one has not been there.
    const b = await joinFromSnapshot(store, "dev-phone");
    expect(await folderState(b, store)).toBe("same");
    const moved = setup();
    await connectReplica(a, moved, { id: "dev-desktop", name: "Desktop" });
    expect(await folderState(a, moved)).toBe("same");
    expect(await folderState(b, moved)).toBe("other");
    // The app's folder in Google Drive, seen on disk.
    const drive = setup();
    await drive.writeText("group.json", JSON.stringify({ group: "google-drive", created: "" }));
    await expect(folderState(a, drive)).rejects.toMatchObject({ code: "drive-folder" });
    await expect(connectReplica(a, drive, { id: "dev-desktop", name: "Desktop" })).rejects.toMatchObject({ code: "drive-folder" });
    // A protected folder does not say whose it is: the password decides when connecting.
    await store.writeText("group.json", JSON.stringify({ group: "encrypted", format: 2, key: "k", salt: "s", created: "" }));
    expect(await folderState(a, store)).toBe("same");
    expect(await folderState(fresh, store)).toBe("other");
  });

  it("brings a new transaction with its split lines to the other device", async () => {
    const store = setup();
    const a = await firstDevice(store);
    const b = await joinFromSnapshot(store, "dev-phone");
    expect(await getTransaction(b, "nope")).toBeNull();

    const id = await saveTransaction(b, tx({ categoryId: null, memo: "s mobitela", splits: [
      { categoryId: "food", amount: -700, memo: null }, { categoryId: "home", amount: -300, memo: null }] }));
    await sync(b, store);
    const r = await sync(a, store);
    expect(r).toMatchObject({ packages: 1, failed: 0, behind: [] });
    const got = await getTransaction(a, id);
    expect(got?.memo).toBe("s mobitela");
    expect(got?.payeeName).toBe("Konzum");
    expect(got?.splits.map((s) => s.amount)).toEqual([-700, -300]);
    // Applying does not count as a local change, so nothing is sent back.
    expect((await getSyncStatus(a)).pending).toBe(0);
    expect(await importChanges(a, store)).toMatchObject({ packages: 0 });
  });

  it("brings the default account and seen bills over, and seeing a bill never undoes a link made elsewhere", async () => {
    const store = setup();
    const a = await firstDevice(store);
    await a.batch([
      { sql: "INSERT INTO recurring (id, account_id, amount, frequency, anchor_date) VALUES ('R','A',-1000,'monthly','2026-12-01')" },
      { sql: "INSERT INTO inbox_bill (id, received_at, extracted_by) VALUES ('B1','2026-12-01','manual')" },
    ]);
    await sync(a, store);
    const b = await joinFromSnapshot(store, "dev-phone");
    await sync(b, store);

    await setDefaultAccount(a, "G");
    await linkBill(a, "B1", "R");
    await later(b, Date.now() + 60_000);
    await markBillsSeen(b, ["B1"]); // later than the link, and before the phone knows of it
    await sync(a, store);
    await sync(b, store);
    await sync(a, store);
    for (const db of [a, b]) {
      expect((await getInboxBill(db, "B1"))?.status).toBe("linked");
      expect(await countBillsToHandle(db)).toBe(0);
      expect((await listAccounts(db)).filter((x) => x.isDefault).map((x) => x.id)).toEqual(["G"]);
    }
  });

  it("keeps the newer edit of a split transaction whole, never a mix of lines", async () => {
    const store = setup();
    const a = await firstDevice(store);
    const id = await saveTransaction(a, tx({ memo: "prije" }));
    await sync(a, store);
    const b = await joinFromSnapshot(store, "dev-phone");
    await sync(b, store);
    expect(await memos(b)).toEqual(["prije"]);

    // Both edit the same transaction before syncing; the phone's edit is later.
    await saveTransaction(a, tx({ id, memo: "desktop", categoryId: null, splits: [
      { categoryId: "food", amount: -500, memo: null }, { categoryId: "home", amount: -500, memo: null }] }));
    await later(b, Date.now() + 60_000);
    await saveTransaction(b, tx({ id, memo: "mobitel", categoryId: null, splits: [
      { categoryId: "food", amount: -100, memo: null }, { categoryId: "home", amount: -900, memo: null }] }));
    await sync(a, store);
    await sync(b, store);
    await sync(a, store);
    for (const db of [a, b]) {
      const t = await getTransaction(db, id);
      expect(t?.memo).toBe("mobitel");
      expect(t?.splits.map((s) => s.amount)).toEqual([-100, -900]);
    }
    // The desktop's version lost; the phone keeps it in the conflict list.
    expect((await getSyncStatus(b)).conflicts).toBe(1);
  });

  it("does not count prices that both devices downloaded as conflicts, only typed ones", async () => {
    const store = setup();
    const a = await firstDevice(store);
    await a.execute("INSERT INTO holding (id, kind, name) VALUES ('H','stock','Dionica')");
    await sync(a, store);
    const b = await joinFromSnapshot(store, "dev-phone");
    await sync(b, store);
    const prices = (price: number, source: string | null) => [{ holdingId: "H", date: "2026-12-28", price, source }];

    await savePrices(a, prices(10, QUOTE_SOURCE));
    await later(b, Date.now() + 60_000);
    await savePrices(b, prices(11, QUOTE_SOURCE));
    for (const db of [a, b, a]) await sync(db, store);
    for (const db of [a, b]) {
      expect(await db.select("SELECT price FROM holding_price")).toEqual([{ price: 11 }]);
      expect((await getSyncStatus(db)).conflicts).toBe(0);
    }

    // A price the user typed is replaced by a later download: that one is worth telling.
    await savePrices(a, prices(12, null));
    await later(b, Date.now() + 120_000);
    await savePrices(b, prices(13, QUOTE_SOURCE));
    for (const db of [a, b, a]) await sync(db, store);
    expect((await getSyncStatus(b)).conflicts).toBe(1);
  });

  it("takes an old device off the list: its changes stay, and it is back when it syncs again", async () => {
    const store = setup();
    const a = await firstDevice(store);
    await sync(a, store);
    const b = await joinFromSnapshot(store, "dev-phone");
    const c = await joinFromSnapshot(store, "dev-tablet");
    const own = async (db: NodeDb) => (await getSyncMeta(db)).replicaId;
    const names = async (db: NodeDb) => (await listDevices(store, await own(db))).map((d) => d.name).sort();
    await saveTransaction(b, tx({ memo: "s mobitela" }));
    await sync(b, store);
    expect(await names(a)).toEqual(["dev-phone", "dev-tablet"]);

    await removeDevice(store, await own(b));
    expect(await names(a)).toEqual(["dev-tablet"]);
    expect(await names(c)).toEqual(["Desktop"]);
    // The tablet had not read the phone's change yet; it still gets it.
    await sync(c, store);
    expect(await memos(c)).toEqual(["s mobitela"]);

    // The phone was in use after all.
    await connectReplica(b, store, { id: "dev-phone", name: "dev-phone" });
    await saveTransaction(b, tx({ memo: "još jedna" }));
    await sync(b, store);
    expect(await names(a)).toEqual(["dev-phone", "dev-tablet"]);
    await sync(a, store);
    expect(await memos(a)).toEqual(["još jedna", "s mobitela"]);

    // Nothing to remove, or not a device: no file appears.
    await removeDevice(store, "f".repeat(32));
    await removeDevice(store, "../group");
    expect((await store.list("replicas")).length).toBe(3);
  });

  it("deletes on the other device, unless the row was changed there later", async () => {
    const store = setup();
    const a = await firstDevice(store);
    const keep = await saveTransaction(a, tx({ memo: "ostaje" }));
    const gone = await saveTransaction(a, tx({ memo: "briše se" }));
    await sync(a, store);
    const b = await joinFromSnapshot(store, "dev-phone");
    await sync(b, store);

    await deleteTransaction(a, gone);
    await deleteTransaction(a, keep);
    await later(b, Date.now() + 60_000);
    await saveTransaction(b, tx({ id: keep, memo: "ostaje, uređeno" }));
    await sync(a, store);
    await sync(b, store);
    await sync(a, store);
    expect(await memos(a)).toEqual(["ostaje, uređeno"]);
    expect(await memos(b)).toEqual(["ostaje, uređeno"]);
  });

  it("enters a recurring instance once even when both devices enter it before syncing", async () => {
    const store = setup();
    const a = await firstDevice(store);
    await saveRecurring(a, {
      accountId: "A", payeeId: null, payeeName: "HEP", categoryId: "home", transferAccountId: null, amount: -5000,
      memo: null, frequency: "monthly", interval: 1, nextDate: "2026-12-01", endDate: null, remaining: null,
      autoEnterDays: 0, splits: [],
    });
    await sync(a, store);
    const b = await joinFromSnapshot(store, "dev-phone");
    await sync(b, store);
    expect(await enterAutoEntries(a, "2026-12-02")).toHaveLength(1);
    expect(await enterAutoEntries(b, "2026-12-02")).toHaveLength(1);
    await sync(a, store);
    await sync(b, store);
    for (const db of [a, b]) {
      const rows = await db.select<{ id: string }>("SELECT id FROM txn WHERE recurring_id IS NOT NULL");
      expect(rows).toHaveLength(1);
    }
    const [{ id: rid }] = await a.select<{ id: string }>("SELECT id FROM recurring");
    expect((await a.select<{ id: string }>("SELECT id FROM txn"))[0].id).toBe(await recurringInstanceId(rid, 0, "txn"));
  });

  it("makes one set of transactions of a statement imported on both devices before syncing, and no conflicts", async () => {
    const store = setup();
    const a = await firstDevice(store);
    const b = await joinFromSnapshot(store, "dev-phone");
    // Made up.
    const statement = readStatement([
      "Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance",
      "Card Payment,Current,2026-12-01 08:00:00,2026-12-02 08:00:00,Kiosk Primjer,-9.00,0.00,EUR,COMPLETED,91.00",
      "Card Payment,Current,2026-12-02 08:00:00,2026-12-03 08:00:00,Trgovina Primjer,-20.00,0.00,EUR,COMPLETED,71.00",
      "Transfer,Current,2026-12-03 08:00:00,2026-12-03 08:00:00,Transfer to Ana Primjer,-5.00,0.00,EUR,COMPLETED,66.00",
    ].join("\n"), "EUR");
    // An older transaction of one device only: the order of the rows differs between them.
    await saveTransaction(b, tx({ date: "2026-10-01", memo: "samo na mobitelu" }));
    for (const db of [a, b]) {
      const review = await reviewStatement(db, statement, "A", "2026-12-20");
      await importStatement(db, statement, review, new Map([
        [0, defaultChoice(review.rows[0])!],
        [1, { ...newChoice(review.rows[1]), splits: [{ categoryId: "food", amount: -1500, memo: "č \"a\"" }, { categoryId: "home", amount: -500, memo: null }] }],
        [2, { ...newChoice(review.rows[2]), payeeName: null, transferAccountId: "G" }],
      ]));
    }
    for (let i = 0; i < 2; i++) for (const db of [a, b]) await sync(db, store);
    for (const db of [a, b]) {
      expect(await db.select("SELECT account_id, amount FROM txn WHERE date > '2026-11-01' ORDER BY date, account_id")).toEqual([
        { account_id: "A", amount: -900 }, { account_id: "A", amount: -2000 }, { account_id: "A", amount: -500 }, { account_id: "G", amount: 500 },
      ]);
      expect(await db.select("SELECT count(*) AS n FROM txn_split")).toEqual([{ n: 2 }]);
      expect(await db.select("SELECT count(*) AS n FROM payee WHERE name LIKE '% Primjer'")).toEqual([{ n: 2 }]);
      expect((await reviewStatement(db, statement, "A", "2026-12-20")).rows.map((r) => r.state)).toEqual(["imported", "imported", "imported"]);
      expect((await getSyncStatus(db)).conflicts).toBe(0);
    }
  });

  it("still tells of a conflict when the two sides differ in a split line", async () => {
    const store = setup();
    const a = await firstDevice(store);
    const id = await saveTransaction(a, tx());
    await sync(a, store);
    const b = await joinFromSnapshot(store, "dev-phone");
    await sync(b, store);
    const split = (memo: string) => tx({ id, categoryId: null, splits: [{ categoryId: "food", amount: -400, memo }, { categoryId: "home", amount: -600, memo: null }] });
    await saveTransaction(a, split("jedan"));
    await later(b, Date.now() + 60_000);
    await saveTransaction(b, split("dva"));
    await sync(a, store);
    await sync(b, store);
    expect((await getSyncStatus(b)).conflicts).toBe(1);
  });

  it("clears a reference to a payee deleted on the other device", async () => {
    const store = setup();
    const a = await firstDevice(store);
    await saveTransaction(a, tx({ payeeName: "Lidl", memo: "stari" }));
    await sync(a, store);
    const b = await joinFromSnapshot(store, "dev-phone");
    await sync(b, store);
    const [{ id: lidl }] = await a.select<{ id: string }>("SELECT id FROM payee WHERE name = 'Lidl'");

    // The desktop deletes the payee (unlinking its transactions); the phone uses it meanwhile.
    await a.batch([{ sql: "UPDATE txn SET payee_id = NULL WHERE payee_id = ?", params: [lidl] },
      { sql: "DELETE FROM payee WHERE id = ?", params: [lidl] }]);
    await saveTransaction(b, tx({ payeeId: lidl, payeeName: null, memo: "novi" }));
    await sync(a, store);
    await sync(b, store);
    await sync(a, store);
    await sync(b, store);
    for (const db of [a, b]) {
      expect(await db.select("SELECT 1 FROM payee WHERE id = ?", [lidl])).toEqual([]);
      expect(await db.select("SELECT memo FROM txn WHERE payee_id IS NOT NULL")).toEqual([]);
      expect(await memos(db)).toEqual(["novi", "stari"]);
    }
  });

  it("keeps a subcategory below its main group when its category was deleted on the other device", async () => {
    const store = setup();
    const a = await firstDevice(store);
    const parent = await createCategory(a, "EXP", "Auto");
    await sync(a, store);
    const b = await joinFromSnapshot(store, "dev-phone");
    await sync(b, store);
    await deleteCategory(a, parent, null);
    const child = await createCategory(b, parent, "Gorivo");
    await sync(b, store);
    await sync(a, store);
    await sync(b, store);
    await sync(a, store);
    for (const db of [a, b]) {
      const tree = await listCategoryTree(db);
      expect(tree.filter((n) => n.depth === 0 && n.kind === "expense").map((n) => n.id)).toEqual(["EXP"]);
      expect(tree.find((n) => n.id === child)).toMatchObject({ parentId: "EXP", depth: 1 });
      expect(new Set(tree.map((n) => n.id)).size).toBe(tree.length);
    }
  });

  it("works with three devices", async () => {
    const store = setup();
    const a = await firstDevice(store);
    const b = await joinFromSnapshot(store, "dev-phone");
    const c = await joinFromSnapshot(store, "dev-laptop");
    await saveTransaction(a, tx({ memo: "a" }));
    await saveTransaction(b, tx({ memo: "b" }));
    await saveTransaction(c, tx({ memo: "c" }));
    for (let i = 0; i < 2; i++) for (const db of [a, b, c]) await sync(db, store);
    for (const db of [a, b, c]) expect(await memos(db)).toEqual(["a", "b", "c"]);
  });

  it("keeps a payment that uses an account and a payee made on another device, whichever is read first", async () => {
    // Folders are read in the order of the replicas' ids, which are random: with the roles both
    // ways round, in one of the two the third device reads the payments before what they use.
    for (const swap of [false, true]) {
      const store = setup();
      const first = await firstDevice(store);
      const second = await joinFromSnapshot(store, "dev-phone");
      const third = await joinFromSnapshot(store, "dev-laptop");
      const [maker, user] = swap ? [second, first] : [first, second];
      await maker.batch([
        { sql: "INSERT INTO account (id, name, type, currency) VALUES ('NEW','Štednja','bank','EUR')" },
        { sql: "INSERT INTO payee (id, name) VALUES ('Q','Nova trgovina')" },
      ]);
      await sync(maker, store);
      await sync(user, store);
      await saveTransaction(user, tx({ accountId: "NEW", payeeName: null, memo: "na novom računu" }));
      await saveTransaction(user, tx({ payeeId: "Q", payeeName: null, memo: "novom primatelju" }));
      await sync(user, store);
      expect(await sync(third, store)).toMatchObject({ packages: 2, failed: 0 });
      for (let i = 0; i < 2; i++) for (const db of [first, second, third]) await sync(db, store);
      for (const db of [first, second, third]) {
        expect(await db.select("SELECT memo, account_id, payee_id FROM txn ORDER BY memo")).toEqual([
          { memo: "na novom računu", account_id: "NEW", payee_id: null },
          { memo: "novom primatelju", account_id: "A", payee_id: "Q" },
        ]);
        expect(await getSyncStatus(db)).toMatchObject({ pending: 0, conflicts: 0 });
      }
    }
  });

  it("counts a reference cleared here as later than the version it was cleared in", async () => {
    const store = setup();
    const a = await firstDevice(store);
    await saveTransaction(a, tx({ payeeName: "Lidl", memo: "stari" }));
    await sync(a, store);
    const b = await joinFromSnapshot(store, "dev-phone");
    const c = await joinFromSnapshot(store, "dev-laptop");
    for (const db of [b, c]) await sync(db, store);
    const [{ id: lidl }] = await a.select<{ id: string }>("SELECT id FROM payee WHERE name = 'Lidl'");
    // The desktop deletes the payee, and the laptop knows. The phone, whose clock is far ahead, uses it meanwhile.
    await a.batch([{ sql: "UPDATE txn SET payee_id = NULL WHERE payee_id = ?", params: [lidl] },
      { sql: "DELETE FROM payee WHERE id = ?", params: [lidl] }]);
    await sync(a, store);
    await sync(c, store);
    await later(b, Date.UTC(2100, 0, 1));
    const id = await saveTransaction(b, tx({ payeeId: lidl, payeeName: null, memo: "novi" }));
    await exportChanges(b, store);
    const stamp = async (db: NodeDb) =>
      (await db.select<{ hlc: number }>("SELECT hlc FROM sync_row WHERE tbl = 'txn' AND pk = json_array(?)", [id]))[0].hlc;
    const sent = await stamp(b);

    // The laptop has nothing to wait for: it takes the payment without the payee, as a change of its own.
    expect(await importChanges(c, store)).toMatchObject({ packages: 1, failed: 0 });
    expect(await c.select("SELECT payee_id FROM txn WHERE id = ?", [id])).toEqual([{ payee_id: null }]);
    expect(await stamp(c)).toBeGreaterThan(sent);

    for (let i = 0; i < 3; i++) for (const db of [a, b, c]) await sync(db, store);
    for (const db of [a, b, c]) {
      expect(await db.select("SELECT payee_id FROM txn WHERE id = ?", [id])).toEqual([{ payee_id: null }]);
      expect(await stamp(db)).toBe(await stamp(a));
      expect((await getSyncStatus(db)).pending).toBe(0);
    }
  });

  it("refuses a folder of another database", async () => {
    const store = setup();
    await firstDevice(store);
    const other = new NodeDb(":memory:");
    await migrate(other);
    await expect(connectReplica(other, store, { id: "dev-x", name: "x" })).rejects.toBeInstanceOf(SyncError);
  });

  it("becomes a new replica as a copy on another device or as a restored backup", async () => {
    const store = setup();
    const a = await firstDevice(store);
    const backup = temp("backup.db");
    await a.execute(`VACUUM INTO '${backup}'`);
    const first = (await getSyncMeta(a)).replicaId;
    await saveTransaction(a, tx({ memo: "poslije kopije" }));
    await sync(a, store);

    // The backup opened again on the same computer: the folder knows newer changes of its replica.
    const restored = open(backup);
    await connectReplica(restored, store, { id: "dev-desktop", name: "Desktop" });
    expect((await getSyncMeta(restored)).replicaId).not.toBe(first);
    await sync(restored, store);
    expect(await memos(restored)).toEqual(["poslije kopije"]);

    // A copy of the file on another device.
    const copyPath = temp("copy.db");
    copyFileSync(backup, copyPath);
    const copy = open(copyPath);
    await connectReplica(copy, store, { id: "dev-phone", name: "Phone" });
    const meta = await getSyncMeta(copy);
    expect([meta.replicaId, meta.deviceId]).not.toContain(first);
    expect(meta.deviceId).toBe("dev-phone");
  });

  it("reports a device that is behind the packages still in the folder", async () => {
    const store = setup();
    const a = await firstDevice(store);
    const b = await joinFromSnapshot(store, "dev-phone");
    await saveTransaction(a, tx({ memo: "1" }));
    await exportChanges(a, store);
    // Three newer snapshots: the package above is covered by all of them and removed.
    for (let i = 1; i <= 3; i++) {
      await saveTransaction(a, tx({ memo: String(i + 1) }));
      await writeSnapshot(a, store, temp("snap.db"), new Date(Date.UTC(2027, 0, i)));
    }
    expect(await listSnapshots(store)).toHaveLength(3);
    const r = await importChanges(b, store);
    expect(r.behind).toEqual([(await getSyncMeta(a)).replicaId]);
  });
});
