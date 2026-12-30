import { forwardRef, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { addDays, addMonths, formatDate, parseHrDate, todayIso, type IsoDate } from "@money/core";
import { getLang, t } from "../i18n/index.ts";

interface Props {
  /** Text as typed ("19.12.2026.", "5.1.27", "1912", "7" …). */
  value: string;
  onChange: (text: string) => void;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
  id?: string;
  /** Receives keys the calendar does not use (Enter/Esc when closed, +/- …). */
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
}

/** Calendar names per UI language; the week starts on Monday in both. */
const NAMES = {
  hr: {
    weekdays: ["Po", "Ut", "Sr", "Če", "Pe", "Su", "Ne"],
    months: ["siječanj", "veljača", "ožujak", "travanj", "svibanj", "lipanj", "srpanj", "kolovoz", "rujan", "listopad", "studeni", "prosinac"],
  },
  en: {
    weekdays: ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"],
    months: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
  },
};
const CAL_HEIGHT = 290;

const firstOfMonth = (d: IsoDate): IsoDate => `${d.slice(0, 7)}-01`;
/** 0 = Monday … 6 = Sunday. */
const weekday = (d: IsoDate) => (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7;

/**
 * Date field that keeps free typing (parsed with parseHrDate; "1208" is 12.8. of this year), shows
 * the whole date when it is left, and adds a calendar, opened with the 📅 button or Alt+↓. In the
 * calendar: arrows move by a day/week, PgUp/PgDn by a month, Enter picks, Esc closes.
 */
export const DateInput = forwardRef<HTMLInputElement, Props>(function DateInput(
  { value, onChange, ariaLabel, placeholder, className, id, onKeyDown },
  ref,
) {
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState<IsoDate>(todayIso());
  const [pos, setPos] = useState<{ left: number; top: number; up: boolean } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const selected = value.trim() ? parseHrDate(value) : null;
  const invalid = value.trim() !== "" && selected === null;
  const today = todayIso();

  // Follow the typed date (also +/- in the register) while the calendar is open.
  useEffect(() => {
    if (open && selected) setCursor(selected);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, open]);

  useLayoutEffect(() => {
    if (!open || !inputRef.current) return;
    const r = inputRef.current.getBoundingClientRect();
    const up = window.innerHeight - r.bottom < CAL_HEIGHT + 8;
    setPos({ left: Math.min(r.left, window.innerWidth - 250), top: up ? r.top : r.bottom, up });
  }, [open]);

  const show = () => {
    setCursor(selected ?? today);
    setOpen(true);
  };
  const pick = (d: IsoDate) => {
    onChange(formatDate(d));
    setOpen(false);
    inputRef.current?.focus();
  };

  const handleKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && e.altKey) {
      e.preventDefault();
      if (open) setOpen(false);
      else show();
      return;
    }
    if (open) {
      const move: Record<string, () => IsoDate> = {
        ArrowLeft: () => addDays(cursor, -1),
        ArrowRight: () => addDays(cursor, 1),
        ArrowUp: () => addDays(cursor, -7),
        ArrowDown: () => addDays(cursor, 7),
        PageUp: () => addMonths(cursor, -1),
        PageDown: () => addMonths(cursor, 1),
      };
      if (move[e.key]) {
        e.preventDefault();
        setCursor(move[e.key]());
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        pick(cursor);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        return;
      }
    }
    onKeyDown?.(e);
  };

  const month = firstOfMonth(cursor);
  const gridStart = addDays(month, -weekday(month));
  const days = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i));
  const lang = getLang();
  const names = NAMES[lang];
  // Croatian writes the year as an ordinal ("prosinac 2026."), English without the dot.
  const monthTitle = `${names.months[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}${lang === "hr" ? "." : ""}`;

  return (
    <span className="date-input">
      <input
        ref={(el) => {
          inputRef.current = el;
          if (typeof ref === "function") ref(el);
          else if (ref) ref.current = el;
        }}
        id={id}
        className={(className ?? "cell") + (invalid ? " invalid" : "")}
        aria-expanded={open}
        aria-label={ariaLabel}
        placeholder={placeholder}
        value={value}
        inputMode="decimal"
        onChange={(e) => onChange(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={() => {
          if (selected && value !== formatDate(selected)) onChange(formatDate(selected));
          setOpen(false);
        }}
        onKeyDown={handleKey}
      />
      <button
        type="button"
        className="cal-toggle"
        tabIndex={-1}
        title={t("Kalendar (Alt+↓)")}
        aria-label={t("Kalendar")}
        onMouseDown={(e) => {
          e.preventDefault();
          inputRef.current?.focus();
          if (open) setOpen(false);
          else show();
        }}
      >
        <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
          <rect x="1.5" y="3" width="13" height="11.5" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M1.5 6.5h13M5 1.5v3M11 1.5v3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
      {open && pos &&
        createPortal(
          <div
            className="cal"
            role="dialog"
            aria-label={t("Odabir datuma")}
            style={{ left: pos.left, ...(pos.up ? { bottom: window.innerHeight - pos.top + 2 } : { top: pos.top + 2 }) }}
            onMouseDown={(e) => e.preventDefault()}
          >
            <div className="cal-head">
              <button type="button" className="cal-nav" aria-label={t("Prethodni mjesec")} onClick={() => setCursor(addMonths(cursor, -1))}>‹</button>
              <span>{monthTitle}</span>
              <button type="button" className="cal-nav" aria-label={t("Sljedeći mjesec")} onClick={() => setCursor(addMonths(cursor, 1))}>›</button>
            </div>
            <div className="cal-grid">
              {names.weekdays.map((w) => <span key={w} className="cal-wd">{w}</span>)}
              {days.map((d) => (
                <button
                  key={d}
                  type="button"
                  className={"cal-day"
                    + (d.slice(0, 7) !== month.slice(0, 7) ? " other" : "")
                    + (d === today ? " today" : "")
                    + (d === selected ? " selected" : "")
                    + (d === cursor ? " cursor" : "")}
                  aria-label={formatDate(d)}
                  aria-pressed={d === selected}
                  onClick={() => pick(d)}
                >
                  {Number(d.slice(8))}
                </button>
              ))}
            </div>
            <div className="cal-foot">
              <button type="button" className="link" onClick={() => pick(today)}>{t("Danas")}</button>
              <span className="muted">←→↑↓ · PgUp/PgDn · Enter</span>
            </div>
          </div>,
          document.body,
        )}
    </span>
  );
});
