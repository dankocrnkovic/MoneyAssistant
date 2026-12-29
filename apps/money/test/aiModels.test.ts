import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  builtInModels, knownModels, modelsAreOld, NO_CHOICE, offeredModels, parseChoice, receiptCost, rememberModels, resolveChoice, usableModels,
} from "../src/aiModels.ts";

const TODAY = "2026-12-29";
const yes = { supported: true };
const no = { supported: false };
const claude = (id: string, line: string | null, created: string, over: Record<string, unknown> = {}, can: Record<string, unknown> = {}) => ({
  id, display_name: id.toUpperCase(), line, created_at: `${created}T00:00:00Z`, lifecycle: "active", retires_at: null,
  capabilities: {
    image_input: yes, structured_outputs: yes, effort: { supported: true, low: yes, medium: yes, high: yes, xhigh: null, max: yes },
    thinking: { types: { disabled: no } }, ...can,
  }, ...over,
});
const gpt = (id: string, shutdown_date: string | null = null) => ({ id, object: "model", created: 1, owned_by: "system", shutdown_date });
const ids = (provider: string, list: unknown, chosen: string | null = null) =>
  offeredModels(provider, usableModels(provider, list, TODAY), chosen).map((m) => m.id);

describe("Anthropic's list", () => {
  it("offers the newest of each line, from the cheapest", () => {
    expect(ids("anthropic", [
      claude("claude-opus-5-6", "opus", "2026-12-10"), claude("claude-opus-5-5", "opus", "2026-09-01"), claude("claude-nova-1", "nova", "2026-12-20"),
      claude("claude-haiku-5-5", "haiku", "2026-10-07"), claude("claude-haiku-6", "haiku", "2027-01-07"),
    ])).toEqual(["claude-haiku-6", "claude-opus-5-6", "claude-nova-1"]);
  });

  it("leaves out what cannot read a receipt, or is not for everyone", () => {
    expect(ids("anthropic", [
      claude("a", "a", "2026-01-01", {}, { image_input: no }), claude("b", "b", "2026-01-01", {}, { structured_outputs: no }),
      claude("c", "c", "2026-01-01", {}, { effort: no }), claude("d", "d", "2026-01-01", { capabilities: null }),
      claude("e", "mythos", "2026-01-01"), claude("f", null, "2026-01-01"), claude("g", "g", "2026-01-01", { lifecycle: "retired" }),
      claude("Bad Id", "h", "2026-01-01"), null, "text",
    ])).toEqual([]);
  });

  it("keeps an older or retiring model only for who chose it", () => {
    const list = [
      claude("claude-opus-5-6", "opus", "2026-12-10"), claude("claude-opus-4-5", "opus", "2025-11-01", { lifecycle: "deprecated", retires_at: "2027-01-22T00:00:00Z" }),
    ];
    expect(ids("anthropic", list)).toEqual(["claude-opus-5-6"]);
    expect(ids("anthropic", list, "claude-opus-4-5")).toEqual(["claude-opus-5-6", "claude-opus-4-5"]);
    expect(usableModels("anthropic", list, TODAY)[1].ends).toBe("2027-01-22");
  });

  it("knows how much each can think", () => {
    const [off, on] = usableModels("anthropic", [
      claude("x", "x", "2026-01-01", {}, { thinking: { types: { disabled: yes } } }), claude("y", "y", "2026-01-01"),
    ], TODAY);
    expect(off.efforts).toEqual(["none", "low", "medium", "high"]);
    expect(on.efforts).toEqual(["low", "medium", "high"]);
  });
});

