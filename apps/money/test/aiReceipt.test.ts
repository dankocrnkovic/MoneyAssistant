import { afterEach, describe, expect, it, vi } from "vitest";
import { parseHub3, type FiscalQr } from "@money/core";
import type { CategoryOption } from "@money/db";
import type { SyncStore } from "@money/db";
import { aiAsk, aiErrorText, AiFailure, syncAiKeys } from "../src/ai.ts";
import { loadSettings, saveSettings } from "../src/settings.ts";
import { askAi, readReceiptWithAi } from "../src/bills/aiReceipt.ts";
import type { ReceiptPhoto } from "../src/bills/receipt.ts";
import { setLang } from "../src/i18n/index.ts";

const bytes = new Uint8Array([1]);
const category = (id: string, path: string): CategoryOption => ({ id, path, name: path, kind: "expense", depth: 1 });
const categories = [category("food", "Hrana"), category("home", "Dom")];
const photo = (over: Partial<ReceiptPhoto> = {}) => ({ qr: null, text: "TRGOVINA PRIMJER\nUKUPNO 10,00\n21.12.2026 17:05", ocr: true, ocrFailed: false, ...over }) as ReceiptPhoto;
const local = (over: Partial<ReceiptPhoto> = {}) => async () => photo(over);
const reply = (over: Record<string, unknown> = {}) => JSON.stringify({
  is_receipt: true, merchant: "Primjer", oib: null, payee: "p1", date: "2026-12-21", time: null, receipt_number: null, payment: null, total: 10,
  items: [{ name: "Kruh", amount: 4, category: "c1" }, { name: "Sapun", amount: 6, category: "c2" }], note: "kruh i sapun", ...over,
});
const use = { model: "claude-haiku-5-5", effort: "low" } as const;
/** The AI with a made-up provider answer. */
const ai = (answer: () => Promise<string>) => () => askAi("anthropic", use, bytes, categories, [{ id: "shop", name: "Primjer" }], answer, async () => "QUJD");

