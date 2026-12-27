import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { t } from "../i18n/index.ts";

export interface MenuItem {
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Draws a separator above the item. */
  separator?: boolean;
}

/**
 * Row actions: the main action as a button, every other action in a "⋯" menu.
 * The menu opens with a click or Enter/Space/↓ on ⋯; ↑/↓ move, Enter picks, Esc or a click
 * outside closes it.
 */
export function RowActions({ primary, items, className }: {
  primary?: { label: string; onClick: () => void; title?: string; disabled?: boolean } | null;
  items: (MenuItem | null | false | undefined)[];
  className?: string;
}) {
  const list = items.filter((i): i is MenuItem => !!i);
  return (
    <span className={"row-actions" + (className ? ` ${className}` : "")} onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}>
      {primary && (
        <button className="mini primary" title={primary.title} disabled={primary.disabled} onClick={primary.onClick}>
          {primary.label}
        </button>
      )}
      {list.length > 0 && <RowMenu items={list} />}
    </span>
  );
}

/** `label`: a button with a text and an arrow instead of ⋯, drawn by `className`. */
export function RowMenu({ items, label, className, disabled }: { items: MenuItem[]; label?: string; className?: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ right: number; top: number; up: boolean } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const enabled = items.map((i, n) => (i.disabled ? -1 : n)).filter((n) => n >= 0);

  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const r = button.current.getBoundingClientRect();
    const up = window.innerHeight - r.bottom < 40 + items.length * 32;
    setPos({ right: window.innerWidth - r.right, top: up ? r.top : r.bottom, up });
  }, [open, items.length]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false);
    };
    const onScroll = () => setOpen(false);
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [open]);

  useEffect(() => {
    if (open) menu.current?.focus();
  }, [open, pos]);

  const show = () => {
    setActive(enabled[0] ?? 0);
    setOpen(true);
  };
  const pick = (i: MenuItem) => {
    if (i.disabled) return;
    setOpen(false);
    button.current?.focus();
    i.onClick();
  };
  const move = (dir: 1 | -1) => {
    const at = enabled.indexOf(active);
    setActive(enabled[(at + dir + enabled.length) % enabled.length] ?? active);
  };

  const onMenuKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); const i = items[active]; if (i) pick(i); }
    else if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); setOpen(false); button.current?.focus(); }
  };

  return (
    <>
      <button
        ref={button}
        className={(className ?? "mini row-menu-button") + (open ? " open" : "")}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label ?? t("Više radnji")}
        title={label ? undefined : t("Više radnji")}
        onClick={(e) => { e.stopPropagation(); if (open) setOpen(false); else show(); }}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            e.stopPropagation();
            show();
          }
        }}
      >
        {label ? `${label} ▾` : "⋯"}
      </button>
      {open && pos && createPortal(
        <div
          ref={menu}
          className="row-menu"
          role="menu"
          tabIndex={-1}
          style={{ right: pos.right, ...(pos.up ? { bottom: window.innerHeight - pos.top + 4 } : { top: pos.top + 4 }) }}
          onKeyDown={onMenuKey}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {items.map((i, n) => (
            <div key={n}>
              {i.separator && <div className="row-menu-sep" role="separator" />}
              <button
                role="menuitem"
                className={"row-menu-item" + (i.danger ? " danger" : "") + (n === active ? " active" : "")}
                disabled={i.disabled}
                tabIndex={-1}
                onMouseEnter={() => !i.disabled && setActive(n)}
                onClick={(e) => { e.stopPropagation(); pick(i); }}
              >
                {i.label}
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
