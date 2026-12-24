import { beforeEach, describe, expect, it, vi } from "vitest";
import { DURABLE_KEYS } from "../src/prefs.ts";
import { loadOutlookSettings, OUTLOOK, saveOutlookSettings, withAccount } from "../src/outlook.ts";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => false }));

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  invoke.mockReset();
});

const folder = (id: string, scanned?: boolean) => ({ id, name: `Inbox / ${id}`, ...(scanned && { scanned }) });

describe("Outlook.com settings", () => {
  it("survive a damaged store", () => {
    expect(loadOutlookSettings()).toEqual({ account: null, folders: [] });
    localStorage.setItem("money.outlook", '{"account":1,"folders":[null,{"id":"a"},{"id":"b","name":"B"}]}');
    expect(loadOutlookSettings()).toEqual({ account: null, folders: [{ id: "b", name: "B" }] });
    localStorage.setItem("money.outlook", "{");
    expect(loadOutlookSettings()).toEqual({ account: null, folders: [] });
    expect(DURABLE_KEYS).toContain("money.outlook");
  });

  it("keep the folders only for the same account", () => {
    const s = { account: "ana@outlook.com", folders: [folder("a", true)] };
    expect(withAccount(s, "Ana@Outlook.com")).toBe(s);
    expect(withAccount(s, "iva@hotmail.com")).toEqual({ account: "iva@hotmail.com", folders: [] });
  });
});

describe("Outlook.com scan", () => {
  it("looks further back until a new folder is read", async () => {
    saveOutlookSettings({ account: "ana@outlook.com", folders: [folder("a", true), folder("b")] });
    const scan = OUTLOOK.start();
    expect(scan.fromStart).toBe(true);
    await scan.read(new Date("2026-12-01T00:00:00Z"), "x.db", new Set(["outlook:m1"]));
    expect(invoke).toHaveBeenCalledWith("outlook_scan", {
      folders: [{ id: "a", name: "Inbox / a" }, { id: "b", name: "Inbox / b" }], after: "2026-12-01T00:00:00.000Z", dbPath: "x.db", skip: ["outlook:m1"],
    });
    // A folder added during the scan was not read by it.
    saveOutlookSettings({ account: "ana@outlook.com", folders: [folder("b"), folder("c")] });
    scan.done();
    expect(loadOutlookSettings().folders).toEqual([folder("b", true), folder("c")]);
  });

  it("does not mark folders of another account", () => {
    saveOutlookSettings({ account: "ana@outlook.com", folders: [folder("a")] });
    const scan = OUTLOOK.start();
    saveOutlookSettings({ account: "iva@hotmail.com", folders: [folder("a")] });
    scan.done();
    expect(OUTLOOK.start().fromStart).toBe(true);
  });
});
