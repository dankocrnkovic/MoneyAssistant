import { beforeEach, describe, expect, it, vi } from "vitest";
import { DURABLE_KEYS } from "../src/prefs.ts";
import { loadOutlookFolders, outlookSource, saveOutlookFolders } from "../src/outlook.ts";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => false }));

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  invoke.mockReset();
});

const folder = (id: string, scanned?: boolean) => ({ id, name: `Inbox / ${id}`, ...(scanned && { scanned }) });

const ana = { id: "outlook", email: "ana@outlook.com" };
const iva = { id: "outlook-2", email: "iva@hotmail.com" };

describe("Outlook.com settings", () => {
  it("survive a damaged store", () => {
    expect(loadOutlookFolders(ana)).toEqual([]);
    localStorage.setItem("money.outlook", '{"accounts":[null,{"email":1},{"email":"ana@outlook.com","folders":[null,{"id":"a"},{"id":"b","name":"B"}]}]}');
    expect(loadOutlookFolders(ana)).toEqual([{ id: "b", name: "B" }]);
    localStorage.setItem("money.outlook", "{");
    expect(loadOutlookFolders(ana)).toEqual([]);
    expect(DURABLE_KEYS).toContain("money.outlook");
  });

  it("the account from a version with only one keeps its folders and its last scan", () => {
    localStorage.setItem("money.outlook", JSON.stringify({ account: "Ana@Outlook.com", folders: [folder("a", true)] }));
    expect(loadOutlookFolders(ana)).toEqual([folder("a", true)]);
    expect(loadOutlookFolders(iva)).toEqual([]);
    saveOutlookFolders(iva, [folder("c")]);
    expect(outlookSource(ana)).toMatchObject({ id: "outlook", lastScanKey: "outlook.lastScan" });
    expect(outlookSource(iva)).toMatchObject({ id: "outlook:iva@hotmail.com", lastScanKey: "outlook.lastScan:iva@hotmail.com" });
    // Another account in the same place starts without folders.
    expect(loadOutlookFolders({ id: "outlook", email: "luka@live.com" })).toEqual([]);
  });
});

describe("Outlook.com scan", () => {
  it("looks further back until a new folder is read", async () => {
    saveOutlookFolders(iva, [folder("a", true), folder("b")]);
    saveOutlookFolders(ana, [folder("b")]);
    const scan = outlookSource(iva).start();
    expect(scan.fromStart).toBe(true);
    await scan.read(new Date("2026-12-01T00:00:00Z"), "x.db", new Set(["outlook:m1"]));
    expect(invoke).toHaveBeenCalledWith("outlook_scan", {
      id: "outlook-2", folders: [{ id: "a", name: "Inbox / a" }, { id: "b", name: "Inbox / b" }], after: "2026-12-01T00:00:00.000Z", dbPath: "x.db",
      skip: ["outlook:m1"],
    });
    // A folder added during the scan was not read by it, nor were those of the other account.
    saveOutlookFolders(iva, [folder("b"), folder("c")]);
    scan.done();
    expect(loadOutlookFolders(iva)).toEqual([folder("b", true), folder("c")]);
    expect(loadOutlookFolders(ana)).toEqual([folder("b")]);
  });
});
