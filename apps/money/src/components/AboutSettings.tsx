import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { inTauri, onMobile } from "../db.ts";
import { t, tError } from "../i18n/index.ts";

/** The project's pages, and where Google lists the apps with access (the desktop app opens them via src-tauri/src/links.rs). */
const PAGES = {
  repository: "https://github.com/dankocrnkovic/MoneyAssistant",
  issues: "https://github.com/dankocrnkovic/MoneyAssistant/issues",
  privacy: "https://moneyassistant.dcdev.cc/privacy.html",
  coffee: "https://buymeacoffee.com/dankocrnkovic",
  "google-account": "https://myaccount.google.com/connections",
} as const;
type Page = keyof typeof PAGES;

/**
 * Opens a project page in the system browser (in development: a new browser tab). A phone's
 * app has no open_project_page: the web view hands the link to the system.
 */
export async function openPage(page: Page): Promise<void> {
  if (inTauri && !onMobile) await invoke("open_project_page", { page });
  else window.open(PAGES[page], "_blank", "noopener");
}

/** Settings card about the app: open source on GitHub, where to report a problem, how to support it. */
export function AboutSettings() {
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    if (!inTauri) return;
    void import("@tauri-apps/api/app").then(({ getVersion }) => getVersion()).then(setVersion, () => {});
  }, []);
  const open = (page: Page) => () => {
    setError(null);
    openPage(page).catch((e) => setError(tError(e)));
  };

  return (
    <div className="card">
      <h2>{t("O aplikaciji")}</h2>
      <p className="muted">
        {version ? t("Money Assistant {version}, otvorenog koda (MIT licenca).", { version })
          : t("Money Assistant je otvorenog koda (MIT licenca).")}
      </p>
      {error && <div className="form-error">{error}</div>}
      <div className="about-links">
        <button className="link" onClick={open("repository")} title={PAGES.repository}>
          {t("Izvorni kod na GitHubu")} ↗
        </button>
        <button className="link" onClick={open("issues")} title={PAGES.issues}>
          {t("Prijavi problem ili predloži novost")} ↗
        </button>
        <button className="link" onClick={open("coffee")} title={PAGES.coffee}>
          {t("Časti me kavom")} ↗
        </button>
      </div>
    </div>
  );
}
