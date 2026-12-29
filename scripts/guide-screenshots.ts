/**
 * Screenshots for the user guides in docs/, taken like the README ones (see screenshots.ts):
 *   pnpm demo:db                      # made-up data in data/demo.db
 *   pnpm --filter money dev:demo      # the UI on that database, http://localhost:1440
 *   pnpm screenshots:guides           # writes docs/screenshots/guides/*.png
 *   pnpm screenshots:guides sync      # only some of them: start, bills, updates, sync, phone
 * Sign-in, mail and sync exist only in the real app. Here a stand-in for its native side answers
 * with a made-up account and an empty cloud folder in memory, so nothing leaves this computer.
 * The sync screens leave their traces in data/demo.db; `pnpm demo:db` makes a fresh one.
 */
import { join } from "node:path";
import { DEMO_URL, openBrowser, sleep, type Clip } from "./browser.ts";

const OUT = "docs/screenshots/guides";
const ACCOUNT = "ana@example.com";
const DB = "C:\\Users\\Ana\\Documents\\Money\\money.db";
const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";

/** What the stand-in answers. */
interface Scene {
  /** Local storage at the start, on top of an English interface; dbPath "" shows the start screen. */
  storage?: Record<string, string>;
  /** The cloud this device is signed in to. */
  cloud?: "onedrive" | "gdrive";
  /** The name of another device that already syncs there. */
  other?: string;
  /** Addresses of the connected accounts. */
  gmail?: string[];
  outlook?: string[];
  phone?: boolean;
}

/** Runs in the page before the app: the parts of Tauri the app calls. */
function standIn(scene: Scene, account: string, db: string) {
  const w = window as unknown as Record<string, unknown>;
  const defaults: Record<string, string> = {
    "money.lang": "en", "money.sidebar": "open", "money.dbPath": db,
    "money.settings": JSON.stringify({ privateMode: false, checkUpdates: true }),
  };
  localStorage.clear();
  for (const [k, v] of Object.entries({ ...defaults, ...scene.storage })) localStorage.setItem(k, v);

  const files = new Map<string, string>();
  if (scene.other) {
    files.set("replicas/00000000000000000000000000000001/info.json", JSON.stringify({
      replica: "00000000000000000000000000000001", name: scene.other, schema: 1, firstSeq: 1, updated: new Date(Date.now() - 4 * 60_000).toISOString(),
    }));
  }
  const list = (rel: string) => {
    const at = rel ? `${rel}/` : "";
    return [...new Set([...files.keys()].filter((f) => f.startsWith(at)).map((f) => f.slice(at.length).split("/")[0]))];
  };
  const dev = async (op: string, sql: string, params: unknown) => {
    const res = await fetch("/__dev_db", { method: "POST", headers: { "X-Money-Dev": "1" }, body: JSON.stringify({ op, sql, params }) });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  };
  type Args = Record<string, never>;
  const accounts = (id: string, emails: string[] = []) => emails.map((email, i) => ({ id: i ? `${id}-${i + 1}` : id, email }));
  const answers: Record<string, (a: Args) => unknown> = {
    db_open: () => ({ state: "open", protection: null }),
    "plugin:sql|select": (a) => dev("select", a.query, a.values),
    "plugin:sql|execute": async (a) => (await dev("execute", a.query, a.values), [0, 0]),
    db_batch: (a) => dev("batch", "", a.statements),
    "plugin:app|version": () => "0.4.0",
    "plugin:path|resolve_directory": () => "/data/user/0/hr.money.app",
    "plugin:path|join": (a) => (a.paths as string[]).join("/"),
    gmail_status: () => ({ accounts: accounts("gmail", scene.gmail), hasClient: true }),
    gmail_labels: () => ["Bills", "Family", "Travel"],
    gmail_scan: () => ({ messages: [], truncated: false, missingFolders: [] }),
    outlook_accounts: () => accounts("outlook", scene.outlook),
    outlook_folders: () => ["Archive", "Inbox", "Inbox / Bills", "Inbox / Travel", "Sent Items"].map((name) => ({ id: name, name })),
    outlook_scan: () => ({ messages: [], truncated: false, missingFolders: [] }),
    gdrive_available: () => true,
    sync_device_name: () => (scene.phone ? "Pixel 8" : "ANA-LAPTOP"),
    sync_temp_path: () => "snapshot.db",
    db_snapshot: () => null,
    files_state: () => [],
    bills_convert: () => 0,
    ai_providers: () => [],
  };
  for (const cloud of ["onedrive", "gdrive"]) {
    Object.assign(answers, {
      [`${cloud}_account`]: () => (scene.cloud === cloud ? account : null),
      [`${cloud}_list`]: (a: Args) => list(a.rel),
      [`${cloud}_read_text`]: (a: Args) => files.get(a.rel) ?? null,
      [`${cloud}_write_text`]: (a: Args) => void files.set(a.rel, a.text),
      [`${cloud}_remove`]: (a: Args) => void files.delete(a.rel),
      [`${cloud}_put_file`]: (a: Args) => void files.set(a.rel, ""),
    });
  }
  w.isTauri = true;
  w.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
    transformCallback: () => 0,
    unregisterCallback: () => {},
    convertFileSrc: (p: string) => p,
    invoke: async (cmd: string, args: Args) => {
      if (cmd === "http_get") throw new Error("offline");
      return (await answers[cmd]?.(args)) ?? null;
    },
  };
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
}