describe("OpenAI's list", () => {
  it("offers the newest text model of each line, also one this version does not know", () => {
    expect(ids("openai", [
      "gpt-6.3-astra", "gpt-6.2-astra", "gpt-6-luna", "gpt-6.9-sol", "gpt-6.10-sol", "gpt-7-nova", "gpt-6.2-cyber", "gpt-image-2.6-flare", "gpt-realtime-2.1",
      "gpt-6-luna-2026-05-18", "gpt-5.6-luna", "gpt-4o", "text-embedding-3-small",
    ].map((id) => gpt(id)))).toEqual(["gpt-6-luna", "gpt-6.10-sol", "gpt-6.3-astra", "gpt-7-nova"]);
  });

  it("leaves out what is turned off", () => {
    expect(ids("openai", [gpt("gpt-6-luna", "2026-12-01"), gpt("gpt-6-terra", "2027-06-01"), gpt("gpt-6.1-terra")], "gpt-6-terra"))
      .toEqual(["gpt-6.1-terra", "gpt-6-terra"]);
  });

  it("takes a new model like the others of its line", () => {
    const [luna, sol] = usableModels("openai", [gpt("gpt-7-luna"), gpt("gpt-7-sol")], TODAY);
    expect(luna).toMatchObject({ name: "GPT-7 Luna", efforts: ["none", "low", "medium", "high"] });
    expect(sol.efforts).toEqual(["low", "medium", "high"]);
  });
});

describe("the choice", () => {
  it("is the recommendation until the user chooses", () => {
    expect(resolveChoice("openai", NO_CHOICE, builtInModels("openai"))).toEqual({ model: "gpt-6-luna", effort: "none" });
    expect(resolveChoice("anthropic", NO_CHOICE, builtInModels("anthropic"))).toEqual({ model: "claude-haiku-5-5", effort: "low" });
  });

  it("never asks a model for an effort it does not have", () => {
    const models = builtInModels("openai");
    expect(resolveChoice("openai", { model: "gpt-6.2-sol", effort: "none" }, models)).toEqual({ model: "gpt-6.2-sol", effort: "low" });
    expect(resolveChoice("openai", { model: "gpt-6.2-sol", effort: "high" }, models)).toEqual({ model: "gpt-6.2-sol", effort: "high" });
    // Chosen on another device, unknown here.
    expect(resolveChoice("openai", { model: "gpt-9-nova", effort: "none" }, models)).toEqual({ model: "gpt-9-nova", effort: "low" });
  });

  it("reads only what it can use from the database", () => {
    expect(parseChoice('{"model":"claude-opus-5-6","effort":"high"}')).toEqual({ model: "claude-opus-5-6", effort: "high" });
    for (const bad of [null, "", "x", "[]", "5", '{"model":"../x","effort":"max"}']) expect(parseChoice(bad)).toEqual(NO_CHOICE);
  });

  it("has a price for every model built in, higher with more thinking", () => {
    for (const p of ["openai", "anthropic"]) {
      for (const { id, efforts } of builtInModels(p)) {
        const costs = efforts.map((effort) => receiptCost(p, { model: id, effort })!);
        expect(costs.every((c, i) => c > (costs[i - 1] ?? 0))).toBe(true);
      }
    }
    expect(receiptCost("openai", { model: "gpt-6-luna", effort: "none" })).toBeCloseTo(0.0013, 4);
    expect(receiptCost("openai", { model: "gpt-7-luna", effort: "none" })).toBeNull();
  });
});

describe("the list on this device", () => {
  const stored = new Map<string, string>();
  beforeEach(() => vi.stubGlobal("localStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) }));
  afterEach(() => {
    stored.clear();
    vi.unstubAllGlobals();
  });

  it("is the built-in one until the provider's was read, and stays when a new one is empty", () => {
    expect(knownModels("anthropic")).toEqual(builtInModels("anthropic"));
    expect(modelsAreOld("anthropic")).toBe(true);
    const read = usableModels("anthropic", [claude("claude-haiku-6", "haiku", "2027-01-01")], TODAY);
    rememberModels("anthropic", read);
    rememberModels("anthropic", []);
    expect(knownModels("anthropic")).toEqual(read);
    expect([modelsAreOld("anthropic"), modelsAreOld("openai")]).toEqual([false, true]);
    stored.set("money.aiModels", "damaged");
    expect(knownModels("anthropic")).toEqual(builtInModels("anthropic"));
  });
});
