import { useEffect, useState } from "react";
import type { Db } from "@money/db";
import { t, tError, textLocale } from "../i18n/index.ts";
import { inTauri, onAndroid } from "../db.ts";
import { backupIfChanged, loadSettings } from "../settings.ts";
import { appVersion, checkForUpdate, type AvailableUpdate } from "../updates.ts";

interface Props {
  db: Db;
  dbPath: string;
  checkOnStart: boolean;
  onCheckOnStart: (on: boolean) => void;
}

type State =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "latest" }
  | { kind: "available"; update: AvailableUpdate }
  | { kind: "installing"; update: AvailableUpdate; done: number; total: number | null }
  | { kind: "error"; message: string };

/** Settings card: this version, check for a newer one on GitHub, download and install it. */
export function UpdateSettings({ db, dbPath, checkOnStart, onCheckOnStart }: Props) {
  const [version, setVersion] = useState<string | null>(null);
  const [state, setState] = useState<State>({ kind: "idle" });
  const dateFmt = new Intl.DateTimeFormat(textLocale(), { dateStyle: "medium" });

  useEffect(() => {
    void appVersion().then(setVersion);
  }, []);

  const check = async () => {
    setState({ kind: "checking" });
    try {
      const update = await checkForUpdate();
      setState(update ? { kind: "available", update } : { kind: "latest" });
    } catch (e) {
      // The updater says this when latest.json cannot be downloaded: no published release
      // yet (a draft is not public), or no internet connection.
      const message = /release JSON/i.test(String(e))
        ? t("Na GitHubu nema objavljene verzije ili nema veze s internetom.")
        : tError(e);
      setState({ kind: "error", message });
    }
  };

  const install = async (update: AvailableUpdate) => {
    setState({ kind: "installing", update, done: 0, total: null });
    try {
      // The installer closes the app without the close event: make the backup now.
      const s = loadSettings();
      if (s.backupOnClose && s.backupDir) await backupIfChanged(db, dbPath, s.backupDir, s.backupKeep);
      await update.install((done, total) => setState({ kind: "installing", update, done, total }));
    } catch (e) {
      setState({ kind: "error", message: t("Ažuriranje nije uspjelo: {error}", { error: tError(e) }) });
    }
  };

  const percent = (done: number, total: number | null) =>
    total ? ` ${Math.min(100, Math.round((done / total) * 100))} %` : "";

  return (
    <div className="card">
      <h2>{t("Ažuriranja")}</h2>
      {!inTauri ? (
        <p className="muted small-note">{t("Ažuriranja se provjeravaju samo u desktop aplikaciji.")}</p>
      ) : (
        <>
          <div className="settings-row">
            <span className="settings-label">{t("Verzija")}</span>
            <span>{version ?? "…"}</span>
          </div>
          <div className="settings-row">
            <span className="settings-label" />
            <label className="check settings-check">
              <input type="checkbox" checked={checkOnStart} onChange={(e) => onCheckOnStart(e.target.checked)} />
              {t("Provjeri ima li nove verzije pri pokretanju")}
            </label>
          </div>
          <div className="settings-row">
            <span className="settings-label" />
            <div className="form-inline">
              {state.kind === "available" ? (
                <button className="btn primary" onClick={() => void install(state.update)}>
                  {t("Preuzmi i instaliraj verziju {version}", { version: state.update.version })}
                </button>
              ) : (
                <button className="btn" onClick={() => void check()} disabled={state.kind === "checking" || state.kind === "installing"}>
                  {state.kind === "checking" ? t("Provjeravam…") : t("Provjeri ažuriranja")}
                </button>
              )}
              {state.kind === "latest" && <span className="muted">{t("Imaš najnoviju verziju.")}</span>}
              {state.kind === "available" && (
                <span className="muted">
                  {state.update.date
                    ? t("Nova verzija {version} od {date}.", { version: state.update.version, date: dateFmt.format(new Date(state.update.date)) })
                    : t("Nova verzija {version}.", { version: state.update.version })}
                </span>
              )}
              {state.kind === "installing" && (
                <span className="muted">
                  {state.total !== null && state.done >= state.total
                    ? onAndroid
                      ? t("Android otvara instalaciju: potvrdi je. Prvi put traži i dopuštenje za instaliranje iz Money Assistanta.")
                      : t("Pokrećem instalaciju; aplikacija će se zatvoriti i otvoriti nova verzija.")
                    : t("Preuzimam…") + percent(state.done, state.total)}
                </span>
              )}
              {state.kind === "error" && <span className="amt neg">{state.message}</span>}
            </div>
          </div>
          {(state.kind === "available" || state.kind === "installing") && state.update.notes && (
            <div className="settings-row top">
              <span className="settings-label">{t("Što je novo")}</span>
              <pre className="release-notes">{state.update.notes}</pre>
            </div>
          )}
        </>
      )}
      <p className="muted small-note">
        {t("Nove verzije dolaze s GitHuba (dankocrnkovic/MoneyAssistant). Instaliraju se samo potpisane verzije; baza se pri tome ne mijenja.")}
      </p>
    </div>
  );
}
