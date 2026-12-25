/**
 * Draws the app icon and generates its files for Windows, macOS, Android, iPhone and iPad:
 *   node scripts/icons.mjs
 * The drawing is here; everything in src-tauri/icons and the Android mipmaps is generated. The
 * Xcode project is made anew for each build, and ios.yml and release.yml in .github/workflows put icons/ios in it.
 */
import { execSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const app = join(root, "apps/money");
const icons = join(app, "src-tauri/icons");

const BLUE = "#2c4562", LIGHT = "#a9c1dc", YELLOW = "#ffb224";

/** A wallet with a chart rising out of it, on a 512 x 512 canvas. */
const drawing = (light, yellow, white) => {
  const bar = (x, top) => `M${x} 212V${top + 18}a18 18 0 0 1 18-18h28a18 18 0 0 1 18 18V212Z`;
  return `<path d="${bar(132, 168)}${bar(220, 124)}" fill="${light}"/><path d="${bar(308, 80)}" fill="${yellow}"/>`
    + `<path d="M134 228H378a46 46 0 0 1 46 46V284H350a40 40 0 0 0 0 80H424V368a46 46 0 0 1-46 46H134a46 46 0 0 1-46-46V274a46 46 0 0 1 46-46Z" fill="${white}"/>`
    + `<circle cx="354" cy="324" r="20" fill="${yellow}"/>`;
};
const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${body}</svg>\n`;
const scaled = (scale, body) => `<g transform="translate(${256 * (1 - scale)} ${256 * (1 - scale)}) scale(${scale})">${body}</g>`;
const tile = `<rect width="512" height="512" rx="112" fill="${BLUE}"/>${drawing(LIGHT, YELLOW, "#fff")}`;

const sources = {
  "icon.svg": tile,
  // macOS icons keep a margin around the tile, so it is not larger than its neighbours in the Dock.
  "icon-macos.svg": scaled(824 / 1024, tile),
  // iOS rounds the corners itself and wants no transparency.
  "icon-ios.svg": `<rect width="512" height="512" fill="${BLUE}"/>${drawing(LIGHT, YELLOW, "#fff")}`,
  // Android cuts its own shape out of the middle two thirds of these layers.
  "android-background.svg": `<rect width="512" height="512" fill="${BLUE}"/>`,
  "android-foreground.svg": scaled(2 / 3, drawing(LIGHT, YELLOW, "#fff")),
  "android-monochrome.svg": scaled(2 / 3, drawing("#fff", "#fff", "#fff")),
};

const tmp = mkdtempSync(join(tmpdir(), "money-icons-"));
try {
  for (const [name, body] of Object.entries(sources)) writeFileSync(join(tmp, name), svg(body));
  writeFileSync(join(app, "icon/icon.svg"), svg(tile));
  writeFileSync(join(tmp, "icons.json"), JSON.stringify({
    default: "icon.svg", bg_color: BLUE, android_bg: "android-background.svg", android_fg: "android-foreground.svg",
    android_fg_scale: 100, android_monochrome: "android-monochrome.svg",
  }));
  const generate = (input, out) => {
    mkdirSync(out);
    execSync(`pnpm exec tauri icon "${join(tmp, input)}" --output "${out}"`, { cwd: app, stdio: "inherit" });
  };
  generate("icon-macos.svg", join(tmp, "macos"));
  generate("icon.svg", join(tmp, "plain"));
  generate("icons.json", join(tmp, "all"));
  generate("icon-ios.svg", join(tmp, "apple"));
  cpSync(join(tmp, "apple/ios"), join(icons, "ios"), { recursive: true });
  for (const f of readdirSync(icons)) if (f !== "ios") copyFileSync(join(tmp, f === "icon.icns" ? "macos" : "all", f), join(icons, f));
  // Before Android 8 there are no layers, and the tool crops them too tightly: use the whole tile.
  const res = join(app, "src-tauri/gen/android/app/src/main/res");
  cpSync(join(tmp, "all/android"), res, { recursive: true });
  for (const dir of readdirSync(join(tmp, "plain/android"))) {
    for (const f of ["ic_launcher.png", "ic_launcher_round.png"]) {
      const from = join(tmp, "plain/android", dir, f);
      if (existsSync(from)) copyFileSync(from, join(res, dir, f));
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
