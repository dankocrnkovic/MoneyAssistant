import { beforeEach, describe, expect, it, vi } from "vitest";
import { NodeDb } from "../../../packages/db/src/node.ts";
import { getSetting, linkBill, listInboxBills, migrate } from "@money/db";
import { billsFromPdf, importBillPdfs, LAST_SCAN_KEY, scanGmailBills, scanStart, type ScanDeps } from "../src/bills/scan.ts";
import type { ScannedMessage, ScanResult } from "../src/gmail.ts";

const HUB3 = ["HRVHUB30", "EUR", "000000000004648", "", "", "", "HEP ELEKTRA d.o.o.", "", "", "HR1210010051863000160",
  "HR01", "1234567-2612", "", "Račun 12/2026", ""].join("\n");
const TEXT = "Ukupno za platiti: 46,48 EUR\nRok plaćanja: 15.12.2026.";

const message = (id: string, pdfs: string[]): ScannedMessage => ({
  messageId: id, receivedMs: Date.UTC(2026, 11, 10, 8), from: "HEP <e-racun@hep.hr>", subject: "Vaš račun",
  pdfs: pdfs.map((name, i) => ({ fileName: name, path: `bills/2026/${id}-${i}-${name}`, sha256: `${id}-${i}`, size: 1000 })),
});

/** Fake Gmail and PDF reader: each file name says what the PDF contains. */
function fakes(result: ScanResult, calls: { after?: Date; skip?: Set<string> } = {}): ScanDeps {
  return {
    scan: async (_labels, after, _dbPath, skip) => {
      calls.after = after;
      calls.skip = skip;
      return result;
    },
    pdfBytes: async (_db, path) => new TextEncoder().encode(path),
    readPdf: async (bytes) => {
      const path = new TextDecoder().decode(bytes);
      if (path.includes("broken")) throw new Error("Invalid PDF structure.");
      if (path.includes("uplatnica")) return { hub3Raw: HUB3, text: TEXT };
      if (path.includes("tekst")) return { hub3Raw: null, text: `IBAN HR1210010051863000160\n${TEXT}` };
      return { hub3Raw: null, text: "Opći uvjeti poslovanja" };
    },
  };
}

let db: NodeDb;
beforeEach(async () => {
  db = new NodeDb(":memory:");
  await migrate(db);
  await db.batch([
    { sql: "INSERT INTO account (id, name, type, currency, opening_balance) VALUES ('A','Tekući','bank','EUR',0)" },
    { sql: "INSERT INTO payee (id, name) VALUES ('P1','HEP')" },
    { sql: `INSERT INTO recurring (id, account_id, payee_id, amount, frequency, interval, anchor_date, anchor_instance, next_instance)
            VALUES ('HEP','A','P1',-4500,'monthly',1,'2026-11-15',10,11)` },
  ]);
});

describe("bills from Gmail", () => {
  it("stores barcode and text bills, skips other PDFs and reports unreadable ones", async () => {
    const now = new Date("2026-12-19T10:00:00Z");
    const calls: { after?: Date; skip?: Set<string> } = {};
    const s = await scanGmailBills(db, "x.db", ["Režije"], { deps: fakes({
      messages: [message("m1", ["uplatnica.pdf", "uvjeti.pdf"]), message("m2", ["tekst.pdf"]), message("m3", ["broken.pdf"])],
      truncated: false, missingLabels: ["Stara oznaka"],
    }, calls), now });

    expect(calls.after).toEqual(new Date("2026-06-22T10:00:00Z")); // first scan: 180 days back
    expect(s.messages).toBe(3);
    expect(s.notBills).toBe(1);
    expect(s.failed).toEqual([{ file: "broken.pdf", error: "Invalid PDF structure." }]);
    expect(s.missingLabels).toEqual(["Stara oznaka"]);
    expect(s.bills.map((b) => [b.extractedBy, b.amount, b.dueDate, b.status])).toEqual([
      ["hub3", 4648, "2026-12-15", "new"],
      ["text", 4648, "2026-12-15", "new"],
    ]);
    expect(await getSetting(db, LAST_SCAN_KEY)).toBe(now.toISOString());
  });

  it("links the next bill by the learned rule and skips known mails", async () => {
    const first = await scanGmailBills(db, "x.db", ["Režije"], { deps: fakes({ messages: [message("m1", ["uplatnica.pdf"])], truncated: false, missingLabels: [] }) });
    await linkBill(db, first.bills[0].id, "HEP");

    const calls: { after?: Date; skip?: Set<string> } = {};
    const second = await scanGmailBills(db, "x.db", ["Režije"], { deps: fakes({
      messages: [message("m4", ["uplatnica-2.pdf"])], truncated: false, missingLabels: [],
    }, calls) });
    expect(calls.skip).toEqual(new Set(["m1"]));
    expect(second.bills[0]).toMatchObject({ status: "linked", recurringId: "HEP", instance: 12 });
    expect((await listInboxBills(db)).length).toBe(2);
  });

  it("keeps the start of a scan that was cut short", async () => {
    await scanGmailBills(db, "x.db", ["Režije"], { deps: fakes({ messages: [], truncated: true, missingLabels: [] }) });
    expect(await getSetting(db, LAST_SCAN_KEY)).toBeNull();
  });

  it("looks further back on request, skipping stored mails", async () => {
    const now = new Date("2026-12-19T10:00:00Z");
    await scanGmailBills(db, "x.db", ["Režije"], { deps: fakes({ messages: [message("m1", ["uplatnica.pdf"])], truncated: false, missingLabels: [] }), now });
    const calls: { after?: Date; skip?: Set<string> } = {};
    await scanGmailBills(db, "x.db", ["Režije"], { days: 30, now, deps: fakes({ messages: [], truncated: false, missingLabels: [] }, calls) });
    expect(calls.after).toEqual(new Date("2026-11-19T10:00:00Z"));
    expect(calls.skip).toEqual(new Set(["m1"]));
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
    const read = fakes({ messages: [], truncated: false, missingLabels: [] }).readPdf;
    const s = await importBillPdfs(db, [pdf("uplatnica.pdf", "a1"), pdf("uvjeti.pdf", "b2"), pdf("broken.pdf", "c3")], read);
    expect(s.bills.map((b) => [b.source, b.messageId, b.amount, b.filePath])).toEqual([["file", null, 4648, "bills/2026/file-a1-uplatnica.pdf"]]);
    expect([s.notBills, s.failed.map((f) => f.file)]).toEqual([1, ["broken.pdf"]]);
    // The same PDF again is not added twice.
    const again = await importBillPdfs(db, [pdf("uplatnica.pdf", "a1")], read);
    expect([again.bills.length, again.duplicates]).toEqual([0, 1]);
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
