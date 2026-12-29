/**
 * Dev-only Vite plugin: exposes a local SQLite file over HTTP so the UI can run in a normal
 * browser (without the Tauri shell) during development. Served on the Vite dev server only,
 * and only to the app's own page on this computer (guard.ts). Never part of a build.
 */
import { DatabaseSync } from "node:sqlite";
import type { Plugin } from "vite";
import { allowed } from "./guard.ts";

export function devDbServer(dbPath: string): Plugin {
  let db: DatabaseSync | null = null;
  const open = () => {
    if (!db) {
      db = new DatabaseSync(dbPath);
      db.exec("PRAGMA foreign_keys = ON");
    }
    return db;
  };
  return {
    name: "money-dev-db",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__dev_db", (req, res) => {
        if (!allowed(req, res)) return;
        let body = "";
        req.on("data", (c) => (body += c));
        req.on("end", () => {
          try {
            const { op, sql, params } = JSON.parse(body) as { op: "select" | "execute" | "batch"; sql: string; params: unknown[] };
            const db = open();
            let result: unknown = null;
            if (op === "batch") {
              const stmts = params as { sql: string; params?: never[] }[];
              db.exec("BEGIN");
              try {
                for (const s of stmts) db.prepare(s.sql).run(...(s.params ?? []));
                db.exec("COMMIT");
              } catch (e) {
                db.exec("ROLLBACK");
                throw e;
              }
            } else {
              const stmt = db.prepare(sql);
              result = op === "select" ? stmt.all(...(params as never[])) : (stmt.run(...(params as never[])), null);
            }
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify(result));
          } catch (e) {
            res.statusCode = 500;
            res.end(String(e));
          }
        });
      });
    },
  };
}
