import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeDb } from "../../../packages/db/src/node.ts";
import {
  adoptSnapshot, connectReplica, exportChanges, getSyncStatus, importChanges, linkBill, listInboxBills, listSnapshots, migrate,
  reconcileBills, saveTransaction, writeSnapshot, type SyncStore,
} from "@money/db";
import { scanMail, type ScanDeps } from "../src/bills/scan.ts";
import { gmailSource, saveGmailLabels } from "../src/gmail.ts";
import type { ScannedMessage, ScanResult } from "../src/mail.ts";

/** Several devices that read the same Gmail themselves and sync with each other: scan and sync together. */

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 20, 10);

/** The mailbox: every device gets what Gmail would give it for its labels and start. */
interface Mail { id: string; label: string; daysAgo: number; pdfs: string[] }
let mails: Mail[] = [];
/** Mails given out by the last scan. */
let given: string[] = [];
let offline = false;
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (cmd: string, args: { labels: string[]; after: number; skip: string[] }) => {
    if (cmd !== "gmail_scan") return null;
    if (offline) throw new Error("offline");
    const found = mails.filter((m) => args.labels.includes(m.label) && NOW - m.daysAgo * DAY > args.after * 1000 && !args.skip.includes(m.id));
    given = found.map((m) => m.id);
    const messages = found.map((m): ScannedMessage => ({
      messageId: m.id, receivedMs: NOW - m.daysAgo * DAY, from: "City Power <bills@citypower.example>", subject: "Your bill",
      pdfs: m.pdfs.map((name, i) => ({ fileName: name, path: `bills/2026/${m.id}-${i}-${name}`, sha256: `${m.id}-${i}`, size: 1000, fresh: true })),
    }));
    return { messages, truncated: false, missingFolders: [] } satisfies ScanResult;
  },
}));

const root = mkdtempSync(join(tmpdir(), "money-mail-sync-"));
const opened: NodeDb[] = [];
afterAll(() => {
  for (const db of opened) db.close();
  rmSync(root, { recursive: true, force: true });
});
let counter = 0;
const temp = () => join(root, `${++counter}.db`);
const open = (path: string) => {
  const db = new NodeDb(path);
  db.raw.exec("PRAGMA synchronous = OFF; PRAGMA journal_mode = MEMORY");
  opened.push(db);
  return db;
};

