/**
 * Dev-only Vite plugin: a made-up AI provider for the browser-only dev mode, so the settings and
 * the receipt form can be tried without a key and without sending anything.
 * Same commands and errors as src-tauri/src/ai.rs. The "key" chooses what happens: one that
 * contains "offline", "timeout", "quota", "server"… (an error kind) fails that way, one with
 * "slow" answers after 20 s, any other works. Never part of a build.
 */
import type { Plugin } from "vite";
import { allowed } from "./guard.ts";

const KINDS = ["offline", "timeout", "quota", "rate", "region", "model", "server", "refused", "incomplete", "request", "key"];
const NAMES: Record<string, string> = { openai: "OpenAI", anthropic: "Anthropic" };
const keys = new Map<string, string>();

/** The lists as the providers give them, with models the app must leave out, and one it does not know. */
const claude = (id: string, name: string, line: string, created: string, off = false, lifecycle = "active") => {
  const yes = { supported: true };
  return {
    type: "model", id, display_name: name, line, created_at: `${created}T00:00:00Z`, lifecycle, deprecated_at: null, retires_at: null,
    capabilities: {
      image_input: yes, structured_outputs: yes, effort: { supported: true, low: yes, medium: yes, high: yes, xhigh: yes, max: yes },
      thinking: { supported: true, types: { adaptive: yes, disabled: { supported: off } } },
    },
  };
};
const gpt = (id: string) => ({ id, object: "model", created: 1_780_000_000, owned_by: "system", shutdown_date: null });
const MODELS: Record<string, unknown[]> = {
  openai: ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-cyber", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.4-luna", "gpt-6-luna", "gpt-image-2.6-flare", "gpt-5.4-mini"].map(gpt),
  anthropic: [
    claude("claude-opus-5-6", "Claude Opus 5.6", "opus", "2026-12-10"), claude("claude-sonnet-5-6", "Claude Sonnet 5.6", "sonnet", "2026-12-10"),
    claude("claude-mythos-5-2", "Claude Mythos 5.2", "mythos", "2026-11-20"), claude("claude-fable-5-2", "Claude Fable 5.2", "fable", "2026-11-20"),
    claude("claude-haiku-5-5", "Claude Haiku 5.5", "haiku", "2026-10-07", true), claude("claude-sonnet-5-5", "Claude Sonnet 5.5", "sonnet", "2026-09-01"),
  ],
};

interface Call {
  command: string;
  provider?: string;
  key?: string;
  request?: { text: string; image: string };
}

/** A shop receipt with groceries, a deposit, household goods and a discount on the whole receipt. */
function answer(text: string): string {
  const code = (...words: string[]) => {
    for (const w of words) {
      const m = new RegExp(`^(c\\d+) .*${w}`, "im").exec(text);
      if (m) return m[1];
    }
    return null;
  };
  const food = code("groceries", "namirnice", "hrana", "food");
  const home = code("household", "kućanstvo", "housing", "dom");
  return JSON.stringify({
    is_receipt: true, merchant: "KONZUM plus d.o.o.", oib: null, payee: /^(p\d+) .*konzum/im.exec(text)?.[1] ?? null,
    date: "2026-12-21", time: "17:05", receipt_number: "1234/0567/1", payment: "card", total: 21.36,
    items: [
      { name: "Kruh polubijeli", amount: 1.89, category: food },
      { name: "Mlijeko 1 l", amount: 2.58, category: food },
      { name: "Sir Gouda", amount: 6.49, category: food },
      { name: "Mineralna voda", amount: 0.99, category: food },
      { name: "Povratna naknada", amount: 0.1, category: food },
      { name: "Deterdžent za rublje", amount: 9.99, category: home },
      { name: "Vrećice", amount: 0.42, category: "c9999" },
      { name: "Popust na račun", amount: -1.1, category: null },
    ],
    note: "namirnice i deterdžent",
  });
}

export function fakeAi(): Plugin {
  return {
    name: "money-dev-ai",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__dev_ai", async (req, res) => {
        if (!allowed(req, res)) return;
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const c = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Call;
        const reply = (body: unknown, status = 200) => {
          res.statusCode = status;
          res.end(JSON.stringify(body));
        };
        const fail = (kind: string) => reply({ kind, code: "dev" }, 400);
        if (c.command === "ai_providers") return reply(Object.entries(NAMES).map(([id, name]) => ({ id, name, hasKey: keys.has(id) })));
        const provider = c.provider ?? "";
        if (c.command === "ai_key_save") {
          if (!c.key || c.key.trim().length < 20) return fail("key_format");
          keys.set(provider, c.key.trim());
          return reply(null);
        }
        if (c.command === "ai_key_delete") {
          keys.delete(provider);
          return reply(null);
        }
        const key = keys.get(provider);
        if (!key) return fail("no_key");
        await new Promise((r) => setTimeout(r, c.command === "ai_ask" && key.includes("-slow-") ? 20_000 : 800));
        const kind = KINDS.find((k) => key.includes(`-${k}-`));
        if (kind) return fail(kind);
        if (c.command === "ai_models") return reply(MODELS[provider]);
        return reply(c.command === "ai_ask" ? answer(c.request!.text) : null);
      });
    },
  };
}
