import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { editLabel, findLabels, gmailSource, loadGmailLabels, saveGmailLabels, wholeLabels } from "../src/gmail.ts";
import { setLang, tError } from "../src/i18n/index.ts";

describe("Gmail labels in settings", () => {
  it("adds a trimmed label", () => {
    expect(editLabel(["Režije"], "  Računi ")).toEqual(["Režije", "Računi"]);
  });

  it("renames in place and allows changing only the case", () => {
    expect(editLabel(["Režije", "Računi"], "Komunalije", 1)).toEqual(["Režije", "Komunalije"]);
    expect(editLabel(["Režije"], "REŽIJE", 0)).toEqual(["REŽIJE"]);
  });

  it("refuses empty names and duplicates", () => {
    expect(editLabel([], "   ")).toEqual({ error: "Upiši naziv oznake." });
    expect(editLabel(["Režije"], "režije")).toEqual({ error: "Ta oznaka je već na popisu." });
    expect(editLabel(["Režije", "Računi"], "računi", 0)).toEqual({ error: "Ta oznaka je već na popisu." });
  });
});

describe("Gmail labels under other labels", () => {
  const gmail = ["Dom", "Dom/Struja i plin", "Dom/Struja i plin/Računi", "Posao/Putovanja", "Obitelj/Putovanja", "Vrt", "Dom/Vrt"];

  it("finds a label by the last part of its name", () => {
    expect(findLabels(" računi ", gmail)).toEqual(["Dom/Struja i plin/Računi"]);
    expect(findLabels("Struja i plin/Računi", gmail)).toEqual(["Dom/Struja i plin/Računi"]);
    expect(findLabels("Putovanja", gmail)).toEqual(["Posao/Putovanja", "Obitelj/Putovanja"]);
  });

  it("prefers the label with exactly that name and does not guess", () => {
    expect(findLabels("vrt", gmail)).toEqual(["Vrt"]);
    expect(findLabels("uni", gmail)).toEqual([]);
    expect(findLabels("", gmail)).toEqual([]);
  });

  it("completes the names chosen before, once each", () => {
    expect(wholeLabels(["Računi", "vrt", "Putovanja", "Nema je"], gmail)).toEqual(["Dom/Struja i plin/Računi", "vrt", "Putovanja", "Nema je"]);
    expect(wholeLabels(["Dom/Struja i plin/Računi", "Računi"], gmail)).toEqual(["Dom/Struja i plin/Računi"]);
  });
});

describe("Labels of several Gmail accounts", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  });
  const ana = { id: "gmail", email: "ana@example.com" };
  const iva = { id: "gmail-2", email: "Iva@example.com" };

  it("the account from a version with only one keeps its labels and its last scan", () => {
    localStorage.setItem("money.gmail", '{"labels":["Režije",1]}');
    expect(loadGmailLabels(ana)).toEqual(["Režije"]);
    expect(loadGmailLabels(iva)).toEqual([]);
    expect(gmailSource(ana)).toMatchObject({ id: "gmail", lastScanKey: "gmail.lastScan" });
    saveGmailLabels(iva, ["Računi"]);
    saveGmailLabels(ana, ["Režije", "Porez"]);
    expect(gmailSource(ana).lastScanKey).toBe("gmail.lastScan");
    expect(gmailSource(iva)).toMatchObject({ id: "gmail:iva@example.com", name: "Iva@example.com", lastScanKey: "gmail.lastScan:iva@example.com" });
    expect([loadGmailLabels(ana), loadGmailLabels(iva)]).toEqual([["Režije", "Porez"], ["Računi"]]);
  });

  it("belong to the address, not to its place", () => {
    saveGmailLabels(ana, ["Režije"]);
    expect(loadGmailLabels({ id: "gmail", email: "luka@example.com" })).toEqual([]);
    expect(loadGmailLabels({ id: "gmail-3", email: "ANA@example.com" })).toEqual(["Režije"]);
  });

  it("survive a damaged store", () => {
    for (const bad of ["{", "null", '{"accounts":[null,{"email":3}]}', '{"labels":5}']) {
      localStorage.setItem("money.gmail", bad);
      expect(loadGmailLabels(ana)).toEqual([]);
    }
  });
});

describe("Mail messages in English", () => {
  it("covers what the sign-in says on every system", () => {
    setLang("en");
    const read = (f: string) => readFileSync(resolve(import.meta.dirname, "../src-tauri", f), "utf-8");
    const errors = [
      ...read("src/gmail.rs").split("#[cfg(test)]")[0].matchAll(/(?:Err\(|ok_or\(|unwrap_or_else\(\|\| |RECONNECT: &str = |NO_ACCESS: &str = |=> |format!\()"([^"]*[ :][^"]*)"/g),
      ...read("src/google_scopes.rs").split("#[cfg(test)]")[0].matchAll(/(?:MIXED: &str = |format!\()"([^"]*)"/g),
      ...read("gen/android/app/src/main/java/hr/money/app/GmailPlugin.kt").matchAll(/(?:reject\(|-> |EXPIRED = )"([^"]*)"/g),
    ].map((m) => m[1].replace(/\$?\{[^}]*\}/g, "X")).filter((e) => !/^(HTTP|http|Gmail: HTTP|has:attachment)/.test(e));
    expect(errors.length).toBeGreaterThan(12);
    // Rust also gives back codes of Google's, which stay as they are.
    expect(errors.filter((e) => tError(e) === e)).toEqual([]);
  });

  it("translates Rust errors, also with a variable part", () => {
    setLang("en");
    expect(tError("U Gmailu nema oznake „Režije”.")).toBe("Gmail has no label \"Režije\".");
    expect(tError("Google je odbio prijavu (access_denied).")).toBe("Google refused the sign-in (access_denied).");
    expect(tError("Outlook.com nije dostupan: timeout")).toBe("Outlook.com is not reachable: timeout");
    expect(tError("Prijava u Gmail je istekla ili je opozvana. Ponovno poveži Gmail."))
      .toBe("The Gmail sign-in has expired or was revoked. Connect Gmail again.");
  });
});
