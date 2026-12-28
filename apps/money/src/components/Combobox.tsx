import { forwardRef, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";

export interface ComboOption {
  id: string;
  /** Text put into the input when picked and used for filtering (e.g. "Bills : Electricity"). */
  label: string;
  hint?: string;
  /** Tree indentation in browse mode (0 = top). */
  depth?: number;
  /** Shorter text for browse mode (e.g. "Electricity" under "Bills"). */
  treeLabel?: string;
  /** Non-selectable group heading, shown only in browse mode. */
  header?: boolean;
}

interface Props {
  text: string;
  onTextChange: (text: string) => void;
  options: readonly ComboOption[];
  onPick: (option: ComboOption) => void;
  placeholder?: string;
  className?: string;
  /** Key presses not used by the dropdown (Enter/Escape when closed) are passed on. */
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  invalid?: boolean;
  readOnly?: boolean;
  onClickReadOnly?: () => void;
  /** Last in the list: adding what is not there. */
  create?: {
    /** Its text; `typed` is empty when what is in the field is in the list already. */
    label: (typed: string) => string;
    /** Shown above it when nothing matches. */
    none: string;
    onCreate: (typed: string) => void;
  };
}

const CREATE = "new";

const MAX_FILTERED = 60;

/** Ranks options: prefix matches first, then word-prefix, then substring. Headers are skipped. */
function filterOptions(options: readonly ComboOption[], text: string): ComboOption[] {
  const q = text.trim().toLowerCase();
  const scored: [number, number, ComboOption][] = [];
  options.forEach((o, i) => {
    if (o.header) return;
    const l = o.label.toLowerCase();
    const score = l.startsWith(q) ? 0 : l.split(/[\s:/[\]]+/).some((w) => w.startsWith(q)) ? 1 : l.includes(q) ? 2 : -1;
    if (score >= 0) scored.push([score, i, o]);
  });
  return scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, MAX_FILTERED).map((s) => s[2]);
}

/**
 * Text input with a dropdown. Clicking the field or ↓ opens "browse" mode with the full list
 * (tree with headings when options carry depth/header); typing switches to filtered search.
 * Keys: ↑/↓ move, Enter/Tab pick, Esc closes. The dropdown is portalled to <body>.
 */
export const Combobox = forwardRef<HTMLInputElement, Props>(function Combobox(
  { text, onTextChange, options, onPick, placeholder, className, onKeyDown, invalid, readOnly, onClickReadOnly, create },
  ref,
) {
  const [open, setOpen] = useState(false);
  const [browse, setBrowse] = useState(false);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; width: number; up: boolean; room: number } | null>(null);

  const typed = text.trim();
  const known = !typed || options.some((o) => !o.header && o.label.toLowerCase() === typed.toLowerCase());
  const matches = useMemo(() => {
    if (!open) return [];
    return browse || !text.trim() ? [...options] : filterOptions(options, text);
  }, [open, browse, options, text]);
  // Not for a name typed in full, which is there, nor for an account ("[Savings]").
  const canCreate = open && !!create && (browse || !typed || (!known && !typed.startsWith("[")));
  const items: ComboOption[] = canCreate ? [...matches, { id: CREATE, label: create.label(known ? "" : typed) }] : matches;
  const selectable = (i: number) => items[i] && !items[i].header;

  const openBrowse = () => {
    if (readOnly) return;
    setBrowse(true);
    setOpen(true);
    const cur = options.findIndex((o) => !o.header && o.label === text);
    setActive(cur >= 0 ? cur : options.findIndex((o) => !o.header));
  };

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      if (!inputRef.current) return;
      const r = inputRef.current.getBoundingClientRect();
      const below = window.innerHeight - r.bottom;
      const up = below < 280 && r.top > below;
      // Never past the window's edge: what is cut off there cannot be scrolled to.
      setPos({ left: r.left, top: up ? r.top : r.bottom, width: Math.max(r.width, 260), up, room: Math.max((up ? r.top : below) - 8, 80) });
    };
    place();
    // The on-screen keyboard makes the window shorter after the list opens.
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, text]);

  useEffect(() => {
    listRef.current?.querySelector(".combo-item.active")?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const pick = (o: ComboOption) => {
    if (o.header) return;
    setOpen(false);
    setBrowse(false);
    if (create && o.id === CREATE) create.onCreate(known ? "" : typed);
    else onPick(o);
  };

  const move = (dir: 1 | -1) => {
    let i = active;
    do i += dir; while (i >= 0 && i < items.length && !selectable(i));
    if (i >= 0 && i < items.length) setActive(i);
  };

  const handleKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (readOnly) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onClickReadOnly?.();
        return;
      }
      onKeyDown?.(e);
      return;
    }
    if (open && items.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        move(e.key === "ArrowDown" ? 1 : -1);
        return;
      }
      // Tab only moves on from the field, it does not open the dialog for a new one.
      if ((e.key === "Enter" || (e.key === "Tab" && items[active]?.id !== CREATE)) && (browse || text.trim()) && selectable(active)) {
        if (e.key === "Enter") e.preventDefault();
        pick(items[active]);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        return;
      }
    }
    if (e.key === "ArrowDown" && !open) {
      e.preventDefault();
      openBrowse();
      return;
    }
    onKeyDown?.(e);
  };

  return (
    <>
      <input
        ref={(el) => {
          inputRef.current = el;
          if (typeof ref === "function") ref(el);
          else if (ref) ref.current = el;
        }}
        className={(className ?? "") + (invalid ? " invalid" : "") + (readOnly ? " readonly" : "")}
        role="combobox"
        aria-expanded={open}
        value={text}
        placeholder={placeholder}
        readOnly={readOnly}
        onMouseDown={() => (readOnly ? onClickReadOnly?.() : open ? setOpen(false) : openBrowse())}
        onChange={(e) => {
          onTextChange(e.target.value);
          setBrowse(false);
          setOpen(true);
          setActive(0);
        }}
        onFocus={(e) => e.target.select()}
        onBlur={() => setOpen(false)}
        onKeyDown={handleKey}
      />
      {open && pos && items.length > 0 &&
        createPortal(
          <div
            ref={listRef}
            className={"combo-list" + (browse ? " browse" : "")}
            style={{
              left: pos.left,
              width: pos.width,
              maxHeight: Math.min(pos.room, browse ? 340 : 240),
              ...(pos.up ? { bottom: window.innerHeight - pos.top } : { top: pos.top }),
            }}
            onMouseDown={(e) => e.preventDefault()}
          >
            {!matches.length && create && <div className="combo-none">{create.none}</div>}
            {items.map((o, i) =>
              o.header ? (
                <div key={o.id} className="combo-header">{o.label}</div>
              ) : (
                <div
                  key={o.id}
                  className={"combo-item" + (i === active ? " active" : "") + (browse && o.depth === 1 ? " parent" : "") + (o.id === CREATE ? " create" : "")}
                  style={browse && o.depth ? { paddingLeft: 8 + (o.depth - 1) * 16 } : undefined}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(o)}
                >
                  <span className="ellipsis">{browse ? o.treeLabel ?? o.label : o.label}</span>
                  {o.hint && <span className="hint">{o.hint}</span>}
                </div>
              ),
            )}
          </div>,
          document.body,
        )}
    </>
  );
});
