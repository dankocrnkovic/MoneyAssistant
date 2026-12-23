import { useEffect, useRef, useState } from "react";
import type { Db } from "@money/db";
import { finishBeforeClose, type ClosingStep, type ClosingSteps } from "../closing.ts";
import { inTauri } from "../db.ts";
import { t } from "../i18n/index.ts";
import { CLOUDS, cloudOf, syncFolder } from "../sync.ts";
import { Modal } from "./Modal.tsx";

/**
 * Before the window closes, the app sends changes and makes a backup (closing.ts). Returns the
 * steps to show meanwhile, or null when the app is not closing.
 */
export function useClosing(db: Db | null, dbPath: string | null): ClosingSteps | null {
  const [steps, setSteps] = useState<ClosingSteps | null>(null);
  const closing = useRef(false);
  useEffect(() => {
    if (!inTauri || !db || !dbPath) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void import("@tauri-apps/api/window").then(({ getCurrentWindow }) =>
      getCurrentWindow().onCloseRequested(async (event) => {
        // Another click on the close button: the first one closes the window when it is done.
        if (closing.current) return event.preventDefault();
        closing.current = true;
        await finishBeforeClose(db, dbPath, setSteps);
      })).then((u) => {
        if (cancelled) u?.();
        else unlisten = u;
      });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [db, dbPath]);
  return steps;
}

const stay = () => {};

/** Shows what closing waits for. It cannot be dismissed: the window closes by itself. */
export function ClosingDialog({ steps, dbPath }: { steps: ClosingSteps; dbPath: string }) {
  // Keys go to the dialog, not to the field that was being edited.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  const cloud = cloudOf(syncFolder(dbPath));
  const label = (step: ClosingStep) =>
    step === "backup" ? t("Spremam sigurnosnu kopiju")
      : cloud ? t("Šaljem promjene u {cloud}", { cloud: CLOUDS[cloud].name }) : t("Šaljem promjene u mapu za sinkronizaciju");
  return (
    <Modal title={t("Zatvaram aplikaciju…")} onClose={stay} width={380} fullScreen={false}>
      <div className="closing-steps" ref={box} tabIndex={-1} role="status">
        {steps.map(({ step, state }) => (
          <div key={step} className={`closing-step ${state}`}>
            <span className="closing-mark" aria-hidden>{state === "done" ? "✓" : state === "later" ? "–" : state === "failed" ? "!" : ""}</span>
            <span>
              {label(step)}
              {state === "later" && <span className="muted"> · {t("nastavlja se pri sljedećem pokretanju")}</span>}
              {state === "failed" && <span className="closing-error"> · {t("nije uspjelo, razlog je u Postavkama")}</span>}
            </span>
          </div>
        ))}
      </div>
      <p className="muted closing-note">{t("Prozor će se sam zatvoriti kad ovo završi.")}</p>
    </Modal>
  );
}
