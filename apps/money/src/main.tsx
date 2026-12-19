import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import App from "./App.tsx";
import { getLang, onLangChange } from "./i18n/index.ts";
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

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
