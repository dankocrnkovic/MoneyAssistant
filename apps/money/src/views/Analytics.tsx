import { useMemo, useState } from "react";
import { addDays, addMonths, formatMoney, todayIso } from "@money/core";
import {
  analyticsBreakdown,
  analyticsRange,
  analyticsSeries,
  analyticsTransactions,
  MAX_CATEGORY_DEPTH,
  type AnalyticsFilter,
  type AnalyticsKind,
  type BreakdownRow,
  type Db,
} from "@money/db";
import { formatDate, monthLabel } from "../format.tsx";
import { getLang, t, tx } from "../i18n/index.ts";
import { useAsync } from "../useAsync.ts";
import { SearchField } from "../components/SearchField.tsx";
import { BarChart, Sparkline } from "../charts/BarChart.tsx";

export type AnalyticsTab = "categories" | "payees";

export interface AnalyticsSelection {
  type: "category" | "payee";
  id: string;
  name: string;
  /** For categories: 1 = top-level, 2 and 3 = subcategories. */
  depth?: 1 | 2 | 3;
}

interface Props {
  db: Db;
  version: number;
  initialTab?: AnalyticsTab;
  initialSelection?: AnalyticsSelection | null;
}

const MONTH_SHORT_HR = ["sij", "velj", "ožu", "tra", "svi", "lip", "srp", "kol", "ruj", "lis", "stu", "pro"];
const MONTH_SHORT_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthShort = (i: number) => (getLang() === "hr" ? MONTH_SHORT_HR : MONTH_SHORT_EN)[i];
const euro = (v: number) => formatMoney(v, "EUR");
const axisFmt = new Intl.NumberFormat("hr-HR", { maximumFractionDigits: 0 });
const axis = (v: number) => axisFmt.format(v / 100);

interface Range {
  from: string;
  to: string;
  /** What one bar of the chart is. */
  unit: "day" | "month";
  /** The days or months of the range (none for all time). */
  periods: string[];
  label: string;
}

function monthsFrom(start: string, n: number): string[] {
  return Array.from({ length: n }, (_, i) => addMonths(`${start}-01`, i).slice(0, 7));
}

function dayRange(from: string, to: string, label: string): Range {
  const periods: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) periods.push(d);
  return { from, to, unit: "day", periods, label };
}

/** A whole month ("YYYY-MM") by its days. */
const monthRange = (m: string) => dayRange(`${m}-01`, addDays(addMonths(`${m}-01`, 1), -1), monthLabel(m));

/** "YYYY-MM-DD" or "YYYY-MM" as shown to the user. */
const periodLabel = (p: string) => (p.length === 10 ? formatDate(p) : monthLabel(p));

type Mode = "last30" | "last12" | "year" | "all";

/**
 * The chosen period and the one it is compared with ("all" has none): the 30 days or 12 months
 * before, the year before, or the same month (1-12) of the year before.
 */
function buildRanges(mode: Mode, year: number, month: number | null, today: string): { cur: Range; prev: Range | null } {
  if (mode === "all") {
    return { cur: { from: "1900-01-01", to: "2999-12-31", unit: "month", periods: [], label: t("Sve vrijeme") }, prev: null };
  }
  if (mode === "last30") {
    const mk = (to: string) => {
      const from = addDays(to, -29);
      return dayRange(from, to, `${formatDate(from)} – ${formatDate(to)}`);
    };
    return { cur: mk(today), prev: mk(addDays(today, -30)) };
  }
  if (mode === "year" && month !== null) {
    const mk = (y: number) => monthRange(`${y}-${String(month).padStart(2, "0")}`);
    return { cur: mk(year), prev: mk(year - 1) };
  }
  if (mode === "year") {
    const mk = (y: number): Range => ({ from: `${y}-01-01`, to: `${y}-12-31`, unit: "month", periods: monthsFrom(`${y}-01`, 12), label: String(y) });
    return { cur: mk(year), prev: mk(year - 1) };
  }
  const end = today.slice(0, 7);
  const start = addMonths(`${end}-01`, -11).slice(0, 7);
  const mk = (s: string): Range => {
    const months = monthsFrom(s, 12);
    return { from: `${months[0]}-01`, to: `${months[11]}-31`, unit: "month", periods: months, label: `${monthLabel(months[0])} – ${monthLabel(months[11])}` };
  };
  return { cur: mk(start), prev: mk(addMonths(`${start}-01`, -12).slice(0, 7)) };
}

