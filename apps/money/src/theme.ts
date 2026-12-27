import { invoke } from "@tauri-apps/api/core";
import { inTauri } from "./db.ts";
import { loadSettings, saveSettings } from "./settings.ts";

/** Light or dark colours (`html.dark`, see styles.css), or whatever the system uses. */
export type Theme = "system" | "light" | "dark";

const systemDark = () => window.matchMedia("(prefers-color-scheme: dark)");

export function isDark(theme: Theme, systemIsDark: boolean): boolean {
  return theme === "dark" || (theme !== "light" && systemIsDark);
}

export function applyTheme(theme: Theme = loadSettings().theme): void {
  const dark = isDark(theme, systemDark().matches);
  document.documentElement.classList.toggle("dark", dark);
  // The title bar on a computer, the status bar on a phone or tablet (src-tauri/src/theme.rs).
  if (inTauri) void invoke("app_theme", { theme, dark }).catch((e) => console.warn("Window theme not set", e));
}

export function setTheme(theme: Theme): void {
  saveSettings({ theme });
  applyTheme(theme);
}

/** Follows the system while the app is open. */
export function followSystemTheme(): void {
  systemDark().addEventListener("change", () => {
    if (loadSettings().theme === "system") applyTheme("system");
  });
}
