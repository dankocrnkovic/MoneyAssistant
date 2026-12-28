import { useRef, useState } from "react";
import type { Db } from "@money/db";
import { onAndroid } from "../db.ts";
import { t, tError } from "../i18n/index.ts";
import { backupIfChanged, loadSettings } from "../settings.ts";
import type { AvailableUpdate } from "../updates.ts";

export type InstallState =
  | { kind: "idle" }
  /** `text`: what is happening now. */
  | { kind: "installing"; text: string }
  /** Android's own installer is open; it can be opened again if it was cancelled there. */
  | { kind: "handed-over"; text: string }
  | { kind: "error"; text: string };

/** Installs a newer version (the notice at start and Settings): backup, download, installer. */
export function useUpdateInstall(db: Db | null, dbPath: string | null) {
  const [state, setState] = useState<InstallState>({ kind: "idle" });
  const running = useRef(false);

  const install = async (update: AvailableUpdate) => {
    if (running.current) return;
    running.current = true;
    const show = (done: number, total: number | null) => setState({
      kind: "installing",
      text: total !== null && done >= total
        ? t("Pokrećem instalaciju; aplikacija će se zatvoriti i otvoriti nova verzija.")
        : t("Preuzimam…") + (total ? ` ${Math.round((done / total) * 100)} %` : ""),
    });
    show(0, null);
    try {
      // The installer closes the app without the close event: make the backup now.
      const s = loadSettings();
      if (db && dbPath && s.backupOnClose && s.backupDir) await backupIfChanged(db, dbPath, s.backupDir, s.backupKeep);
      await update.install(onAndroid ? () => {} : show);
      if (onAndroid) {
        setState({ kind: "handed-over", text: t("Android otvara instalaciju: potvrdi je. Prvi put traži i dopuštenje za instaliranje iz Money Assistanta.") });
      }
    } catch (e) {
      setState({ kind: "error", text: t("Ažuriranje nije uspjelo: {error}", { error: tError(e) }) });
    } finally {
      running.current = false;
    }
  };

  return { state, install };
}
