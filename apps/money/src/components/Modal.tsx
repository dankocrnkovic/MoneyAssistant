import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n/index.ts";

/** Open modals, innermost last: Esc closes only the top one (e.g. Split over another dialog). */
const stack: { token: symbol; close: () => void }[] = [];

/*
 * The Back button (Android, a mouse's back button) closes the top dialog: every open dialog has
 * an entry in the browser history. Entries carry nothing, so any of them stands for any dialog;
 * only their number matters. A dialog closed some other way (Esc, a button) takes its entry
 * back out, all of them at once when several close together.
 */
/** Our entries now in the history, above the page's own. */
let entries = 0;
/** history.go() calls of ours whose popstate is still to come. */
let ownPops = 0;
let trimPending = false;

function trimHistory() {
  if (trimPending) return;
  trimPending = true;
  // After the closing effects of one render are all done (a dialog may replace another).
  setTimeout(() => {
    trimPending = false;
    const extra = entries - stack.length;
    if (extra <= 0) return;
    entries -= extra;
    ownPops++;
    history.go(-extra);
  }, 0);
}

if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    if (ownPops > 0) {
      ownPops--;
      return;
    }
    if (entries === 0) return;
    entries--;
    // The user went back: the top dialog closes (unless it is already closing).
    if (stack.length > entries) stack[stack.length - 1].close();
  });
}

export function Modal({ title, children, onClose, width = 520, fullScreen = true }: {
  title: string; children: ReactNode; onClose: () => void; width?: number;
  /** On a phone-sized screen the dialog fills the screen; false keeps a card (confirmations). */
  fullScreen?: boolean;
}) {
  const [token] = useState(() => Symbol("modal"));
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    stack.push({ token, close: () => closeRef.current() });
    // An entry left behind by a dialog that just closed is reused.
    if (entries < stack.length) {
      history.pushState(history.state, "");
      entries++;
    }
    return () => {
      stack.splice(stack.findIndex((m) => m.token === token), 1);
      trimHistory();
    };
  }, [token]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // An open dropdown or keypad closes first; the dialog on the next Esc.
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.getAttribute("aria-expanded") === "true") return;
      if (e.key === "Escape" && stack[stack.length - 1]?.token === token) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, token]);

  return createPortal(
    <div className={"modal-backdrop" + (fullScreen ? " full" : "")} onMouseDown={onClose}>
      <div className="modal" style={{ width }} onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        {/* The header row and its close button show on a phone; on the desktop only the title. */}
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="modal-close" onClick={onClose} title={t("Zatvori")} aria-label={t("Zatvori")}>✕</button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmDialog({ title, message, confirmLabel, onConfirm, onCancel }: {
  title: string; message: ReactNode; confirmLabel: string; onConfirm: () => void; onCancel: () => void;
}) {
  return (
    <Modal title={title} onClose={onCancel} width={420} fullScreen={false}>
      <div className="modal-body">{message}</div>
      <div className="modal-actions">
        <button className="btn" onClick={onCancel}>{t("Odustani")}</button>
        <button className="btn danger" autoFocus onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </Modal>
  );
}

/**
 * A translated sentence with React nodes in its {placeholders} (bold names, amounts…), so the
 * whole sentence stays one dictionary key (placeholders without params are kept by t).
 */
export function rich(text: string, parts: Record<string, ReactNode>): ReactNode {
  return text.split(/\{(\w+)\}/g).map((s, i) => (i % 2 ? <Fragment key={i}>{s in parts ? parts[s] : `{${s}}`}</Fragment> : s));
}
