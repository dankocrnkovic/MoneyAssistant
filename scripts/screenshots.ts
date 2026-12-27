/**
 * Screenshots for the README, taken from the demo database in a headless Edge (or Chrome):
 *   pnpm demo:db                      # made-up data in data/demo.db
 *   pnpm --filter money dev:demo      # the UI on that database, http://localhost:1440
 *   pnpm screenshots                  # writes docs/screenshots/*.png
 * The ones for the user guides come from guide-screenshots.ts.
 */
import { join } from "node:path";
import { DEMO_URL, openBrowser, sleep } from "./browser.ts";

const OUT = "docs/screenshots";
const WIDTH = 1440, HEIGHT = 900;
const { send, run, click, capture, close } = await openBrowser(WIDTH, HEIGHT);

async function shot(name: string) {
  await sleep(1500);
  await capture(join(OUT, `${name}.png`));
}

try {
  await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
  await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
  await send("Page.navigate", { url: DEMO_URL });
  await sleep(1500);
  // English interface, the sidebar open, private mode off.
  await run(`localStorage.setItem("money.lang", "en"); localStorage.setItem("money.sidebar", "open");
    const s = JSON.parse(localStorage.getItem("money.settings") ?? "{}"); s.privateMode = false;
    localStorage.setItem("money.settings", JSON.stringify(s)); location.reload();`).catch(() => {});
  await sleep(2500);

  // The first picture after the size is set can come out tiled: it is thrown away.
  await send("Page.captureScreenshot", { format: "png" });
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
  await click("button", "Add transaction");
  await shot("add-expense");
  await run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await sleep(300);
  await run(`document.documentElement.classList.add("private")`);
  await shot("private-mode");
} finally {
  await close();
}
