import { useEffect, useMemo, useState } from "react";
import { addDays, addMonths, formatMoney, todayIso } from "@money/core";
import { balanceHistory, cashFlowForecast, type AccountSummary, type Db, type ForecastItem, type MonthFlow } from "@money/db";
import { Amount, formatDate, monthLabel } from "../format.tsx";
import { useAsync } from "../useAsync.ts";
import { BalanceChart, type DayEvent } from "../charts/BalanceChart.tsx";
import { AmountInput, amountOf } from "../components/AmountInput.tsx";
import { useRecurringActions } from "../components/useRecurringActions.tsx";
import { RowActions } from "../components/RowMenu.tsx";
import { t, tError, tn, tx } from "../i18n/index.ts";

interface Props {
  db: Db;
  version: number;
  accounts: AccountSummary[];
  onChanged: () => void;
}

interface Settings {
  /** null = default (open accounts other than investment accounts). */
  accountIds: string[] | null;
  months: number;
  /** Months of actual history shown before today; 0 = none. */
  historyMonths: number;
  includeOverdue: boolean;
  /** 0 = no estimate of unscheduled spending. */
  trendMonths: number;
  /** Warn when the forecast balance drops below this (cents). */
  threshold: number;
}

const KEY = "money.cashflow";
const DEFAULTS: Settings = { accountIds: null, months: 6, historyMonths: 3, includeOverdue: true, trendMonths: 0, threshold: 0 };
const PERIODS = [1, 3, 6, 12, 24, 36];
const HISTORY = [0, 3, 6, 12, 24];
const monthsLabel = (m: number) => tn(m, "mjesec", "mjeseca", "mjeseci");

function loadSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings> & { v?: number };
    // Before version 2 the defaults were 6 months back and 3 ahead, and they were saved with the
    // rest: still unchanged, they take the new defaults.
    if (!saved.v && saved.months === 3 && saved.historyMonths === 6) {
      saved.months = DEFAULTS.months;
      saved.historyMonths = DEFAULTS.historyMonths;
    }
    return { ...DEFAULTS, ...saved };
  } catch {
    return DEFAULTS;
  }
}

const axisFmt = new Intl.NumberFormat("hr-HR", { maximumFractionDigits: 0 });
const axis = (v: number) => axisFmt.format(v / 100);
const euro = (v: number) => formatMoney(v, "EUR");

