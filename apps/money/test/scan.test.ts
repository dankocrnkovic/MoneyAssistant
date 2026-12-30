import { beforeEach, describe, expect, it, vi } from "vitest";
import { NodeDb } from "../../../packages/db/src/node.ts";
import { getSetting, ignoreBill, lastMailScan, linkBill, listInboxBills, migrate } from "@money/db";
import { billsFromPdf, aboutRun, importBillPdfs, scanAllMail, scanMail, scanStart, type ScanDeps } from "../src/bills/scan.ts";
import type { MailSource, ScannedMessage, ScanResult } from "../src/mail.ts";

const HUB3 = ["HRVHUB30", "EUR", "000000000004648", "", "", "", "HEP ELEKTRA d.o.o.", "", "", "HR1210010051863000160",
  "HR01", "1234567-2612", "", "Račun 12/2026", ""].join("\n");
const TEXT = "Ukupno za platiti: 46,48 EUR\nRok plaćanja: 15.12.2026.";

const message = (id: string, pdfs: string[]): ScannedMessage => ({
  messageId: id, receivedMs: Date.UTC(2026, 11, 10, 8), from: "HEP <e-racun@hep.hr>", subject: "Vaš račun",
  pdfs: pdfs.map((name, i) => ({ fileName: name, path: `bills/2026/${id}-${i}-${name}`, sha256: `${id}-${i}`, size: 1000, fresh: true })),
});

const found = (messages: ScannedMessage[], more: Partial<ScanResult> = {}): ScanResult =>
  ({ messages, truncated: false, missingFolders: [], ...more });

/** A fake mailbox that gives these results one after the other, and what it was asked for. */
function mailbox(id: MailSource["id"], results: ScanResult[], fromStart = false) {
  const calls = { after: [] as Date[], skip: [] as string[][], done: 0 };
  const source: MailSource = {
    id, name: `${id}@example.com`, lastScanKey: `${id}.lastScan`, ready: async () => true, missing: (names) => names,
    start: () => ({
      fromStart,
      read: async (after, _dbPath, skip) => {
        calls.after.push(after);
        calls.skip.push([...skip]);
        const next = results.shift();
        if (!next) throw new Error("Prijava je istekla.");
        return next;
      },
      done: () => void calls.done++,
    }),
  };
  return { source, calls };
}

/** Fake PDF reader: each file name says what the PDF contains. */
let discarded: string[];
const deps: ScanDeps = {
  pdfBytes: async (_db, path) => new TextEncoder().encode(path),
  readPdf: async (bytes) => {
    const path = new TextDecoder().decode(bytes);
    if (path.includes("broken")) throw new Error("Invalid PDF structure.");
    if (path.includes("uplatnica")) return { hub3Raw: HUB3, text: TEXT };
    if (path.includes("tekst")) return { hub3Raw: null, text: `IBAN HR1210010051863000160\n${TEXT}` };
    return { hub3Raw: null, text: "Opći uvjeti poslovanja" };
  },
  discard: async (_db, paths) => void discarded.push(...paths),
};

let db: NodeDb;
beforeEach(async () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  discarded = [];
  db = new NodeDb(":memory:");
  await migrate(db);
  await db.batch([
    { sql: "INSERT INTO account (id, name, type, currency, opening_balance) VALUES ('A','Tekući','bank','EUR',0)" },
    { sql: "INSERT INTO payee (id, name) VALUES ('P1','HEP')" },
    { sql: `INSERT INTO recurring (id, account_id, payee_id, amount, frequency, interval, anchor_date, anchor_instance, next_instance)
            VALUES ('HEP','A','P1',-4500,'monthly',1,'2026-11-15',10,11)` },
  ]);
});

