import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n/index.ts";
import { pushModal } from "../navHistory.ts";

/** Open modals, innermost last: Esc closes only the top one (e.g. Split over another dialog). */
const stack: symbol[] = [];

export function Modal({ title, children, onClose, width = 520, fullScreen = true }: {
  title: string; children: ReactNode; onClose: () => void; width?: number;
  /** On a phone-sized screen the dialog fills the screen; false keeps a card (confirmations). */
  fullScreen?: boolean;
}) {
  const [token] = useState(() => Symbol("modal"));
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    stack.push(token);
    // An entry in the history: the Back button closes the top dialog (navHistory.ts).
    const closed = pushModal(() => closeRef.current());
    return () => {
      stack.splice(stack.indexOf(token), 1);
      closed();
    };
  }, [token]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // An open dropdown or keypad closes first; the dialog on the next Esc.
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target?.getAttribute("aria-expanded") === "true") return;
      if (e.key === "Escape" && stack[stack.length - 1] === token) {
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
