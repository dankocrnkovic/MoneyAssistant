import { forwardRef, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { evaluateAmount, formatMoney, isExpression, parseMoney, type Cents } from "@money/core";
import { t } from "../i18n/index.ts";

/** Amount from field text: plain number or calculator expression. */
export function amountOf(text: string): Cents | null {
  return isExpression(text) ? evaluateAmount(text) : parseMoney(text);
}

interface Props {
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  /** Receives keys the calculator does not use (Enter on a plain number, Escape when closed…). */
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  onFocus?: () => void;
}

const KEYS = ["7", "8", "9", "/", "4", "5", "6", "*", "1", "2", "3", "-", "0", ",", "±", "+", "C", "←", "="];

/**
 * Amount field with a Money-style calculator: type an expression ("12,50+7,30", "3*19,99")
 * and press Enter or leave the field to get the result, or open the keypad with ▾ / Alt+↓.
 */
export const AmountInput = forwardRef<HTMLInputElement, Props>(function AmountInput(
  { value, onChange, placeholder, ariaLabel, className, onKeyDown, onFocus },
  ref,
) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ right: number; top: number; up: boolean } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const invalid = value.trim() !== "" && amountOf(value) === null;

  useLayoutEffect(() => {
    if (!open || !inputRef.current) return;
    const r = inputRef.current.getBoundingClientRect();
    const up = window.innerHeight - r.bottom < 200;
    setPos({ right: window.innerWidth - r.right, top: up ? r.top : r.bottom, up });
  }, [open]);

  /** Replaces an expression by its result; returns true when something was evaluated. */
  const evaluate = (): boolean => {
    if (!isExpression(value)) return false;
    const r = evaluateAmount(value);
    if (r === null) return false;
    onChange(formatMoney(r));
    return true;
  };

  const press = (k: string) => {
    if (k === "C") onChange("");
    else if (k === "←") onChange(value.slice(0, -1));
    else if (k === "=") {
      evaluate();
      setOpen(false);
    } else if (k === "±") {
      const r = amountOf(value);
      if (r !== null) onChange(formatMoney(-r));
    } else onChange(value + k);
    inputRef.current?.focus();
  };

  const handleKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" && e.altKey) {
      e.preventDefault();
      setOpen((o) => !o);
      return;
    }
    if (e.key === "Enter" && (open || isExpression(value))) {
      // First Enter computes the result; the next one reaches the form (save).
      if (evaluate() || open) {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        return;
      }
    }
    if (e.key === "Escape" && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      return;
    }
    onKeyDown?.(e);
  };

  return (
    <span className="amount-input">
      <input
        ref={(el) => {
          inputRef.current = el;
          if (typeof ref === "function") ref(el);
          else if (ref) ref.current = el;
        }}
        className={(className ?? "cell num") + (invalid ? " invalid" : "")}
        aria-expanded={open}
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        inputMode="decimal"
        onChange={(e) => onChange(e.target.value)}
        onFocus={(e) => {
          e.target.select();
          onFocus?.();
        }}
        onBlur={() => {
          evaluate();
          setOpen(false);
        }}
        onKeyDown={handleKey}
      />
      <button
        type="button"
        className="calc-toggle"
        tabIndex={-1}
        title={t("Kalkulator (Alt+↓)")}
        aria-label={t("Kalkulator")}
        onMouseDown={(e) => {
          e.preventDefault();
          inputRef.current?.focus();
          setOpen((o) => !o);
        }}
      >
        ▾
      </button>
      {open && pos &&
        createPortal(
          <div
            className="calc"
            style={{ right: pos.right, ...(pos.up ? { bottom: window.innerHeight - pos.top + 2 } : { top: pos.top + 2 }) }}
            onMouseDown={(e) => e.preventDefault()}
          >
            <div className="calc-display" aria-live="polite">{value || "0"}</div>
            <div className="calc-keys">
              {KEYS.map((k) => (
                <button
                  key={k}
                  type="button"
                  className={"calc-key" + (k === "=" ? " eq" : "") + ("/*-+".includes(k) ? " op" : "") + (k === "C" || k === "←" ? " fn" : "")}
                  onClick={() => press(k)}
                >
                  {k === "*" ? "×" : k === "/" ? "÷" : k === "-" ? "−" : k}
                </button>
              ))}
            </div>
          </div>,
          document.body,
        )}
    </span>
  );
});
