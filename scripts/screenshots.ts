/**
 * Screenshots for the README, taken from the demo database in a headless Edge (or Chrome):
 *   pnpm demo:db                      # made-up data in data/demo.db
 *   pnpm --filter money dev:demo      # the UI on that database, http://localhost:1440
 *   pnpm screenshots                  # writes docs/screenshots/*.png
 * Talks to the browser over the DevTools protocol, so it needs no extra packages.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL = process.env.MONEY_URL ?? "http://localhost:1440/";
const OUT = "docs/screenshots";
const WIDTH = 1440, HEIGHT = 900, PORT = 9333;
const BROWSERS = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
];
const exe = BROWSERS.find(existsSync);
if (!exe) throw new Error("Edge or Chrome not found.");

const profile = mkdtempSync(join(tmpdir(), "money-shots-"));
const browser = spawn(exe, [
  "--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, `--window-size=${WIDTH},${HEIGHT}`,
  "--hide-scrollbars", "--force-device-scale-factor=1", "--no-first-run", "--no-default-browser-check", "about:blank",
], { stdio: "ignore" });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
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
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }) as { result: { value?: unknown }; exceptionDetails?: { text: string } };
  if (r.exceptionDetails) throw new Error(`${expression}: ${r.exceptionDetails.text}`);
  return r.result.value;
}
/** Clicks the first element matching `selector` whose text contains `text`. */
const click = (selector: string, text = "") => run(`(() => {
  const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.textContent.includes(${JSON.stringify(text)}));
  if (!el) throw new Error("not found: ${selector} ${text}");
  el.click();
})()`);

async function shot(name: string) {
  await sleep(1500);
  const { data } = await send("Page.captureScreenshot", { format: "png" }) as { data: string };
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`${OUT}/${name}.png`);
}

try {
  mkdirSync(OUT, { recursive: true });
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await send("Page.navigate", { url: URL });
  await sleep(1500);
  // English interface, the sidebar open, private mode off.
  await run(`localStorage.setItem("money.lang", "en"); localStorage.setItem("money.sidebar", "open");
    const s = JSON.parse(localStorage.getItem("money.settings") ?? "{}"); s.privateMode = false;
    localStorage.setItem("money.settings", JSON.stringify(s)); location.reload();`).catch(() => {});
  await sleep(2500);

  await shot("home");
  await click(".nav-item", "Checking");
  await shot("register");
  await click(".nav-item", "Upcoming");
  await shot("upcoming");
  await click(".nav-item", "Bills");
  await shot("bills");
  // The bill's payment barcode, ready to scan with a banking app.
  await run(`(() => {
    const row = [...document.querySelectorAll("div")].filter((d) => d.children.length > 3 && d.textContent.includes("City Power") && d.textContent.includes("Enter")).at(-1);
    [...row.querySelectorAll("button")].find((b) => b.textContent.trim() === "Enter").click();
  })()`);
  await shot("bill-barcode");
  await run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await sleep(300);
  await click(".nav-item", "Cash flow");
  await shot("cash-flow");
  await click(".nav-item", "Budget");
  await shot("budget");
  await click(".nav-item", "Analytics");
  await shot("analytics");
  await click(".nav-item", "Portfolio");
  await shot("portfolio");
  await click(".nav-item", "Home");
  await sleep(500);
  await click("button", "Add expense");
  await shot("add-expense");
  await run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await sleep(300);
  await run(`document.documentElement.classList.add("private")`);
  await shot("private-mode");
} finally {
  ws.close();
  browser.kill();
  await sleep(500);
  rmSync(profile, { recursive: true, force: true });
}
