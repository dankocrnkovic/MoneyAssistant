import { useRef } from "react";
import { t } from "../i18n/index.ts";

/** A search field; once something is typed, ✕ (or Esc) clears it. */
export function SearchField({ value, onChange, placeholder, small }: {
  value: string; onChange: (text: string) => void; placeholder: string; small?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const clear = () => {
    onChange("");
    ref.current?.focus();
  };
  return (
    <span className={"search-box" + (small ? " small" : "")}>
      <input ref={ref} className="search" placeholder={placeholder} aria-label={placeholder} value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || !value) return;
          e.preventDefault();
          clear();
        }} />
      {value && <button className="search-clear" onClick={clear} title={t("Obriši pretragu")} aria-label={t("Obriši pretragu")}>✕</button>}
    </span>
  );
}
