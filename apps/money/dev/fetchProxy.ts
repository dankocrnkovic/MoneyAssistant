/**
 * Dev-only Vite plugin: lets the browser-only dev mode fetch price quotes and exchange rates
 * (the browser cannot call these services directly because of CORS). Same host allowlist as
 * the Tauri command in src-tauri/src/quotes.rs. Never part of a build.
 */
import type { Plugin } from "vite";
import { allowed } from "./guard.ts";

const ALLOWED_HOSTS = ["query1.finance.yahoo.com", "query2.finance.yahoo.com", "www.ecb.europa.eu"];

export function devFetchProxy(): Plugin {
  return {
    name: "money-dev-fetch",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__dev_fetch", async (req, res) => {
        if (!allowed(req, res)) return;
        try {
          const url = new URL(new URL(req.url ?? "", "http://localhost").searchParams.get("url") ?? "");
          if (url.protocol !== "https:" || !ALLOWED_HOSTS.includes(url.hostname)) {
            res.statusCode = 403;
            res.end(`Adresa nije dopuštena: ${url.hostname}`);
            return;
          }
          const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (Money Assistant desktop)" }, signal: AbortSignal.timeout(15000) });
          res.statusCode = r.status;
          res.end(await r.text());
        } catch (e) {
          res.statusCode = 502;
          res.end(String(e));
        }
      });
    },
  };
}