describe("readReceiptWithAi", () => {
  it("does not ask when AI is off", async () => {
    const r = await readReceiptWithAi(bytes, null, local());
    expect(r).toMatchObject({ ai: null, aiError: null, fields: { total: 1000, date: "2026-12-21" } });
  });

  it("sends the photo and names, and splits by the answer's categories", async () => {
    const ask = vi.fn(async (..._: Parameters<typeof aiAsk>) => reply());
    const r = await readReceiptWithAi(bytes, () => askAi("anthropic", use, bytes, categories, [{ id: "shop", name: "Primjer" }], ask, async () => "QUJD"), local());
    expect(ask).toHaveBeenCalledOnce();
    const [provider, choice, question, image] = ask.mock.calls[0];
    expect([provider, choice, image]).toEqual(["anthropic", use, "QUJD"]);
    expect(question.text).toContain("c2 Dom");
    expect(r.ai?.receipt).toMatchObject({ payeeId: "shop", note: "kruh i sapun" });
    expect(r.ai?.lines.lines.map((l) => [l.categoryId, l.amount])).toEqual([["home", 600], ["food", 400]]);
    expect(r.ai).toMatchObject({ localTotal: null, localDate: null });
  });

  it("splits the QR code's amount when it differs", async () => {
    const qr: FiscalQr = { jir: "j", zki: null, date: "2026-12-21", time: "17:05", amount: 1050 };
    const r = await readReceiptWithAi(bytes, ai(async () => reply()), local({ qr }));
    expect(r.fields).toMatchObject({ total: 1050, conflicts: ["total"] });
    expect(r.ai?.lines.lines.reduce((s, l) => s + l.amount, 0)).toBe(1050);
    expect(r.ai?.lines.difference).toBe(50);
  });

  it("takes the payee and amount from a payment slip, with or without the AI", async () => {
    const slip = parseHub3(["HRVHUB30", "EUR", "000000000004250", "", "", "", "PRIMJER ZAVOD ZA OSIGURAN", "", "", "HR1210010051863000160", "HR63", "1-2", "", "Premija"].join("\n"));
    // The letter above the slip has other sums and dates.
    const letter = local({ slip, text: "OPOMENA\nDatum: 10.12.2026.\nUKUPNO 310,40" });
    const device = await readReceiptWithAi(bytes, null, letter);
    expect(device.fields).toMatchObject({ merchant: "PRIMJER ZAVOD ZA OSIGURAN", total: 4250, date: null, slip: { description: "Premija" } });
    const answer = reply({ merchant: "Primjer zavod za osiguranje", total: 310.40, date: "2026-12-10", items: [{ name: "Premija", amount: 42.50, category: "c2" }] });
    const both = await readReceiptWithAi(bytes, ai(async () => answer), letter);
    expect(both.fields).toMatchObject({ merchant: "Primjer zavod za osiguranje", total: 4250, date: null });
    expect(both.ai).toMatchObject({ localTotal: null, localDate: null, lines: { lines: [{ categoryId: "home", amount: 4250 }] } });
  });

  it("tells when the device read another amount and there is no QR code", async () => {
    const r = await readReceiptWithAi(bytes, ai(async () => reply({ total: 11 })), local());
    expect(r.fields.total).toBe(1100);
    expect(r.ai?.localTotal).toBe(1000);
  });

  it.each(["offline", "timeout", "key", "quota", "rate", "server", "no_key", "refused", "incomplete"])(
    "goes on with the device's reading when the AI fails: %s", async (kind) => {
      const r = await readReceiptWithAi(bytes, ai(() => Promise.reject(new AiFailure(kind))), local());
      expect(r).toMatchObject({ ai: null, fields: { total: 1000 }, aiError: { kind } });
    });

  it.each([["response", "Sorry, no JSON"], ["not_receipt", reply({ is_receipt: false })]])(
    "and when its answer cannot be used: %s", async (kind, answer) => {
      const r = await readReceiptWithAi(bytes, ai(async () => answer), local());
      expect(r).toMatchObject({ ai: null, fields: { total: 1000 }, aiError: { kind } });
    });

  it("goes on without the AI when the user no longer waits", async () => {
    const never = () => new Promise<never>(() => undefined);
    const r = await readReceiptWithAi(bytes, never, local(), Promise.resolve(null));
    expect(r).toMatchObject({ ai: null, aiError: null, fields: { total: 1000 } });
  });

  it("sends nothing when the photo cannot be prepared", async () => {
    const ask = vi.fn();
    await expect(askAi("anthropic", use, bytes, categories, [], ask, () => Promise.reject(new Error("decode")))).rejects.toMatchObject({ kind: "image" });
    expect(ask).not.toHaveBeenCalled();
  });

  it("uses the AI alone when the device cannot read the photo, and fails only when neither can", async () => {
    const broken = () => Promise.reject(new Error("OCR"));
    const r = await readReceiptWithAi(bytes, ai(async () => reply()), broken);
    expect(r).toMatchObject({ photo: null, fields: { total: 1000 } });
    await expect(readReceiptWithAi(bytes, ai(() => Promise.reject(new AiFailure("offline"))), broken)).rejects.toThrow("OCR");
  });
});

describe("AI errors", () => {
  afterEach(() => setLang("en"));

  it("have a text of their own for every kind, with the code", () => {
    setLang("hr");
    expect(aiErrorText(new AiFailure("quota", "HTTP 429, credit_balance_exhausted")))
      .toBe("Na računu kod AI pružatelja nema kredita ili je dosegnuto ograničenje potrošnje. (HTTP 429, credit_balance_exhausted)");
    expect(aiErrorText(new Error("sk-secret"))).toBe("AI je vratio neispravan odgovor.");
  });
});

describe("a key deleted on another device", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([["anthropic", true], ["openai", false]])("turns AI off only when it is the key in use: %s", async (aiProvider, stays) => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) });
    vi.stubGlobal("fetch", async (_: string, init: { body: string }) => {
      const { command, provider } = JSON.parse(init.body) as { command: string; provider?: string };
      return Response.json(command === "ai_providers"
        ? [{ id: "openai", name: "OpenAI", hasKey: true }, { id: "anthropic", name: "Anthropic", hasKey: true }]
        : { write: null, changed: provider === "openai", hasKey: provider !== "openai" });
    });
    saveSettings({ aiReceipts: true, aiProvider });
    await syncAiKeys({ readText: async () => null } as unknown as SyncStore, "folder");
    expect(loadSettings().aiReceipts).toBe(stays);
  });
});
