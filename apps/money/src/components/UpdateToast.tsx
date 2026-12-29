import type { Db } from "@money/db";
import { onAndroid } from "../db.ts";
import { t } from "../i18n/index.ts";
import type { AvailableUpdate } from "../updates.ts";
import { newsIn, ReleaseNotes } from "./ReleaseNotes.tsx";
import { useUpdateInstall } from "./useUpdateInstall.ts";

interface Props {
  db: Db | null;
  dbPath: string | null;
  update: AvailableUpdate;
  /** Another notice is in this place now; an update that has started still shows. */
  waiting: boolean;
  onClose: () => void;
}

/** Notice at start: a newer version and what is new in it, installed right from here. */
export function UpdateToast({ db, dbPath, update, waiting, onClose }: Props) {
  const { state, install } = useUpdateInstall(db, dbPath);
  const installing = state.kind === "installing";
  const news = newsIn(update.notes);
  if (waiting && state.kind === "idle") return null;
  return (
    <div className="toast update-toast" role="status">
      <div className="toast-head">
        <b>{t("Dostupna je nova verzija {version}", { version: update.version })}</b>
        {!installing && <button className="link" onClick={onClose}>{t("Zatvori")}</button>}
      </div>
      {news.length > 0 && !installing && <ReleaseNotes news={news} />}
      {state.kind === "idle"
        ? !onAndroid && <span className="muted">{t("Aplikacija će se zatvoriti i otvoriti nova verzija.")}</span>
        : <span className={state.kind === "error" ? "amt neg" : "muted"}>{state.text}</span>}
      {!installing && (
        <button className="btn primary" onClick={() => void install(update)}>
          {state.kind === "idle" ? t("Ažuriraj sada") : t("Pokušaj ponovno")}
        </button>
      )}
    </div>
  );
}
