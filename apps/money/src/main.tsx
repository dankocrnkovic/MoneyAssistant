import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import App from "./App.tsx";
import { getLang, onLangChange, setLang, setOnLangSaved, type Lang } from "./i18n/index.ts";
import { onIos } from "./db.ts";
import { restorePrefs, savePrefs } from "./prefs.ts";
import { applyPrivateMode } from "./privacy.ts";
import { applyTheme, followSystemTheme } from "./theme.ts";
import { keepFocusedFieldVisible } from "./narrow.ts";
import "./styles.css";

/** Re-creates the app when the interface language changes, so every text is drawn again. */
function Root() {
  const [lang, setLang] = useState(getLang);
  useEffect(() => onLangChange(setLang), []);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  return <App key={lang} />;
}

if (onIos) {
  document.documentElement.classList.add("ios");
  // Without this iOS zooms the page in on a field with small text, and leaves it so.
  document.querySelector("meta[name=viewport]")?.setAttribute("content", "width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover");
}

// Settings the web view's storage lost are put back from the settings file before the app reads
// them (which database to open first of all).
void restorePrefs().then((restored) => {
  const lang = localStorage.getItem("money.lang");
  if (restored.includes("money.lang") && (lang === "hr" || lang === "en") && lang !== getLang()) setLang(lang as Lang);
  setOnLangSaved(savePrefs);
  applyTheme();
  followSystemTheme();
  applyPrivateMode();
  keepFocusedFieldVisible();
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <Root />
    </React.StrictMode>,
  );
});