function pct(cur: number, prev: number): string | null {
  if (!prev) return null;
  const p = ((cur - prev) / Math.abs(prev)) * 100;
  return `${p > 0 ? "▲" : p < 0 ? "▼" : ""} ${Math.abs(p).toLocaleString("hr-HR", { maximumFractionDigits: 0 })} %`;
}

export function Analytics({ db, version, initialTab = "categories", initialSelection = null }: Props) {
  const today = todayIso();
  const [tab, setTab] = useState<AnalyticsTab>(initialSelection?.type === "payee" ? "payees" : initialTab);
  const [kind, setKind] = useState<AnalyticsKind>("expense");
  const [mode, setMode] = useState<Mode>("last12");
  const [year, setYear] = useState(Number(today.slice(0, 4)));
  /** One month (1-12) of the chosen year; null = the whole year. */
  const [yearMonth, setYearMonth] = useState<number | null>(null);
  const [trail, setTrail] = useState<AnalyticsSelection[]>(initialSelection ? [initialSelection] : []);
  /** The bar clicked in the chart (a month or a day): only its transactions are listed. */
  const [picked, setPicked] = useState<string | null>(null);
  const [payeeSearch, setPayeeSearch] = useState("");
  const [showAllPayees, setShowAllPayees] = useState(false);
  const [showTable, setShowTable] = useState(false);

  const sel = trail.at(-1) ?? null;
  const lang = getLang();
  const { cur, prev } = useMemo(() => buildRanges(mode, year, yearMonth, today), [mode, year, yearMonth, today, lang]);
  const base = (r: { from: string; to: string }): AnalyticsFilter => ({
    kind, from: r.from, to: r.to,
    categoryId: sel?.type === "category" ? sel.id : null,
    payeeId: sel?.type === "payee" ? sel.id : null,
  });
  const fCur = base(cur);
  const fPrev = prev ? base(prev) : null;
  const key = [db, version, kind, cur.from, cur.to, sel?.id];

  const { data: range } = useAsync(() => analyticsRange(db), [db, version]);
  const { data: curSeries } = useAsync(() => analyticsSeries(db, fCur, cur.unit), key);
  const { data: prevSeries } = useAsync(async () => (fPrev ? analyticsSeries(db, fPrev, cur.unit) : []), key);
  const { data: yearly } = useAsync(() => analyticsSeries(db, { ...fCur, from: "1900-01-01", to: "2999-12-31" }, "year"), key);

  // Primary breakdown: categories (top-level or those directly below the selected one) or payees.
  const primaryBy: "category" | "payee" | null =
    tab === "categories" ? (sel && (sel.type === "payee" || sel.depth === MAX_CATEGORY_DEPTH) ? null : "category") : sel ? null : "payee";
  // Secondary breakdown for a selection: payees of a category, categories of a payee.
  const secondaryBy: "category" | "payee" | null = sel ? (sel.type === "category" ? "payee" : "category") : null;
  const { data: primary } = useAsync(async () => (primaryBy ? analyticsBreakdown(db, fCur, primaryBy, cur.unit) : []), [...key, primaryBy]);
  const { data: primaryPrev } = useAsync(async () => (primaryBy && fPrev ? analyticsBreakdown(db, fPrev, primaryBy) : []), [...key, primaryBy]);
  const { data: secondary } = useAsync(async () => (secondaryBy ? analyticsBreakdown(db, fCur, secondaryBy, cur.unit) : []), [...key, secondaryBy]);
  const { data: secondaryPrev } = useAsync(async () => (secondaryBy && fPrev ? analyticsBreakdown(db, fPrev, secondaryBy) : []), [...key, secondaryBy]);
  // A subcategory without any of its own has nothing to break down.
  const onlyItself = sel?.type === "category" && (sel.depth ?? 1) > 1 && (primary ?? []).every((r) => r.id === sel.id);
  const txnRange = !picked ? cur : cur.unit === "day" ? { from: picked, to: picked } : { from: `${picked}-01`, to: `${picked}-31` };
  const showTxns = !!sel || !!picked;
  const { data: txns } = useAsync(async () => (showTxns ? analyticsTransactions(db, base(txnRange), 300) : []),
    [...key, picked, showTxns]);

  const all = mode === "all";
  const daily = cur.unit === "day";
  const valueOf = (series: typeof curSeries, p: string | undefined) => series?.find((x) => x.period === p)?.value ?? 0;
  // Bars side by side: February of a leap year has one more day than the one it is compared with.
  const bars = Array.from({ length: Math.max(cur.periods.length, prev?.periods.length ?? 0) }, (_, i) => i);
  const curValues = bars.map((i) => valueOf(curSeries, cur.periods[i]));
  const prevValues = bars.map((i) => valueOf(prevSeries, prev?.periods[i]));
  const barLabel = (r: Range, i: number) => (r.periods[i] ? periodLabel(r.periods[i]) : "—");
  const total = (curSeries ?? []).reduce((s, p) => s + p.value, 0);
  const prevTotal = prevValues.reduce((s, v) => s + v, 0);
  const count = curSeries?.reduce((s, p) => s + p.count, 0) ?? 0;
  // All time: from the first month with data under the current filter up to this month.
  const firstMonth = curSeries?.[0]?.period ?? today.slice(0, 7);
  const firstDataYear = Number(firstMonth.slice(0, 4));
  const thisYear = Number(today.slice(0, 4));
  const spanMonths = (thisYear - firstDataYear) * 12 + Number(today.slice(5, 7)) - Number(firstMonth.slice(5, 7)) + 1;
  // Days or months of the period up to today, for the average.
  const elapsed = all ? Math.max(1, spanMonths)
    : daily ? cur.periods.filter((d) => d <= today).length || cur.periods.length
      : mode === "year" && year === thisYear ? Number(today.slice(5, 7)) : 12;
  const peak = curValues.reduce((best, v, i) => (v > best.v ? { v, i } : best), { v: 0, i: -1 });
  const peakYear = (yearly ?? []).reduce<{ v: number; year: string | null }>(
    (best, p) => (p.value > best.v ? { v: p.value, year: p.period } : best), { v: 0, year: null });
  const spanYears = Array.from({ length: Math.max(1, thisYear - firstDataYear + 1) }, (_, i) => String(firstDataYear + i));
  // Sparkline points: days or months of the period, or years for all time.
  const trend = (r: BreakdownRow) => all
    ? spanYears.map((y) => Object.entries(r.periods).reduce((s, [m, v]) => (m.startsWith(y) ? s + v : s), 0))
    : cur.periods.map((p) => r.periods[p] ?? 0);

  const years: number[] = [];
  const firstYear = Number(range?.first?.slice(0, 4) ?? today.slice(0, 4));
  for (let y = Number(today.slice(0, 4)); y >= firstYear; y--) years.push(y);

  const select = (s: AnalyticsSelection) => {
    setTrail((t) => [...t, s]);
    setPicked(null);
  };
  const switchTab = (t: AnalyticsTab) => {
    setTab(t);
    setTrail([]);
    setPicked(null);
  };
  /** Another period; a year starts whole. */
  const show = (m: Mode, y = year) => {
    setMode(m);
    setYear(y);
    setYearMonth(null);
    setPicked(null);
  };

  const kindWord = kind === "expense" ? t("Rashodi") : t("Prihodi");
  const rowsFor = (rows: BreakdownRow[] | undefined, prevRows: BreakdownRow[] | undefined, by: "category" | "payee") => {
    let list = rows ?? [];
    if (by === "payee" && !sel) {
      const q = payeeSearch.trim().toLowerCase();
      if (q) list = list.filter((r) => r.name.toLowerCase().includes(q));
      else if (!showAllPayees) list = list.slice(0, 40);
    }
    return { list, prevMap: new Map((prevRows ?? []).map((r) => [r.id ?? "", r.value])) };
  };

  const breakdownTable = (title: string, rows: BreakdownRow[] | undefined, prevRows: BreakdownRow[] | undefined,
    by: "category" | "payee") => {
    const { list, prevMap } = rowsFor(rows, prevRows, by);
    const sum = (rows ?? []).reduce((s, r) => s + r.value, 0);
    const clickable = (r: BreakdownRow) => r.id !== null && !(sel?.type === "category" && by === "category" && r.id === sel.id);
    return (
      <div className="card">
        <div className="card-head">
          <h2>{title}</h2>
          {by === "payee" && !sel && (
            <SearchField small placeholder={t("Traži primatelja…")} value={payeeSearch} onChange={setPayeeSearch} />
          )}
        </div>
        <div className={"an-cols grid-head" + (all ? " no-prev" : "")}>
          <span>{by === "category" ? t("Kategorija") : t("Primatelj")}</span>
          <span className="num">{t("Iznos")}</span>
          <span>{t("Udio")}</span>
          {!all && <span className="num">{t("Prethodno")}</span>}
          {!all && <span className="num">{t("Promjena")}</span>}
          <span className="num">{t("Trans.")}</span>
          <span>{t("Trend")}</span>
        </div>
        {list.map((r) => {
          const p = prevMap.get(r.id ?? "") ?? 0;
          const share = sum ? r.value / sum : 0;
          return (
            <div
              key={r.id ?? "none"}
              className={"an-cols line" + (all ? " no-prev" : "") + (clickable(r) ? " clickable" : "")}
              onClick={() => clickable(r) && select({
                type: by, id: r.id!, name: r.name.replace(/ \(izravno\)$/, ""),
                depth: by === "category" ? (sel?.type === "category" ? ((sel.depth ?? 1) + 1) as 2 | 3 : 1) : undefined,
              })}
            >
              <span className="ellipsis">{tx(r.name)}</span>
              <span className="num">{euro(r.value)}</span>
              <span className="share">
                <span className="share-bar"><span style={{ width: `${Math.max(0, Math.min(1, share)) * 100}%` }} /></span>
                <span className="muted">{(share * 100).toLocaleString("hr-HR", { maximumFractionDigits: 1 })} %</span>
              </span>
              {!all && <span className="num muted">{p ? euro(p) : "—"}</span>}
              {!all && <span className="num muted">{pct(r.value, p) ?? t("novo")}</span>}
              <span className="num muted">{r.count}</span>
              <span><Sparkline values={trend(r)} /></span>
            </div>
          );
        })}
        {by === "payee" && !sel && !payeeSearch && !showAllPayees && (rows?.length ?? 0) > 40 && (
          <button className="link more" onClick={() => setShowAllPayees(true)}>{t("Prikaži sve ({n})", { n: rows!.length })}</button>
        )}
        {list.length === 0 && <p className="muted">{t("Nema podataka za odabrano razdoblje.")}</p>}
      </div>
    );
  };

  return (
    <section className="view">
      <header className="view-header">
        <div>
          <h1>{t("Analiza")}</h1>
          <div className="crumbs">
            <button className="link" onClick={() => { setTrail([]); setPicked(null); }}>
              {tab === "categories" ? t("Sve kategorije") : t("Svi primatelji")}
            </button>
            {trail.map((s, i) => (
              <span key={s.id}>
                {" › "}
                <button className="link" disabled={i === trail.length - 1} onClick={() => setTrail(trail.slice(0, i + 1))}>{s.name}</button>
              </span>
            ))}
          </div>
        </div>
      </header>

      <div className="filters">
        <div className="seg">
          <button className={tab === "categories" ? "on" : ""} onClick={() => switchTab("categories")}>{t("Kategorije")}</button>
          <button className={tab === "payees" ? "on" : ""} onClick={() => switchTab("payees")}>{t("Primatelji")}</button>
        </div>
        <div className="seg">
          <button className={kind === "expense" ? "on" : ""} onClick={() => { setKind("expense"); setTrail([]); }}>{t("Rashodi")}</button>
          <button className={kind === "income" ? "on" : ""} onClick={() => { setKind("income"); setTrail([]); }}>{t("Prihodi")}</button>
        </div>
        <div className="seg">
          <button className={mode === "last30" ? "on" : ""} onClick={() => show("last30")}>{t("Zadnjih 30 dana")}</button>
          <button className={mode === "last12" ? "on" : ""} onClick={() => show("last12")}>{t("Zadnjih 12 mj.")}</button>
          <button className={mode === "year" ? "on" : ""} onClick={() => show("year")}>{t("Godina")}</button>
          <button className={mode === "all" ? "on" : ""} onClick={() => show("all")}>{t("Sve vrijeme")}</button>
        </div>
        {mode === "year" && (
          <>
            <select className="cell select" aria-label={t("Godina")} value={year}
              onChange={(e) => { setYear(Number(e.target.value)); setPicked(null); }}>
              {years.map((y) => <option key={y} value={y}>{lang === "hr" ? `${y}.` : y}</option>)}
            </select>
            <select className="cell select" aria-label={t("Mjesec")} value={yearMonth ?? ""}
              onChange={(e) => { setYearMonth(Number(e.target.value) || null); setPicked(null); }}>
              <option value="">{t("Cijela godina")}</option>
              {monthsFrom(`${year}-01`, 12).map((m, i) => <option key={m} value={i + 1}>{monthLabel(m)}</option>)}
            </select>
          </>
        )}
        {prev && <span className="muted period-label">{t("uspoređeno s: {period}", { period: prev.label })}</span>}
      </div>

      <div className={"scroll" + (kind === "income" ? " sensitive-nums sensitive-chart" : "")}>
        <div className="kpis-row">
          <div className="stat"><span className="label">{kindWord} · {cur.label}</span><span className="value">{euro(total)}</span>
            <span className="muted delta">{all
              ? (curSeries?.length ? t("od {year}.", { year: firstDataYear }) : "")
              : t("{change} u odnosu na {amount}", { change: pct(total, prevTotal) ?? "—", amount: euro(prevTotal) })}</span></div>
          <div className="stat"><span className="label">{daily ? t("Dnevni prosjek") : t("Mjesečni prosjek")}</span><span className="value">{euro(Math.round(total / elapsed))}</span>
            <span className="muted delta">{all
              ? t("{amount} godišnje", { amount: euro(Math.round((total / elapsed) * 12)) })
              : t("prethodno {amount}", { amount: euro(Math.round(prevTotal / (prev?.periods.length || 1))) })}</span></div>
          {all ? (
            <div className="stat"><span className="label">{t("Najveća godina")}</span>
              <span className="value">{peakYear.year ? euro(peakYear.v) : "—"}</span>
              <span className="muted delta">{peakYear.year ? (lang === "hr" ? `${peakYear.year}.` : peakYear.year) : ""}</span></div>
          ) : (
            <div className="stat"><span className="label">{daily ? t("Najveći dan") : t("Najveći mjesec")}</span>
              <span className="value">{peak.i >= 0 ? euro(peak.v) : "—"}</span>
              <span className="muted delta">{peak.i >= 0 ? periodLabel(cur.periods[peak.i]) : ""}</span></div>
          )}
          <div className="stat"><span className="label">{t("Broj transakcija")}</span><span className="value">{count.toLocaleString("hr-HR")}</span>
            <span className="muted delta">{sel ? sel.name : tab === "categories" ? t("sve kategorije") : t("svi primatelji")}</span></div>
        </div>

        {!all && total === 0 && prevTotal === 0 && (yearly?.length ?? 0) > 0 && (
          <div className="banner">
            <span>{t("U razdoblju {period} nema podataka. Zadnji podaci su iz {year}.", { period: cur.label, year: yearly!.at(-1)!.period })}</span>
            <button className="btn primary" onClick={() => show("year", Number(yearly!.at(-1)!.period))}>
              {t("Prikaži {year}.", { year: yearly!.at(-1)!.period })}
            </button>
          </div>
        )}
        {prev && <div className="card">
          <div className="card-head">
            <h2>{daily ? t("Po danima") : t("Po mjesecima")}{sel ? ` · ${sel.name}` : ""}</h2>
            <span className="muted small-note">{daily ? t("Klik na dan prikazuje njegove transakcije.") : t("Klik na mjesec prikazuje njegove transakcije.")}</span>
            <button className="link" onClick={() => setShowTable((s) => !s)}>{showTable ? t("Graf") : t("Tablica")}</button>
          </div>
          {showTable ? (
            <div className="month-table">
              <div className="mt-row grid-head"><span>{daily ? t("Datum") : t("Mjesec")}</span><span className="num">{cur.label}</span><span className="num">{prev.label}</span><span className="num">{t("Promjena")}</span></div>
              {bars.map((i) => (
                <div key={i} className="mt-row line">
                  <span>{barLabel(cur, i)}</span>
                  <span className="num">{euro(curValues[i])}</span>
                  <span className="num muted">{euro(prevValues[i])}</span>
                  <span className="num muted">{pct(curValues[i], prevValues[i]) ?? "—"}</span>
                </div>
              ))}
            </div>
          ) : (
            <BarChart
              ariaLabel={daily ? t("{kind} po danima", { kind: kindWord }) : t("{kind} po mjesecima", { kind: kindWord })}
              categories={bars.map((i) => {
                const p = cur.periods[i] ?? prev.periods[i];
                return daily ? `${Number(p.slice(8))}.${Number(p.slice(5, 7))}.` : monthShort(Number(p.slice(5)) - 1);
              })}
              categoryTitles={bars.map((i) => t("{month} (usporedno: {prev})", { month: barLabel(cur, i), prev: barLabel(prev, i) }))}
              series={[
                { name: cur.label, color: "var(--series-1)", values: curValues },
                { name: prev.label, color: "var(--series-2)", values: prevValues },
              ]}
              format={euro}
              formatAxis={axis}
              onSelect={(i) => setPicked(cur.periods[i] === picked ? null : cur.periods[i] ?? null)}
            />
          )}
        </div>}

        <div className="card">
          <div className="card-head"><h2>{t("Po godinama")}{sel ? ` · ${sel.name}` : ""}</h2>
            <span className="muted small-note">{all ? t("Klik na godinu prikazuje tu godinu po mjesecima.") : t("Tekuća godina je nepotpuna.")}</span></div>
          <BarChart
            ariaLabel={t("{kind} po godinama", { kind: kindWord })}
            height={200}
            categories={(yearly ?? []).map((p) => p.period)}
            series={[{ name: kindWord, color: "var(--series-1)", values: (yearly ?? []).map((p) => p.value) }]}
            format={euro}
            formatAxis={axis}
            onSelect={(i) => show("year", Number(yearly![i].period))}
          />
        </div>

        {primaryBy && !onlyItself && breakdownTable(
          primaryBy === "payee" ? t("Primatelji") : sel ? t("Potkategorije · {name}", { name: sel.name }) : t("Kategorije"), primary, primaryPrev, primaryBy)}
        {secondaryBy && breakdownTable(secondaryBy === "payee" ? t("Primatelji · {name}", { name: sel!.name }) : t("Kategorije · {name}", { name: sel!.name }),
          secondary, secondaryPrev, secondaryBy)}

        {showTxns && (
          <div className="card">
            <div className="card-head">
              <h2>{t("Transakcije")}{` · ${picked ? periodLabel(picked) : cur.label}`}</h2>
              {picked && <button className="link" onClick={() => setPicked(null)}>{t("Cijelo razdoblje")}</button>}
            </div>
            <div className="tx-cols grid-head"><span>{t("Datum")}</span><span>{t("Primatelj")}</span><span>{t("Kategorija")}</span><span>{t("Bilješka")}</span><span>{t("Račun")}</span><span className="num">{t("Iznos")}</span></div>
            {(txns ?? []).map((t, i) => (
              <div key={t.id + i} className="tx-cols line">
                <span className="date">{formatDate(t.date)}</span>
                <span className="ellipsis">{t.payee}</span>
                <span className="ellipsis muted">{t.category}</span>
                <span className="ellipsis muted">{t.memo}</span>
                <span className="ellipsis muted">{t.account}</span>
                <span className="num">{euro(t.value)}</span>
              </div>
            ))}
            {txns?.length === 300 && <p className="muted">{t("Prikazano prvih 300.")}</p>}
          </div>
        )}
      </div>
    </section>
  );
}