function memoryStore(): SyncStore {
  const files = new Map<string, string>();
  return {
    list: async (dir) => [...new Set([...files.keys()].filter((p) => !dir || p.startsWith(`${dir}/`))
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

const ACCOUNT = { id: "gmail", email: "ana@example.com" };
/** A bill's text is made from its file name: "power-5000.pdf" is a bill for 50,00. */
let discarded: string[] = [];
const deps: ScanDeps = {
  pdfBytes: async (_db, path) => new TextEncoder().encode(path),
  readPdf: async (bytes) => {
    const cents = /power-(\d+)\.pdf/.exec(new TextDecoder().decode(bytes))?.[1];
    if (!cents) return { hub3Raw: null, text: "Opći uvjeti poslovanja" };
    return {
      hub3Raw: ["HRVHUB30", "EUR", cents.padStart(15, "0"), "", "", "", "City Power", "", "", "HR1210010051863000160", "HR01", "1234567-2612", "", "Bill 12/2026", ""].join("\n"),
      text: "Rok plaćanja: 22.12.2026.",
    };
  },
  discard: async (_db, paths) => void discarded.push(...paths),
};

/** A device: its database, its own local storage, and its labels. */
class Device {
  readonly storage = new Map<string, string>();
  constructor(readonly db: NodeDb, readonly store: SyncStore) {}
  private here() {
    vi.stubGlobal("localStorage", { getItem: (k: string) => this.storage.get(k) ?? null, setItem: (k: string, v: string) => void this.storage.set(k, v) });
  }
  labels(...labels: string[]) {
    this.here();
    saveGmailLabels(ACCOUNT, labels);
  }
  async scan(daysAgo = 0) {
    this.here();
    given = [];
    return scanMail(this.db, "x.db", gmailSource(ACCOUNT), { deps, now: new Date(NOW - daysAgo * DAY) });
  }
  async sync() {
    await exportChanges(this.db, this.store);
    await importChanges(this.db, this.store);
  }
  bills = () => listInboxBills(this.db, ["new", "linked", "entered", "ignored"]);
}

async function devices(n: number): Promise<Device[]> {
  const store = memoryStore();
  const first = open(temp());
  await migrate(first);
  await first.batch([
    { sql: "INSERT INTO account (id, name, type, currency) VALUES ('A','Current','bank','EUR')" },
    { sql: "INSERT INTO payee (id, name) VALUES ('P','City Power')" },
    { sql: `INSERT INTO recurring (id, account_id, payee_id, amount, frequency, anchor_date) VALUES ('R','A','P',-5000,'monthly','2026-12-22')` },
  ]);
  await connectReplica(first, store, { id: "dev-0", name: "0" });
  await writeSnapshot(first, store, temp());
  const out = [new Device(first, store)];
  for (let i = 1; i < n; i++) {
    const [snap] = await listSnapshots(store);
    const path = temp();
    await store.getFile(`snapshots/${snap.name}.db`, path);
    const db = open(path);
    await adoptSnapshot(db, `dev-${i}`);
    await connectReplica(db, store, { id: `dev-${i}`, name: String(i) });
    out.push(new Device(db, store));
  }
  return out;
}

/** Syncs until all is told, and expects the same bills everywhere without conflicts. */
async function settled(all: readonly Device[]) {
  for (let i = 0; i < 4; i++) for (const d of all) await d.sync();
  const [first, ...rest] = await Promise.all(all.map((d) => d.bills()));
  for (const bills of rest) expect(bills).toEqual(first);
  for (const d of all) expect(await getSyncStatus(d.db)).toMatchObject({ pending: 0, conflicts: 0 });
  return first;
}

beforeEach(() => {
  mails = [];
  discarded = [];
  offline = false;
});

describe("mail read on several devices that sync", () => {
  it("at the same time: each bill once", async () => {
    const all = await devices(3);
    mails = [
      { id: "m1", label: "Bills", daysAgo: 40, pdfs: ["power-4800.pdf", "terms.pdf"] },
      { id: "m2", label: "Bills", daysAgo: 5, pdfs: ["power-5000.pdf"] },
    ];
    for (const d of all) d.labels("Bills");
    // None has heard from the others yet.
    for (const d of all) expect((await d.scan()).bills).toHaveLength(2);
    const bills = await settled(all);
    expect(bills.map((b) => b.fileSha256).sort()).toEqual(["m1-0", "m2-0"]);
    expect(discarded).toEqual(all.map(() => "bills/2026/m1-1-terms.pdf"));
    // The next checks find nothing new, on any of them.
    for (const d of all) expect((await d.scan()).bills).toEqual([]);
    expect(await settled(all)).toHaveLength(2);
  });

  it("at the same time, then linked on one and paid on another", async () => {
    const all = await devices(2);
    const [a, b] = all;
    mails = [{ id: "m1", label: "Bills", daysAgo: 5, pdfs: ["power-5000.pdf"] }];
    for (const d of all) {
      d.labels("Bills");
      await d.scan();
    }
    await linkBill(a.db, (await a.bills())[0].id, "R");
    await saveTransaction(b.db, {
      accountId: "A", date: "2026-12-19", amount: -5000, payeeId: "P", payeeName: null, categoryId: null,
      transferAccountId: null, memo: null, number: null, splits: [],
    });
    await linkBill(b.db, (await b.bills())[0].id, "R");
    await reconcileBills(b.db);
    const [bill, ...more] = await settled(all);
    expect([bill.status, more]).toEqual(["entered", []]);
    for (const d of all) {
      await d.scan();
      expect((await d.db.select("SELECT id FROM txn"))).toHaveLength(1);
    }
    expect((await settled(all)).map((x) => x.status)).toEqual(["entered"]);
  });

  it("one after the other: the second one skips what the first has found", async () => {
    const all = await devices(2);
    const [a, b] = all;
    mails = [{ id: "m1", label: "Bills", daysAgo: 5, pdfs: ["power-5000.pdf"] }];
    for (const d of all) d.labels("Bills");
    await a.scan();
    await settled(all);
    expect((await b.scan()).bills).toEqual([]);
    expect(given).toEqual([]);
  });

  it("a device with its own label reads it from the start, though another has just checked the mail", async () => {
    const all = await devices(2);
    const [a, b] = all;
    mails = [
      { id: "m1", label: "Bills", daysAgo: 60, pdfs: ["power-4800.pdf"] },
      { id: "m2", label: "Gas", daysAgo: 60, pdfs: ["power-7000.pdf"] },
    ];
    a.labels("Bills");
    b.labels("Gas");
    await a.scan();
    await settled(all);
    expect((await b.scan()).bills.map((x) => x.fileSha256)).toEqual(["m2-0"]);
    expect(await settled(all)).toHaveLength(2);
  });

  it("a device used seldom misses nothing because another checks every day", async () => {
    const all = await devices(2);
    const [a, b] = all;
    a.labels("Bills");
    b.labels("Gas");
    for (const d of all) await d.scan(30);
    await settled(all);
    mails = [{ id: "m1", label: "Gas", daysAgo: 15, pdfs: ["power-7000.pdf"] }];
    await a.scan(1);
    await settled(all);
    expect((await b.scan()).bills.map((x) => x.fileSha256)).toEqual(["m1-0"]);
  });

  it("a label added later is read from the start", async () => {
    const [a] = await devices(1);
    mails = [{ id: "m1", label: "Gas", daysAgo: 60, pdfs: ["power-7000.pdf"] }];
    a.labels("Bills");
    await a.scan(1);
    a.labels("Bills", "Gas");
    offline = true;
    await expect(a.scan()).rejects.toThrow("offline");
    offline = false;
    expect((await a.scan()).bills).toHaveLength(1);
    // Read once: later checks look only at what is new.
    mails.push({ id: "m2", label: "Gas", daysAgo: 90, pdfs: ["power-1.pdf"] });
    expect((await a.scan()).bills).toEqual([]);
  });

  it("after an older backup is opened, the time since then is read again", async () => {
    const [a] = await devices(1);
    a.labels("Bills");
    await a.scan(30);
    const backup = temp();
    await a.db.execute(`VACUUM INTO '${backup}'`);
    mails = [{ id: "m1", label: "Bills", daysAgo: 15, pdfs: ["power-5000.pdf"] }];
    expect((await a.scan()).bills).toHaveLength(1);
    const old = new Device(open(backup), a.store);
    for (const [k, v] of a.storage) old.storage.set(k, v);
    expect((await old.scan()).bills).toHaveLength(1);
  });
});
