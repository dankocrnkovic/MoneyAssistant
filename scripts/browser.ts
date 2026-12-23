/**
 * A headless Edge (or Chrome) for the screenshot scripts, driven over the DevTools protocol, so it
 * needs no extra packages.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** The UI on the demo database (`pnpm --filter money dev:demo`). */
export const DEMO_URL = process.env.MONEY_URL ?? "http://localhost:1440/";

const PORT = 9333;
const BROWSERS = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
];

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Clip { x: number; y: number; width: number; height: number }

export async function openBrowser(width: number, height: number) {
  const exe = BROWSERS.find(existsSync);
  if (!exe) throw new Error("Edge or Chrome not found.");
  const profile = mkdtempSync(join(tmpdir(), "money-shots-"));
  const browser = spawn(exe, [
    "--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, `--window-size=${width},${height}`,
    "--hide-scrollbars", "--force-device-scale-factor=1", "--no-first-run", "--no-default-browser-check", "about:blank",
  ], { stdio: "ignore" });

  async function pageSocket(): Promise<string> {
    for (let i = 0; i < 50; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json() as { type: string; webSocketDebuggerUrl: string }[];
        const page = list.find((t) => t.type === "page");
        if (page) return page.webSocketDebuggerUrl;
      } catch { /* not up yet */ }
      await sleep(200);
    }
    throw new Error("The browser did not start.");
  }

  const ws = new WebSocket(await pageSocket());
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let nextId = 1;
  const pending = new Map<number, (v: { result?: Record<string, unknown>; error?: { message: string } }) => void>();
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(String(e.data));
    if (msg.id) pending.get(msg.id)?.(msg);
  });
  async function send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = nextId++;
    ws.send(JSON.stringify({ id, method, params }));
    const msg = await new Promise<{ result?: Record<string, unknown>; error?: { message: string } }>((r) => pending.set(id, r));
    if (msg.error) throw new Error(`${method}: ${msg.error.message}`);
    return msg.result ?? {};
  }
  async function run(expression: string): Promise<unknown> {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }) as {
      result: { value?: unknown }; exceptionDetails?: { text: string; exception?: { description?: string } };
    };
    if (r.exceptionDetails) throw new Error(`${expression}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  }
  /** Clicks the first element matching `selector` whose text contains `text`. */
  const click = (selector: string, text = "") => run(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.includes(${JSON.stringify(text)}));
    if (!el) throw new Error("not found: ${selector} ${text}");
    el.click();
  })()`);
  /** Writes the page, or a part of it, to a PNG file. */
  async function capture(file: string, clip?: Clip) {
    const { data } = await send("Page.captureScreenshot", { format: "png", ...(clip && { clip: { ...clip, scale: 1 } }) }) as { data: string };
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, Buffer.from(data, "base64"));
    console.log(file);
  }
  async function close() {
    ws.close();
    browser.kill();
    await sleep(500);
    rmSync(profile, { recursive: true, force: true });
  }
  await send("Page.enable");
  return { send, run, click, capture, close };
}