describe("bills from mail", () => {
  it("stores barcode and text bills, skips other PDFs and reports unreadable ones", async () => {
    const now = new Date("2026-12-19T10:00:00Z");
    const { source, calls } = mailbox("gmail", [found(
      [message("m1", ["uplatnica.pdf", "uvjeti.pdf"]), message("m2", ["tekst.pdf"]), message("m3", ["broken.pdf"])],
      { missingFolders: ["Stara oznaka"] },
    )]);
    const s = await scanMail(db, "x.db", source, { deps, now });

    expect(calls.after).toEqual([new Date("2026-06-22T10:00:00Z")]); // first scan: 180 days back
    expect(s.messages).toBe(3);
    expect(s.notBills).toBe(1);
    expect(s.failed).toEqual([{ file: "broken.pdf", error: "Invalid PDF structure." }]);
    expect(s.missingFolders).toEqual(["Stara oznaka"]);
    expect(s.bills.map((b) => [b.extractedBy, b.amount, b.dueDate, b.status])).toEqual([
      ["hub3", 4648, "2026-12-15", "new"],
      ["text", 4648, "2026-12-15", "new"],
    ]);
    expect(await getSetting(db, "gmail.lastScan")).toBe(now.toISOString());
    expect(calls.done).toBe(1);
  });

  it("deletes only PDFs it saved now that no bill refers to", async () => {
    const earlier = message("m2", ["uvjeti-stari.pdf"]);
    earlier.pdfs[0].fresh = false;
    const copy = message("m3", ["uplatnica.pdf"]);
    copy.pdfs[0].sha256 = "m1-0"; // the same bill sent again
    const { source } = mailbox("gmail", [found([message("m1", ["uplatnica.pdf", "uvjeti.pdf", "broken.pdf"]), earlier, copy])]);
    const s = await scanMail(db, "x.db", source, { deps });
    expect(s.bills.length).toBe(1);
    expect(discarded).toEqual(["bills/2026/m1-1-uvjeti.pdf", "bills/2026/m3-0-uplatnica.pdf"]);
  });

  it("finishes also when a PDF cannot be deleted", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { source } = mailbox("gmail", [found([message("m1", ["uplatnica.pdf", "uvjeti.pdf"])])]);
    const s = await scanMail(db, "x.db", source, { deps: { ...deps, discard: async () => { throw new Error("in use"); } } });
    expect([s.bills.length, warn.mock.calls.length]).toEqual([1, 1]);
    warn.mockRestore();
  });

  it("links the next bill by the learned rule and skips known mails", async () => {
    const first = await scanMail(db, "x.db", mailbox("gmail", [found([message("m1", ["uplatnica.pdf"])])]).source, { deps });
    await linkBill(db, first.bills[0].id, "HEP");

    const { source, calls } = mailbox("gmail", [found([message("m4", ["uplatnica-2.pdf"])])]);
    const second = await scanMail(db, "x.db", source, { deps });
    expect(calls.skip).toEqual([["m1"]]);
    expect(second.bills[0]).toMatchObject({ status: "linked", recurringId: "HEP", instance: 12 });
    expect((await listInboxBills(db)).length).toBe(2);
  });

  it("takes one lot of mails, and the next scan goes on from there, also past mails without bills", async () => {
    const { source, calls } = mailbox("outlook", [
      found([message("m1", ["uvjeti.pdf"]), message("m2", ["uplatnica.pdf"])], { truncated: true }),
      found([message("m3", ["uvjeti.pdf"])], { truncated: true }),
      found([message("m4", ["tekst.pdf"])]),
      found([]),
    ]);
    const at = (day: number) => new Date(Date.UTC(2026, 11, day, 10));
    const first = await scanMail(db, "x.db", source, { deps, now: at(19) });
    expect([first.messages, first.truncated, calls.skip.length]).toEqual([2, true, 1]);
    expect([await getSetting(db, "outlook.lastScan"), calls.done]).toEqual([null, 0]);

    await scanMail(db, "x.db", source, { deps, now: at(20) });
    const last = await scanMail(db, "x.db", source, { deps, now: at(21) });
    expect(calls.skip.slice(1).map((s) => s.sort())).toEqual([["m1", "m2"], ["m1", "m2", "m3"]]);
    // The start does not move while there is something left.
    expect(calls.after.map((d) => d.toISOString())).toEqual(Array(3).fill("2026-06-22T10:00:00.000Z"));
    expect([last.truncated, calls.done, await getSetting(db, "outlook.lastScan")]).toEqual([false, 1, at(21).toISOString()]);

    // Read to the end: from now on only what is new, without the old list.
    await scanMail(db, "x.db", source, { deps, now: at(22) });
    expect(calls.after[3]).toEqual(at(18));
    expect(calls.skip[3].sort()).toEqual(["m2", "m4"]);
  });

  it("goes on with a longer scan asked for, and only in the same mailbox and database", async () => {
    const now = new Date("2026-12-19T10:00:00Z");
    await scanMail(db, "x.db", mailbox("gmail", [found([])]).source, { deps, now });
    await scanMail(db, "x.db", mailbox("gmail", [found([message("m1", ["uvjeti.pdf"])], { truncated: true })]).source, { deps, now, days: 180 });
    for (const [id, path, after, skip] of [
      ["outlook", "x.db", "2026-06-22", []], ["gmail", "y.db", "2026-12-16", []], ["gmail", "x.db", "2026-06-22", ["m1"]],
    ] as const) {
      const next = mailbox(id, [found([])]);
      await scanMail(db, path, next.source, { deps, now });
      expect([next.calls.after[0].toISOString().slice(0, 10), next.calls.skip[0]]).toEqual([after, skip]);
    }
  });

  it("changes nothing when the mailbox cannot be read", async () => {
    const { source, calls } = mailbox("outlook", []);
    await expect(scanMail(db, "x.db", source, { deps })).rejects.toThrow("Prijava je istekla.");
    expect([await getSetting(db, "outlook.lastScan"), calls.done]).toEqual([null, 0]);
  });

  it("looks further back on request and for a new folder, skipping stored mails", async () => {
    const now = new Date("2026-12-19T10:00:00Z");
    await scanMail(db, "x.db", mailbox("outlook", [found([message("m1", ["uplatnica.pdf"])])]).source, { deps, now });
    const asked = mailbox("outlook", [found([])]);
    await scanMail(db, "x.db", asked.source, { days: 30, now, deps });
    expect(asked.calls.after).toEqual([new Date("2026-11-19T10:00:00Z")]);
    expect(asked.calls.skip).toEqual([["m1"]]);
    const added = mailbox("outlook", [found([])], true);
    await scanMail(db, "x.db", added.source, { now, deps });
    expect(added.calls.after).toEqual([new Date("2026-06-22T10:00:00Z")]);
  });

  it("scans both mailboxes, and one that fails does not stop the other", async () => {
    const now = new Date("2026-12-19T10:00:00Z");
    const off: MailSource = { ...mailbox("gmail", []).source, ready: async () => false };
    const runs = await scanAllMail(db, "x.db", { deps, now }, [
      mailbox("gmail", []).source, off, mailbox("outlook", [found([message("outlook:m1", ["uplatnica.pdf"])])]).source,
    ]);
    expect(runs.map((r) => [r.source.id, r.summary?.bills.length, r.error && String(r.error)])).toEqual([
      ["gmail", undefined, "Error: Prijava je istekla."], ["outlook", 1, undefined],
    ]);
    // With several mailboxes a message says whose it is.
    expect(aboutRun(runs, runs[0], "Prijava je istekla.")).toBe("gmail@example.com: Prijava je istekla.");
    expect(aboutRun([runs[0]], runs[0], "Prijava je istekla.")).toBe("Prijava je istekla.");
    expect(await getSetting(db, "gmail.lastScan")).toBeNull();
    expect(await lastMailScan(db)).toBe(now.toISOString());
  });

  it("does not scan twice at once", async () => {
    const order: string[] = [];
    const slow = (name: string): MailSource => ({
      ...mailbox("gmail", []).source,
      start: () => ({
        fromStart: false, done() {},
        read: async () => {
          order.push(`${name} starts`);
          await new Promise((r) => setTimeout(r, 10));
          order.push(`${name} ends`);
          return found([]);
        },
      }),
    });
    await Promise.all([scanAllMail(db, "x.db", { deps }, [slow("a")]), scanAllMail(db, "x.db", { deps }, [slow("b")])]);
    expect(order).toEqual(["a starts", "a ends", "b starts", "b ends"]);
  });

  it("overlaps the previous scan by three days", () => {
    expect(scanStart("2026-12-19T10:00:00.000Z", new Date())).toEqual(new Date("2026-12-16T10:00:00Z"));
  });

  it("takes payee and reference from the barcode, the due date from the text", () => {
    const [bill] = billsFromPdf(message("m1", ["uplatnica.pdf"]), message("m1", ["uplatnica.pdf"]).pdfs[0], { hub3Raw: HUB3, text: TEXT });
    expect(bill).toMatchObject({
      payeeName: "HEP ELEKTRA d.o.o.", iban: "HR1210010051863000160", model: "HR01", reference: "1234567-2612",
      amount: 4648, dueDate: "2026-12-15", receivedAt: "2026-12-10T08:00:00.000Z", filePath: "bills/2026/m1-0-uplatnica.pdf",
    });
  });

  it("makes one bill per slip, with the due date written after each slip", () => {
    const slip = (amount: string, month: string) => ["HRVHUB30", "EUR", amount, "", "", "", "GPZ-Opskrba d.o.o.", "", "",
      "HR1210010051863000160", "HR01", `1234567-${month}`, "", `Akontacijska rata za ${month}.2026.`, ""].join("\n");
    const text = "Akontacijska rata za 10.2026.\nDospijeće 05.11.2026.\nAkontacijska rata za 11.2026.\nDospijeće 06.12.2026.";
    const msg = message("m9", ["AHAB_R.pdf"]);
    const bills = billsFromPdf(msg, msg.pdfs[0], {
      hub3Raw: slip("000000000001453", "10"), hub3Raws: [slip("000000000001453", "10"), slip("000000000005747", "11")], text,
    });
    expect(bills.map((b) => [b.amount, b.dueDate, b.fileSha256])).toEqual([
      [1453, "2026-11-05", "m9-0"],
      [5747, "2026-12-06", "m9-0#2"],
    ]);
  });

  it("reads PDFs added by hand like bills from mail", async () => {
    const pdf = (fileName: string, sha256: string) => ({
      fileName, path: `bills/2026/file-${sha256}-${fileName}`, sha256, receivedMs: Date.UTC(2026, 11, 3),
      bytes: async () => new TextEncoder().encode(fileName),
    });
    const read = deps.readPdf;
    const s = await importBillPdfs(db, [pdf("uplatnica.pdf", "a1"), pdf("uvjeti.pdf", "b2"), pdf("broken.pdf", "c3")], read);
    expect(s.bills.map((b) => [b.source, b.messageId, b.amount, b.filePath])).toEqual([["file", null, 4648, "bills/2026/file-a1-uplatnica.pdf"]]);
    expect([s.notBills, s.failed.map((f) => f.file)]).toEqual([1, ["broken.pdf"]]);
    // The same PDF again is not added twice.
    const again = await importBillPdfs(db, [pdf("uplatnica.pdf", "a1")], read);
    expect([again.bills.length, again.duplicates, again.restored]).toEqual([0, 1, 0]);
    // Ignored and then added again, also under another name: the user wants it after all.
    await ignoreBill(db, s.bills[0].id);
    const back = await importBillPdfs(db, [pdf("kopija.pdf", "a1")], async () => ({ hub3Raw: HUB3, text: TEXT }));
    expect([back.bills.length, back.duplicates, back.restored]).toEqual([0, 0, 1]);
    expect((await listInboxBills(db)).map((b) => [b.id, b.status])).toEqual([[s.bills[0].id, "new"]]);
  });

  it("leaves a slip for 0,00 ignored when its PDF is added again", async () => {
    const nothing = {
      fileName: "nula.pdf", path: null, sha256: "z0", receivedMs: Date.UTC(2026, 11, 5), bytes: async () => new Uint8Array(),
    };
    const read = async () => ({ hub3Raw: HUB3.replace("000000000004648", "000000000000000"), text: "" });
    await importBillPdfs(db, [nothing], read);
    const again = await importBillPdfs(db, [nothing], read);
    expect([again.duplicates, again.restored]).toEqual([1, 0]);
    expect((await listInboxBills(db, ["ignored"])).length).toBe(1);
  });

  it("reads photos with their own reader: barcode, and the due date from the OCR text", async () => {
    const pdfOnly = vi.fn(async () => { throw new Error("not a PDF"); });
    const photo = {
      fileName: "IMG_2041.jpg", path: "bills/2026/file-d4-IMG_2041.jpg", sha256: "d4", receivedMs: Date.UTC(2026, 11, 5),
      bytes: async () => new Uint8Array([0xff, 0xd8, 0xff]),
      read: async () => ({
        hub3Raw: HUB3, hub3Raws: [HUB3],
        text: "HEP ELEKTRA d.o.o.\nRok plaćanja: 15.01.2027.\nIznos za plaćanje: 46,48 EUR",
      }),
    };
    const s = await importBillPdfs(db, [photo], pdfOnly);
    expect(pdfOnly).not.toHaveBeenCalled();
    expect(s.bills.map((b) => [b.source, b.amount, b.dueDate, b.filePath])).toEqual([["file", 4648, "2027-01-15", "bills/2026/file-d4-IMG_2041.jpg"]]);
  });
});
