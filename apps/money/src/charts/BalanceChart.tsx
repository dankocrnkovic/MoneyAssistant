import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { addDays, formatDate, type IsoDate } from "@money/core";
import { getLang, t, tx } from "../i18n/index.ts";

export interface DayEvent {
  label: string;
  amount: number;
}

interface Props {
  /** Date of values[0]; one value per day. */
  start: IsoDate;
  values: number[];
  /**
   * Index of today: days before it are actual history (solid line), from it on the forecast
   * (dashed). 0 = no history, the whole line is the forecast and drawn solid.
   */
  split: number;
  /** Dashed warning line (e.g. 0 or a minimum balance); null = none. Shown when near the data. */
  threshold: number | null;
  /** What happens on each day (same indexing as values), shown in the tooltip. */
  events?: DayEvent[][];
  format: (v: number) => string;
  formatAxis: (v: number) => string;
  height?: number;
  ariaLabel: string;
  /** Tooltip text after the value (default: end-of-day balance). */
  valueLabel?: string;
  /** Name of the main line in the legend when there is no history/forecast split. */
  seriesLabel?: string;
  /** Second, quieter line (e.g. the amount invested), same indexing as values. */
  reference?: number[];
  referenceLabel?: string;
  /** Mark the lowest point of the forecast (default true). */
  showMin?: boolean;
}

