/*
 * Walks through the app in the iOS simulator on GitHub (.github/workflows/ios.yml), where nobody
 * can tap: a debug build runs this script before the page (src-tauri/src/ios.rs). For each screen
 * it writes the name to selftest-shot.txt next to the database and waits; the workflow takes the
 * screenshot. What it found goes to selftest-<part>.json there. The database is the made-up one of
 * demo-db.ts. The workflow puts the part to run and a receipt photo (testdata/ocr) in the places
 * marked with @@.
 */
(() => {
  const PART = "@@PART@@";
  const RECEIPT = "@@RECEIPT@@";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const result = { part: PART, errors: [] };
  addEventListener("error", (e) => result.errors.push(String(e.message)));
  addEventListener("unhandledrejection", (e) => result.errors.push(`promise: ${e.reason?.message ?? e.reason}`));

  const invoke = (cmd, args, options) => window.__TAURI_INTERNALS__.invoke(cmd, args, options);
  const dbPath = () => localStorage.getItem("money.dbPath");
  const folder = () => dbPath().replace(/\/[^/]*$/, "");
  const write = (rel, text) => invoke("sync_write_text", { dir: folder(), rel, text, key: null });

  async function until(what, test, ms = 30000) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (test()) return true;
    result.errors.push(`waited in vain: ${what}`);
    return false;
  }
  async function shot(name) {
    await sleep(1200);
    await write("selftest-shot.txt", name);
    // The workflow answers in another file once it has the picture.
    const taken = () => invoke("sync_read_text", { dir: folder(), rel: "selftest-taken.txt", key: null });
    for (let i = 0; i < 100 && (await taken())?.trim() !== name; i++) await sleep(300);
  }
  async function step(name, run) {
    const started = performance.now();
    try {
      result[name] = (await run()) ?? "ok";
    } catch (e) {
      result[name] = `error: ${e?.message ?? e}`;
    }
    result[`${name}_ms`] = Math.round(performance.now() - started);
  }
  const button = (selector, text) => [...document.querySelectorAll(selector)].find((b) => b.textContent.includes(text));

  function screen() {
    const probe = document.createElement("div");
    probe.style.cssText = "position:fixed;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)";
    document.body.append(probe);
    const inset = getComputedStyle(probe).padding;
    probe.remove();
    return { os: window.__MONEY_OS__, agent: navigator.userAgent, width: innerWidth, height: innerHeight, ratio: devicePixelRatio, inset };
  }

  async function run() {
    await until("the app's screen", () => document.querySelector(".shell, .welcome-card"));
    result.opened = !!document.querySelector(".shell");
    result.dbPath = dbPath();
    result.screen = screen();
    if (!result.opened) {
      result.text = document.body.innerText;
      return;
    }
    if (PART === "again") {
      await shot("protected-home");
      result.device = await invoke("sync_device_name").catch((e) => `error: ${e}`);
      result.googleDrive = await invoke("gdrive_available").catch((e) => `error: ${e}`);
      // Apple's sheet with Microsoft's page: it stays open here, so an answer means it failed.
      result.signIn = "sheet open";
      void invoke("onedrive_sign_in", { expected: null }).then((a) => (result.signIn = a), (e) => (result.signIn = `error: ${e}`));
      await sleep(4000);
      return shot("sign-in");
    }

    await shot("home");
    if (PART === "phone") return;
    for (const [name, label] of [["bills", "Bills"], ["budget", "Budget"], ["analytics", "Analytics"], ["settings", "Settings"]]) {
      const item = button(".nav-item", label);
      if (item) {
        item.click();
        await shot(name);
      } else result.errors.push(`no menu item ${label}`);
    }
    button(".nav-item", "Home")?.click();
    await sleep(800);
    document.querySelector(".home-add")?.click();
    await shot("add-expense");

    await step("ocr", () => invoke("receipt_ocr", Uint8Array.from(atob(RECEIPT), (c) => c.charCodeAt(0))));
    // Encrypts the database and keeps its key in the keychain; the part "again" then opens it.
    await step("protect", async () => {
      await invoke("db_protect", { path: dbPath(), password: "made-up password 123", syncSalt: null, resealFiles: true });
    });
  }

  addEventListener("DOMContentLoaded", () => {
    void run().catch((e) => result.errors.push(String(e?.message ?? e))).then(async () => {
      if (dbPath()) await write(`selftest-${PART}.json`, JSON.stringify(result, null, 2));
    });
  });
})();
