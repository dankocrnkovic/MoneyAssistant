import { useLayoutEffect, useRef, useState } from "react";
import { t } from "../i18n/index.ts";

export interface BarSeries {
  name: string;
  /** CSS color (use the --series-N variables). */
  color: string;
  /** One value per category; null = no data. */
  values: (number | null)[];
}

interface Props {
  categories: string[];
  /** Optional longer label per category for the tooltip. */
  categoryTitles?: string[];
  series: BarSeries[];
  format: (v: number) => string;
  formatAxis: (v: number) => string;
  height?: number;
  onSelect?: (index: number) => void;
  ariaLabel: string;
}

const PAD = { top: 12, right: 8, bottom: 24, left: 56 };

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

/** Rounded top (4px), square at the baseline. */
function barPath(x: number, y: number, w: number, h: number): string {
  if (h <= 0) return "";
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/**
 * Grouped vertical bar chart with recessive grid, legend (for ≥2 series) and one tooltip per
 * category listing every series. Each category band is the hover/focus target.
 */
export function BarChart({ categories, categoryTitles, series, format, formatAxis, height = 240, onSelect, ariaLabel }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [hover, setHover] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const empty = all.every((v) => v === 0);
  const max = niceMax(Math.max(0, ...all));
  const min = Math.min(0, ...all);
  const lo = min < 0 ? -niceMax(-min) : 0;
  const plotW = Math.max(10, width - PAD.left - PAD.right);
  const plotH = height - PAD.top - PAD.bottom;
  const y = (v: number) => PAD.top + plotH * (1 - (v - lo) / (max - lo));
  const band = plotW / Math.max(1, categories.length);
  const groupW = Math.min(band * 0.72, 22 * series.length + 2 * (series.length - 1));
  const barW = (groupW - 2 * (series.length - 1)) / series.length;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => lo + (max - lo) * t);
  const labelEvery = Math.ceil(categories.length / Math.max(1, Math.floor(plotW / 44)));

  return (
    <div className="chart" ref={wrapRef}>
      {series.length > 1 && (
        <div className="legend">
          {series.map((s) => (
            <span key={s.name} className="legend-item">
              <span className="legend-key" style={{ background: s.color }} />
              {s.name}
            </span>
          ))}
        </div>
      )}
      {empty && <div className="chart-empty" style={{ height }}>{t("Nema podataka u ovom razdoblju.")}</div>}
      {!empty && <svg width={width} height={height} role="img" aria-label={ariaLabel}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} className={t === 0 ? "axis-base" : "grid"} />
            <text x={PAD.left - 8} y={y(t)} className="axis-label y-label" textAnchor="end" dominantBaseline="middle">
              {formatAxis(t)}
            </text>
          </g>
        ))}
        {categories.map((c, i) => {
          const x0 = PAD.left + band * i + (band - groupW) / 2;
          return (
            <g key={c + i}>
              {series.map((s, si) => {
                const v = s.values[i];
                if (v === null || v === 0) return null;
                const top = y(Math.max(v, 0));
                const h = Math.abs(y(v) - y(0));
                const x = x0 + si * (barW + 2);
                return v > 0 ? (
                  <path key={si} d={barPath(x, top, barW, h)} fill={s.color} opacity={hover === null || hover === i ? 1 : 0.55} />
                ) : (
                  <rect key={si} x={x} y={y(0)} width={barW} height={h} fill={s.color} opacity={0.5} />
                );
              })}
              {i % labelEvery === 0 && (
                <text x={PAD.left + band * i + band / 2} y={height - 6} className="axis-label" textAnchor="middle">{c}</text>
              )}
              <rect
                x={PAD.left + band * i}
                y={PAD.top}
                width={band}
                height={plotH}
                fill="transparent"
                tabIndex={0}
                aria-label={`${categoryTitles?.[i] ?? c}: ${series.map((s) => `${s.name} ${s.values[i] === null ? "—" : format(s.values[i]!)}`).join(", ")}`}
                style={{ cursor: onSelect ? "pointer" : "default", outline: "none" }}
                onPointerEnter={() => setHover(i)}
                onPointerLeave={() => setHover((h) => (h === i ? null : h))}
                onFocus={() => setHover(i)}
                onBlur={() => setHover(null)}
                onClick={() => onSelect?.(i)}
              />
            </g>
          );
        })}
      </svg>}
      {!empty && hover !== null && (
        <div
          className="tooltip"
          style={{
            left: Math.min(width - 170, Math.max(0, PAD.left + band * hover + band / 2 - 80)),
            top: series.length > 1 ? 28 : 4,
          }}
        >
          <div className="tt-title">{categoryTitles?.[hover] ?? categories[hover]}</div>
          {series.map((s) => (
            <div key={s.name} className="tt-row">
              <span className="tt-key" style={{ background: s.color }} />
              <b>{s.values[hover] === null ? "—" : format(s.values[hover]!)}</b>
              <span className="muted">{s.name}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Tiny trend line (no axes) for table rows. */
export function Sparkline({ values, width = 84, height = 22 }: { values: number[]; width?: number; height?: number }) {
  if (values.length < 2) return null;
  const max = Math.max(...values, 0);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * (width - 4) + 2},${height - 2 - ((v - min) / span) * (height - 4)}`);
  return (
    <svg width={width} height={height} aria-hidden="true">
      <polyline points={pts.join(" ")} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