/** Money's Cash Flow Forecast: where the balance is heading, from scheduled bills and deposits. */
export function CashFlow({ db, version, accounts, onChanged }: Props) {
  const today = todayIso();
  const [s, setS] = useState<Settings>(loadSettings);
  const [thresholdText, setThresholdText] = useState(() => formatMoney(loadSettings().threshold));
  useEffect(() => localStorage.setItem(KEY, JSON.stringify({ ...s, v: 2 })), [s]);
  const update = (p: Partial<Settings>) => setS((cur) => ({ ...cur, ...p }));

  const open = accounts.filter((a) => !a.closed);
  const selected = (s.accountIds ?? open.filter((a) => a.type !== "investment").map((a) => a.id))
    .filter((id) => open.some((a) => a.id === id));
  const toggle = (id: string) =>
    update({ accountIds: selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id] });

  const until = addMonths(today, s.months);
  const key = selected.join(",");
  const { data: f, error } = useAsync(
    () => cashFlowForecast(db, { accountIds: selected, today, until, includeOverdue: s.includeOverdue, trendMonths: s.trendMonths }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [db, version, key, until, s.includeOverdue, s.trendMonths, today]);
  const from = s.historyMonths ? addDays(addMonths(today, -s.historyMonths), 1) : today;
  const { data: hist } = useAsync(
    () => (s.historyMonths ? balanceHistory(db, selected, from, today) : Promise.resolve(null)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [db, version, key, from, today, s.historyMonths]);
  const actions = useRecurringActions({ db, version, accounts, onChanged });

  /** History (from..yesterday) followed by the forecast (today..until). */
  const chart = useMemo(() => {
    if (!f) return null;
    const past = hist ? hist.daily.slice(0, -1) : [];
    const values = [...past, ...f.daily];
    const start = hist ? hist.from : today;
    const events: DayEvent[][] = values.map(() => []);
    const t0 = Date.parse(start);
    const at = (d: string) => Math.round((Date.parse(d) - t0) / 86400000);
    for (const e of hist?.events ?? []) events[at(e.date)]?.push({ label: tx(e.label), amount: e.amount });
    for (const it of f.items) events[at(it.date)]?.push({ label: tx(it.payee ?? it.category ?? "—"), amount: it.amount });
    return { values, start, split: past.length, events };
  }, [f, hist, today]);

  /** Actual months, the current month (actual so far + forecast) and forecast months. */
  const monthRows = useMemo(() => {
    if (!f) return [];
    const cur = today.slice(0, 7);
    const rows: (MonthFlow & { kind: "actual" | "mixed" | "forecast" })[] =
      (hist?.months ?? []).filter((m) => m.month !== cur).map((m) => ({ ...m, kind: "actual" as const }));
    for (const m of f.months) {
      const h = m.month === cur ? hist?.months.find((x) => x.month === cur) : undefined;
      rows.push(h
        ? { ...m, inflow: m.inflow + h.inflow, outflow: m.outflow + h.outflow, kind: "mixed" }
        : { ...m, kind: m.month === cur ? "mixed" : "forecast" });
    }
    return rows;
  }, [f, hist, today]);

  const overdueCount = f?.items.filter((i) => i.overdue).length ?? 0;
  const inflow = f?.months.reduce((t, m) => t + m.inflow, 0) ?? 0;
  const outflow = f?.months.reduce((t, m) => t + m.outflow, 0) ?? 0;
  const low = f ? f.lowest.balance < s.threshold : false;

  return (
    <section className="view">
      <header className="view-header">
        <div>
          <h1>{t("Tijek novca")}</h1>
          <div className="sub">{s.trendMonths ? t("Prognoza salda iz ponavljajućih stavki i prosjeka prošlih mjeseci") : t("Prognoza salda iz ponavljajućih stavki")}</div>
        </div>
        <button className="btn primary" onClick={actions.create}>{t("+ Nova stavka")}</button>
      </header>

      <div className="filters cf-filters">
        <div className="filter-group">
          <span className="muted">{t("Računi:")}</span>
          {open.map((a) => (
            <label key={a.id} className="check chip">
              <input type="checkbox" checked={selected.includes(a.id)} onChange={() => toggle(a.id)} />
              {a.name}
            </label>
          ))}
        </div>
        <div className="filter-group">
        <span className="muted">{t("Povijest:")}</span>
        <div className="seg" aria-label={t("Povijest")}>
          {HISTORY.map((m) => (
            <button key={m} className={s.historyMonths === m ? "on" : ""} onClick={() => update({ historyMonths: m })}>
              {m === 0 ? t("bez") : m === 12 ? t("godina") : m === 24 ? t("2 godine") : t("{n} mj.", { n: m })}
            </button>
          ))}
        </div>
        </div>
        <div className="filter-group">
        <span className="muted">{t("Prognoza:")}</span>
        <div className="seg" aria-label={t("Razdoblje prognoze")}>
          {PERIODS.map((m) => (
            <button key={m} className={s.months === m ? "on" : ""} onClick={() => update({ months: m })}>
              {m === 24 ? t("2 godine") : m === 36 ? t("3 godine") : monthsLabel(m)}
            </button>
          ))}
        </div>
        </div>
        <div className="filter-group">
        <label className="check" title={t("Zakašnjele pojave računaju se kao da dospijevaju danas")}>
          <input type="checkbox" checked={s.includeOverdue} onChange={(e) => update({ includeOverdue: e.target.checked })} />
          {t("Zakašnjele")}{overdueCount ? ` (${overdueCount})` : ""}
        </label>
        <label className="check" title={t("Prosjek kategorija koje nisu pokrivene ponavljajućim stavkama")}>
          <input type="checkbox" checked={s.trendMonths > 0} onChange={(e) => update({ trendMonths: e.target.checked ? 6 : 0 })} />
          {t("Procjena ostale potrošnje")}
        </label>
        {s.trendMonths > 0 && (
          <select className="cell select" value={s.trendMonths} aria-label={t("Prosjek zadnjih mjeseci")}
            onChange={(e) => update({ trendMonths: Number(e.target.value) })}>
            {[3, 6, 12].map((m) => <option key={m} value={m}>{t("prosjek {n} mj.", { n: m })}</option>)}
          </select>
        )}
        </div>
        <div className="filter-group">
        <span className="muted">{t("Upozori ispod")}</span>
        <span className="threshold-input">
          <AmountInput value={thresholdText} ariaLabel={t("Upozori ispod salda")}
            onChange={(t) => {
              setThresholdText(t);
              const v = t.trim() ? amountOf(t) : 0;
              if (v !== null) update({ threshold: v });
            }} />
        </span>
        </div>
      </div>

      {error ? <p className="error">{tError(error)}</p> : null}
      {actions.error && <div className="form-error">{actions.error}</div>}
      <div className="scroll">
        {f && (
          <>
            <div className="kpis-row sensitive-nums">
              <div className="stat"><span className="label">{t("Saldo danas")}</span><span className="value">{euro(f.startBalance)}</span>
                <span className="muted delta">
                  {hist ? <>{t("za {period}:", { period: monthsLabel(s.historyMonths) })} <Amount cents={f.startBalance - hist.startBalance} /></> : formatDate(today)}
                </span></div>
              <div className="stat"><span className="label">{t("Predviđeni saldo")}</span><span className="value">{euro(f.endBalance)}</span>
                <span className="muted delta">{formatDate(until)} · <Amount cents={f.endBalance - f.startBalance} /></span></div>
              <div className={"stat" + (low ? " warn" : "")}><span className="label">{t("Najniži saldo")}</span>
                <span className="value">{low && <span aria-hidden="true">⚠ </span>}{euro(f.lowest.balance)}</span>
                <span className="muted delta">{formatDate(f.lowest.date)}{low ? ` · ${t("ispod praga upozorenja")}` : ""}</span></div>
              <div className="stat"><span className="label">{t("Priljevi / odljevi (prognoza)")}</span>
                <span className="value two-lines"><Amount cents={inflow} /><Amount cents={outflow} /></span>
                <span className="muted delta">{tn(f.items.length, "{n} stavka u razdoblju", "{n} stavke u razdoblju", "{n} stavki u razdoblju")}</span></div>
            </div>

            <div className="card sensitive-chart">
              <h2>{hist ? t("Saldo: povijest i prognoza") : t("Predviđeni saldo")}</h2>
              {chart && (
                <BalanceChart start={chart.start} values={chart.values} split={chart.split} threshold={s.threshold}
                  events={chart.events} format={euro} formatAxis={axis}
                  ariaLabel={t("Saldo od {from} do {to}", { from: formatDate(chart.start), to: formatDate(until) })} />
              )}
            </div>

            <div className="card">
              <h2>{t("Po mjesecima")}</h2>
              <div className="table">
                <div className="grid-head cfm-cols">
                  <span>{t("Mjesec")}</span>
                  <span className="num">{t("Priljevi")}</span>
                  <span className="num">{t("Odljevi")}</span>
                  <span className="num">{t("Neto")}</span>
                  <span className="num">{t("Saldo na kraju")}</span>
                </div>
                {monthRows.map((m) => (
                  <div key={m.month} className={"cfm-cols line" + (m.kind === "actual" ? " actual" : "")}>
                    <span>
                      {monthLabel(m.month)}
                      <span className="muted small-note"> {m.kind === "actual" ? t("stvarno") : m.kind === "mixed" ? (hist ? t("stvarno + prognoza") : t("prognoza od danas")) : t("prognoza")}</span>
                    </span>
                    <span className="num"><Amount cents={m.inflow} /></span>
                    <span className="num"><Amount cents={m.outflow} /></span>
                    <span className="num"><Amount cents={m.inflow + m.outflow} sensitive /></span>
                    <span className={"num" + (m.endBalance < s.threshold ? " low-balance" : "")}><Amount cents={m.endBalance} signed={false} sensitive /></span>
                  </div>
                ))}
              </div>
            </div>

            <div className="card">
              <h2>{t("Nadolazeće transakcije")}</h2>
              <div className="table">
                <div className="grid-head cf-cols">
                  <span>{t("Datum")}</span>
                  <span>{t("Primatelj")}</span>
                  <span>{t("Kategorija")}</span>
                  <span>{t("Račun")}</span>
                  <span className="num">{t("Iznos")}</span>
                  <span className="num">{t("Saldo")}</span>
                  <span />
                </div>
                <div className="cf-cols line cf-total">
                  <span />
                  <span>{t("Početni saldo")}</span>
                  <span /><span /><span />
                  <span className="num"><Amount cents={f.startBalance} signed={false} sensitive /></span>
                  <span />
                </div>
                {f.items.map((it) => (
                  <ItemRow key={it.key} it={it} threshold={s.threshold} actions={actions} />
                ))}
                <div className="cf-cols line cf-total">
                  <span />
                  <span>{t("Završni saldo")}</span>
                  <span /><span /><span />
                  <span className="num"><Amount cents={f.endBalance} signed={false} sensitive /></span>
                  <span />
                </div>
              </div>
              {s.trendMonths > 0 && (
                <p className="muted small-note">
                  {t("Procjena: mjesečni prosjek zadnjih {n} mjeseci za kategorije koje ne pokriva nijedna ponavljajuća stavka, upisan 1. u mjesecu (za tekući mjesec razmjerni ostatak danas). Prijenosi i već unesene ponavljajuće transakcije nisu uključeni.", { n: s.trendMonths })}
                </p>
              )}
            </div>
          </>
        )}
      </div>
      {actions.dialogs}
    </section>
  );
}

function ItemRow({ it, threshold, actions }: {
  it: ForecastItem; threshold: number; actions: ReturnType<typeof useRecurringActions>;
}) {
  const label = tx(it.payee ?? it.category ?? "") || t("stavka");
  const title = it.details?.map((d) => `${d.category}: ${formatMoney(d.amount)}`).join("\n");
  return (
    <div className={"cf-cols line" + (it.overdue ? " overdue" : "") + (it.source === "estimate" ? " estimate" : "")} title={title}>
      <span className="date">{formatDate(it.date)}</span>
      <span className="with-badges">
        <span className="ellipsis" title={title ? undefined : label}>{label}</span>
        {it.overdue && <span className="badge warn-badge" title={t("Rok {date}", { date: formatDate(it.dueDate) })}>{t("zakašnjelo")}</span>}
        {it.source === "entered" && <span className="badge" title={t("Već unesena transakcija s budućim datumom")}>{t("uneseno")}</span>}
      </span>
      <span className="ellipsis muted">{tx(it.category ?? "")}</span>
      <span className="ellipsis muted">{it.account}</span>
      <span className="num"><Amount cents={it.amount} /></span>
      <span className={"num" + (it.balance < threshold ? " low-balance" : "")}><Amount cents={it.balance} signed={false} sensitive /></span>
      {it.source === "scheduled" ? (
        <RowActions
          primary={it.isNext ? { label: t("Unesi"), onClick: () => actions.enter(it.recurringId!) } : null}
          items={[
            it.isNext && {
              label: t("Preskoči"),
              onClick: () => actions.skip({ id: it.recurringId!, instance: it.instance!, label, dueDate: it.dueDate, amount: it.amount }),
            },
            { label: t("Uredi samo ovu pojavu"), onClick: () => actions.editInstance(it.recurringId!, it.instance!), separator: it.isNext },
            { label: t("Uredi cijelu seriju (sve buduće pojave)"), onClick: () => actions.edit(it.recurringId!, label) },
          ]}
        />
      ) : <span />}
    </div>
  );
}