const { send, run, click, capture, close } = await openBrowser(1440, 900);

let script: string | null = null;
async function open(scene: Scene) {
  if (script) await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: script });
  const source = `(${standIn.toString()})(${JSON.stringify(scene)}, ${JSON.stringify(ACCOUNT)}, ${JSON.stringify(DB)})`;
  script = (await send("Page.addScriptToEvaluateOnNewDocument", { source })).identifier as string;
  await send("Emulation.setDeviceMetricsOverride", scene.phone
    ? { width: 400, height: 820, deviceScaleFactor: 2, mobile: true }
    : { width: 1280, height: 860, deviceScaleFactor: 1.5, mobile: false });
  await send("Emulation.setUserAgentOverride", { userAgent: scene.phone ? ANDROID : "" });
  await send("Page.navigate", { url: DEMO_URL });
  await sleep(3500);
}

/** Where an element is, with a margin around it. */
const around = (find: string, margin = 12) => run(`(() => {
  const el = ${find};
  if (!el) throw new Error("not found");
  el.scrollIntoView({ block: "center" });
  const r = el.getBoundingClientRect();
  return { x: r.x - ${margin}, y: r.y - ${margin}, width: r.width + ${2 * margin}, height: r.height + ${2 * margin} };
})()`) as Promise<Clip>;
const card = (title: string) => `[...document.querySelectorAll(".card")].find((c) => c.querySelector("h2")?.textContent === ${JSON.stringify(title)})`;
const shot = async (name: string, find?: string) => {
  await sleep(600);
  await capture(join(OUT, `${name}.png`), find ? await around(find) : undefined);
};
const syncOn = (cloud: "onedrive" | "gdrive") => ({
  "money.sync": JSON.stringify({ [DB]: { dir: cloud === "onedrive" ? "onedrive:Apps/Money Assistant" : "gdrive:Money Assistant" } }),
});

const press = (key: string) => run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, bubbles: true }))`);
const openSettings = async (scene: Scene) => {
  await open(scene);
  await click(".nav-item", "Settings");
  await sleep(800);
};
const SYNC = card("Sync with other devices");
const MAIL = card("Bills from mail");

const scenes: Record<string, () => Promise<void>> = {
  // The first start.
  async start() {
    await open({ storage: { "money.dbPath": "" } });
    await shot("start-computer", `document.querySelector(".welcome-card")`);
    await open({ storage: { "money.dbPath": "" }, phone: true });
    await shot("start-phone");
  },
  // Bills from mail: the list, linking, paying, and each mailbox in Settings.
  async bills() {
    await open({ gmail: [ACCOUNT], storage: { "money.gmail": JSON.stringify({ accounts: [{ email: ACCOUNT, labels: ["Bills"] }] }) } });
    await click(".nav-item", "Bills");
    await shot("bills");
    await click("button", "Link…");
    await shot("bill-link", `document.querySelector(".modal")`);
    await press("Escape");
    await sleep(300);
    await run(`[...document.querySelectorAll(".bills-cols.line")].find((r) => r.textContent.includes("City Power")).querySelector("button").click()`);
    await sleep(1500);
    await shot("bill-pay", `document.querySelector(".modal")`);
    await press("Escape");
    await click(".nav-item", "Settings");
    await sleep(800);
    await click("button", "Check now");
    await sleep(1000);
    await shot("gmail-settings", MAIL);
    await openSettings({ outlook: [ACCOUNT], storage: {
      "money.outlook": JSON.stringify({ accounts: [{ email: ACCOUNT, folders: [{ id: "Inbox / Bills", name: "Inbox / Bills" }] }] }),
    } });
    await click("button", "Check now");
    await sleep(1000);
    await shot("outlook-settings", MAIL);
  },
  async updates() {
    await openSettings({});
    await click("button", "Check for updates");
    await shot("updates", card("Updates"));
  },
  // Signed out, signed in, and running with each cloud.
  async sync() {
    await openSettings({});
    await shot("sync-start", SYNC);
    await openSettings({ cloud: "onedrive" });
    await shot("sync-signed-in", SYNC);
    for (const cloud of ["onedrive", "gdrive"] as const) {
      await openSettings({ cloud, other: "Pixel 8", storage: syncOn(cloud) });
      await sleep(2000);
      await shot(`sync-${cloud}`, SYNC);
    }
  },
  async phone() {
    await open({ phone: true });
    await shot("phone-home");
  },
};

try {
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  const names = process.argv.slice(2);
  for (const name of names.length ? names : Object.keys(scenes)) {
    if (!scenes[name]) throw new Error(`Unknown: ${name}. Known: ${Object.keys(scenes).join(", ")}`);
    await scenes[name]();
  }
} finally {
  await close();
}
