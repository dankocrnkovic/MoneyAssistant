import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import process from "node:process";
import { devDbServer } from "./dev/dbServer.ts";
import { devFetchProxy } from "./dev/fetchProxy.ts";
import { fakeAi } from "./dev/fakeAi.ts";

const host = process.env.TAURI_DEV_HOST;
// https://vite.dev/config/
export default defineConfig(({ mode }) => {
/**
 * Database used by the browser-only dev mode (`pnpm dev` without Tauri).
 * `vite --mode test` uses a scratch copy (data/money-test.db) so experiments never touch real data;
 * `vite --mode demo` the made-up demo database (data/demo.db, from `pnpm demo:db`).
 */
const devDbPath = resolve(import.meta.dirname,
  mode === "test" ? "../../data/money-test.db" : mode === "demo" ? "../../data/demo.db" : "../../data/money.db");
return {
  plugins: [react(), devDbServer(devDbPath), devFetchProxy(), fakeAi()],
  define: {
    __DEV_DB_PATH__: JSON.stringify(devDbPath),
  },
  // Vite options tailored for Tauri development
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
};
});
