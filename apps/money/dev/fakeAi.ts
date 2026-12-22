/**
 * Dev-only Vite plugin: a made-up AI provider for the browser-only dev mode, so the settings and
 * the receipt form can be tried without a key and without sending anything (docs/10-ai-api.md).
 * Same commands and errors as src-tauri/src/ai.rs. The "key" chooses what happens: one that
 * contains "offline", "timeout", "quota", "server"… (an error kind) fails that way, any other
 * works. Never part of a build.
 */
import type { Plugin } from "vite";

const KINDS = ["offline", "timeout", "quota", "rate", "region", "model", "server", "refused", "incomplete", "key"];
let key: string | null = null;

interface Call {
  command: string;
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
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const c = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Call;
        const reply = (body: unknown, status = 200) => {
          res.statusCode = status;
          res.end(JSON.stringify(body));
        };
        const fail = (kind: string) => reply({ kind, code: "dev" }, 400);
        if (c.command === "ai_providers") return reply([{ id: "openai", name: "OpenAI", model: "gpt-6-luna", hasKey: key !== null }]);
        if (c.command === "ai_key_save") {
          if (!c.key || c.key.trim().length < 20) return fail("key_format");
          key = c.key.trim();
          return reply(null);
        }
        if (c.command === "ai_key_delete") {
          key = null;
          return reply(null);
        }
        if (!key) return fail("no_key");
        await new Promise((r) => setTimeout(r, 800));
        const kind = KINDS.find((k) => key!.includes(`-${k}-`));
        if (kind) return fail(kind);
        return reply(c.command === "ai_ask" ? answer(c.request!.text) : null);
      });
    },
  };
}