const PAD = { top: 14, right: 12, bottom: 24, left: 64 };
const MONTHS_HR = ["sij", "velj", "ožu", "tra", "svi", "lip", "srp", "kol", "ruj", "lis", "stu", "pro"];
const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function niceStep(raw: number): number {
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

/** Step path (balances change at day boundaries) over indices [from, to]. */
function stepPath(values: number[], from: number, to: number, x: (i: number) => number, y: (v: number) => number): string {
  let d = `M${x(from)},${y(values[from])}`;
  for (let i = from + 1; i <= to; i++) d += `H${x(i)}V${y(values[i])}`;
  return d;
}

/**
 * Balance per day as a step line: actual history solid, forecast dashed, today marked. The
 * value axis fits the data (not forced to zero) so changes are visible; the threshold line is
 * included only when the balance comes near it. Crosshair tooltip per day.
 */
export function BalanceChart({
  start, values, split, threshold, events, format, formatAxis, height = 280, ariaLabel,
  valueLabel = t("saldo na kraju dana"), seriesLabel, reference, referenceLabel, showMin = true,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(700);
  const [hover, setHover] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  if (values.length < 2) return <div className="chart-empty" style={{ height }}>{t("Odaberi barem jedan račun.")}</div>;

  const n = values.length;
  const all = reference ? [...values, ...reference] : values;
  const dataMin = Math.min(...all);
  const dataMax = Math.max(...all);
  const dataSpan = Math.max(dataMax - dataMin, Math.abs(dataMax) * 0.02, 1000);
  // The threshold widens the scale only when the balance gets within half a range of it.
  const showThreshold = threshold !== null && threshold >= dataMin - dataSpan * 0.5 && threshold <= dataMax + dataSpan * 0.5;
  const lo0 = Math.min(dataMin, showThreshold ? threshold! : dataMin) - dataSpan * 0.06;
  const hi0 = Math.max(dataMax, showThreshold ? threshold! : dataMax) + dataSpan * 0.06;
  const step = niceStep((hi0 - lo0) / 4);
  const lo = Math.floor(lo0 / step) * step;
  const hi = Math.ceil(hi0 / step) * step;
  const plotW = Math.max(10, width - PAD.left - PAD.right);
  const plotH = height - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (plotW * i) / (n - 1);
  const y = (v: number) => PAD.top + plotH * (1 - (v - lo) / (hi - lo));
  const ticks: number[] = [];
  for (let t = lo; t <= hi + step / 2; t += step) ticks.push(t);

  const hasHistory = split > 0;
  const histPath = hasHistory ? stepPath(values, 0, Math.min(split - 1, n - 1), x, y) : "";
  const fcFrom = Math.max(0, split - 1);
  const fcPath = split < n ? stepPath(values, fcFrom, n - 1, x, y) : "";
  const area = `${stepPath(values, 0, n - 1, x, y)}V${PAD.top + plotH}H${x(0)}Z`;

  let minI = split;
  for (let i = split; i < n; i++) if (values[i] < values[minI]) minI = i;

  // Month labels at the first day of each month, thinned to fit.
  const months = getLang() === "hr" ? MONTHS_HR : MONTHS_EN;
  const labels: { i: number; text: string }[] = [];
  for (let i = 0; i < n; i++) {
    const d = addDays(start, i);
    if (i === 0 || d.endsWith("-01")) {
      const mm = d.slice(5, 7);
      labels.push({ i, text: months[Number(mm) - 1] + (mm === "01" || i === 0 ? ` ${d.slice(2, 4)}.` : "") });
    }
  }
  const shown: typeof labels = [];
  for (const l of labels) if (!shown.length || x(l.i) - x(shown[shown.length - 1].i) >= 46) shown.push(l);

  const onMove = (e: PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left) / r.width) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  const onKey = (e: KeyboardEvent<SVGRectElement>) => {
    const delta = { ArrowRight: 1, ArrowLeft: -1, PageDown: 30, PageUp: -30 }[e.key];
    if (delta) {
      e.preventDefault();
      setHover((h) => Math.max(0, Math.min(n - 1, (h ?? split) + delta)));
    }
  };

  const ev = hover !== null ? events?.[hover] ?? [] : [];
  return (
    <div className="chart" ref={wrapRef}>
      {!hasHistory && reference && (
        <div className="legend">
          <span className="legend-item"><svg width="18" height="8" aria-hidden="true"><line x1="0" x2="18" y1="4" y2="4" stroke="var(--series-1)" strokeWidth="2" /></svg>{seriesLabel ?? t("Vrijednost")}</span>
          <span className="legend-item"><svg width="18" height="8" aria-hidden="true"><line x1="0" x2="18" y1="4" y2="4" className="ref-line" /></svg>{referenceLabel ?? t("Usporedba")}</span>
        </div>
      )}
      {hasHistory && (
        <div className="legend">
          <span className="legend-item"><svg width="18" height="8" aria-hidden="true"><line x1="0" x2="18" y1="4" y2="4" stroke="var(--series-1)" strokeWidth="2" /></svg>{t("Stvarni saldo")}</span>
          <span className="legend-item"><svg width="18" height="8" aria-hidden="true"><line x1="0" x2="18" y1="4" y2="4" stroke="var(--series-1)" strokeWidth="2" strokeDasharray="4 3" /></svg>{t("Prognoza")}</span>
        </div>
      )}
      <svg width={width} height={height} role="img" aria-label={ariaLabel}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className={t === 0 ? "axis-base" : "grid"} />
            <text x={PAD.left - 8} y={y(t)} className="axis-label y-label" textAnchor="end" dominantBaseline="middle">{formatAxis(t)}</text>
          </g>
        ))}
        {shown.map((l) => (
          <text key={l.i} x={x(l.i)} y={height - 6} className="axis-label" textAnchor={l.i === 0 ? "start" : "middle"}>{l.text}</text>
        ))}
        <path d={area} className="balance-area" />
        {showThreshold && (
          <line x1={PAD.left} x2={width - PAD.right} y1={y(threshold!)} y2={y(threshold!)} className="threshold" />
        )}
        {hasHistory && (
          <>
            <line x1={x(split)} x2={x(split)} y1={PAD.top} y2={PAD.top + plotH} className="today-line" />
            <text x={x(split) + 4} y={PAD.top + 10} className="axis-label">{t("danas")}</text>
          </>
        )}
        {reference && <path d={stepPath(reference, 0, n - 1, x, y)} fill="none" className="ref-line" />}
        {histPath && <path d={histPath} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" />}
        {fcPath && (
          <path d={fcPath} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round"
            strokeDasharray={hasHistory ? "5 4" : undefined} />
        )}
        {showMin && split < n && (
          <circle cx={x(minI)} cy={y(values[minI])} r={4.5}
            className={"min-dot" + (threshold !== null && values[minI] < threshold ? " low" : "")} />
        )}
        {hover !== null && (
          <>
            <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + plotH} className="crosshair" />
            <circle cx={x(hover)} cy={y(values[hover])} r={4.5} className="hover-dot" />
          </>
        )}
        <rect
          x={PAD.left} y={PAD.top} width={plotW} height={plotH} fill="transparent" tabIndex={0}
          aria-label={t("Saldo po danima; strelicama lijevo i desno kroz dane, PgUp/PgDn po 30 dana")}
          style={{ outline: "none" }}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
          onFocus={() => setHover((h) => h ?? split)}
          onBlur={() => setHover(null)}
          onKeyDown={onKey}
        />
      </svg>
      {hover !== null && (
        <div className="tooltip" style={{
          left: Math.min(width - 240, Math.max(0, x(hover) + (x(hover) > width / 2 ? -250 : 14))),
          top: hasHistory || reference ? 30 : 4,
        }}>
          <div className="tt-title">{formatDate(addDays(start, hover))}{hasHistory && hover >= split ? ` · ${t("prognoza")}` : ""}</div>
          <div className="tt-row"><b>{format(values[hover])}</b><span className="muted">{valueLabel}</span></div>
          {reference && <div className="tt-row"><span>{format(reference[hover])}</span><span className="muted">{referenceLabel}</span></div>}
          {ev.slice(0, 6).map((e, k) => (
            <div key={k} className="tt-row tt-event">
              <span className="ellipsis">{tx(e.label)}</span>
              <span className={e.amount < 0 ? "amt neg" : "amt pos"}>{format(e.amount)}</span>
            </div>
          ))}
          {ev.length > 6 && <div className="muted tt-row">{t("… još {n}", { n: ev.length - 6 })}</div>}
        </div>
      )}
    </div>
  );
}
