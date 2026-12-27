import { useState, type ReactNode } from "react";
import { addDays, addMonths, formatMoney, todayIso, type IsoDate } from "@money/core";
import {
  analyticsBreakdown,
  analyticsSeries,
  balanceHistory,
  cashFlowForecast,
  getBudgetMonth,
  listUpcoming,
  pendingAutoEntries,
  portfolioStart,
  portfolioValue,
  recentTransactions,
  type AccountSummary,
  type Db,
} from "@money/db";
import { Amount, formatDate, monthLabel } from "../format.tsx";
import { useAsync } from "../useAsync.ts";
import { BarChart } from "../charts/BarChart.tsx";
import { BalanceChart, type DayEvent } from "../charts/BalanceChart.tsx";
import { PortfolioValueChart } from "../charts/PortfolioValueChart.tsx";
import type { View } from "../Sidebar.tsx";
import { getLang, t, tError, textLocale, tn, tx } from "../i18n/index.ts";
import { accountTypeLabel } from "../components/AccountDialog.tsx";
import { AddExpenseDialog } from "../components/AddExpenseDialog.tsx";
import { Icon } from "../components/Icon.tsx";
import { rich } from "../components/Modal.tsx";

interface Props {
  db: Db;
  version: number;
  accounts: AccountSummary[];
  onNavigate: (v: View) => void;
  /** After a transaction was added here (refreshes every screen). */
  onChanged: () => void;
}

const MONTHS_SHORT_HR = ["sij", "velj", "ožu", "tra", "svi", "lip", "srp", "kol", "ruj", "lis", "stu", "pro"];
/** Croatian locative month names ("u prosincu"). */
const MONTHS_LOC_HR = ["siječnju", "veljači", "ožujku", "travnju", "svibnju", "lipnju", "srpnju", "kolovozu", "rujnu", "listopadu", "studenom", "prosincu"];
const monthName = (idx: number, month: "short" | "long") =>
  new Intl.DateTimeFormat(textLocale(), { month, timeZone: "UTC" }).format(new Date(Date.UTC(2000, idx, 15)));
/** Short month name in the UI language (0 = January). */
const monthShort = (idx: number) => (getLang() === "hr" ? MONTHS_SHORT_HR[idx] : monthName(idx, "short"));
/** Month name for "in <month>" phrases: Croatian locative, English plain name. */
const monthIn = (idx: number) => (getLang() === "hr" ? MONTHS_LOC_HR[idx] : monthName(idx, "long"));
const euro = (v: number) => formatMoney(v, "EUR");
const pctFmt = new Intl.NumberFormat("hr-HR", { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const axisFmt = new Intl.NumberFormat("hr-HR", { maximumFractionDigits: 0 });
const axis = (v: number) => axisFmt.format(v / 100);
const longDate = (d: Date) =>
  new Intl.DateTimeFormat(textLocale(), { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(d);

function greeting(): string {
  const h = new Date().getHours();
  return h < 10 ? t("Dobro jutro") : h < 18 ? t("Dobar dan") : t("Dobra večer");
}

/** The text with the first occurrence of the number n in bold. */
function boldCount(text: string, n: number): ReactNode {
  const s = String(n);
  const i = text.indexOf(s);
  return i < 0 ? text : <>{text.slice(0, i)}<b>{s}</b>{text.slice(i + s.length)}</>;
}

async function loadHome(db: Db, today: IsoDate, dayAccounts: string[]) {
  const monthStart = `${today.slice(0, 7)}-01`;
  const monthEnd = addDays(addMonths(monthStart, 1), -1);
  const from12 = addMonths(monthStart, -11);
  const avgFrom = addMonths(monthStart, -6);
  const prevEnd = addDays(monthStart, -1);
  const histFrom = addDays(addMonths(today, -3), 1);
  const [income, expense, catNow, catAvg, budget, upcoming, autoPending, recent, hist, forecast, portfolio, portfolioStartDate] = await Promise.all([
    analyticsSeries(db, { kind: "income", from: from12, to: today }, "month"),
    analyticsSeries(db, { kind: "expense", from: from12, to: today }, "month"),
    analyticsBreakdown(db, { kind: "expense", from: monthStart, to: today }, "category"),
    analyticsBreakdown(db, { kind: "expense", from: avgFrom, to: prevEnd }, "category"),
    getBudgetMonth(db, today.slice(0, 7)),
    listUpcoming(db),
    pendingAutoEntries(db, today),
    recentTransactions(db, today, 10),
    balanceHistory(db, dayAccounts, histFrom, today),
    cashFlowForecast(db, { accountIds: dayAccounts, today, until: addMonths(today, 3), includeOverdue: true, trendMonths: 0 }),
    portfolioValue(db),
    portfolioStart(db),
  ]);
  return { monthStart, monthEnd, from12, income, expense, catNow, catAvg, budget, upcoming, autoPending, recent, hist, forecast, portfolio, portfolioStart: portfolioStartDate };
}

/** Start page: the state of the money at a glance, with links into every screen. */
export function Home({ db, version, accounts, onNavigate, onChanged }: Props) {
  const [adding, setAdding] = useState(false);
  const today = todayIso();
  const open = accounts.filter((a) => !a.closed);
  const day = open.filter((a) => a.type !== "investment");
  const dayIds = day.map((a) => a.id);
  const { data, error } = useAsync(() => loadHome(db, today, dayIds), [db, version, today, dayIds.join(",")]);

  const month = today.slice(0, 7);
  const monthIdx = Number(month.slice(5, 7)) - 1;
  const total = open.reduce((s, a) => s + a.balance, 0);

  return (
    <section className="view">
      <header className="view-header home-header">
        <div className="home-title">
          <div>
            <h1>{greeting()}</h1>
            <div className="sub">{longDate(new Date(`${today}T12:00:00`))}</div>
          </div>
          <button className="btn home-add" onClick={() => setAdding(true)} title={t("Nova transakcija, upisana ili s fotografije računa")}>
            <Icon name="plus" size={15} /> {t("Dodaj transakciju")}
          </button>
        </div>
        <div className="balance-box sensitive-nums">
          <span className="label">{t("Ukupno na računima")}</span>
          <Amount cents={total + (data?.portfolio.value ?? 0)} currency="EUR" />
          {data?.portfolio.value ? (
            <span className="kpi-sub muted">{t("računi")} <Amount cents={total} signed={false} /> · {t("portfelj")} <Amount cents={data.portfolio.value} signed={false} /></span>
          ) : null}
        </div>
      </header>
      {error ? <p className="error">{tError(error)}</p> : null}
      <div className="scroll">
        {data && <HomeBody db={db} version={version} data={data} today={today} month={month} monthIdx={monthIdx} accounts={open} onNavigate={onNavigate} />}
      </div>
      {/* On a phone the add button floats above the bottom bar, within the thumb's reach. */}
      <button className="fab" onClick={() => setAdding(true)} title={t("Dodaj transakciju")} aria-label={t("Dodaj transakciju")}>
        <Icon name="plus" size={26} />
      </button>
      {adding && (
        <AddExpenseDialog db={db} accounts={accounts} onClose={() => setAdding(false)}
          onSaved={() => { setAdding(false); onChanged(); }} />
      )}
    </section>
  );
}

type HomeData = Awaited<ReturnType<typeof loadHome>>;

function HomeBody({ db, version, data: d, today, month, monthIdx, accounts, onNavigate }: {
  db: Db; version: number; data: HomeData; today: IsoDate; month: string; monthIdx: number; accounts: AccountSummary[]; onNavigate: (v: View) => void;
}) {
  // ----- key figures
  const valueOf = (list: { period: string; value: number }[], ym: string) => list.find((p) => p.period === ym)?.value ?? 0;
  const prevMonth = addMonths(d.monthStart, -1).slice(0, 7);
  const incomeNow = valueOf(d.income, month);
  const expenseNow = valueOf(d.expense, month);
  const dayBalance = d.hist.daily[d.hist.daily.length - 1] ?? 0;
  const ago30 = d.hist.daily[Math.max(0, d.hist.daily.length - 31)] ?? dayBalance;
  const budgetPlan = -d.budget.expense.plan;
  const budgetUsed = -d.budget.expense.covered;
  const eomIndex = Math.round((Date.parse(d.monthEnd) - Date.parse(today)) / 86400000);
  const eomBalance = d.forecast.daily[Math.min(eomIndex, d.forecast.daily.length - 1)] ?? dayBalance;
  const restOfMonth = d.forecast.items.filter((i) => i.date <= d.monthEnd && i.source === "scheduled");
  const restNet = restOfMonth.reduce((s, i) => s + i.amount, 0);

  // ----- alerts
  const overdue = d.upcoming.filter((b) => b.dueDate < today);
  const overBudget = d.budget.lines.filter((l) => l.kind === "expense" && l.actual !== null && -l.actual > -l.monthlyBudget && l.monthlyBudget !== 0);
  // Warn about the coming month only, though the chart looks further ahead.
  const monthAhead = Math.round((Date.parse(addMonths(today, 1)) - Date.parse(today)) / 86400000);
  const low = d.forecast.daily.slice(0, monthAhead + 1).reduce<{ balance: number; date: IsoDate } | null>(
    (min, b, i) => (b < 0 && (!min || b < min.balance) ? { balance: b, date: addDays(today, i) } : min), null);

  // ----- cash flow chart: 3 months of history + 3 months forecast
  const past = d.hist.daily.slice(0, -1);
  const values = [...past, ...d.forecast.daily];
  const events: DayEvent[][] = values.map(() => []);
  const t0 = Date.parse(d.hist.from);
  const at = (date: string) => Math.round((Date.parse(date) - t0) / 86400000);
  for (const e of d.hist.events) events[at(e.date)]?.push({ label: tx(e.label), amount: e.amount });
  for (const it of d.forecast.items) events[at(it.date)]?.push({ label: tx(it.payee ?? it.category ?? "—"), amount: it.amount });

  // ----- income vs expense, 12 months
  const months12 = Array.from({ length: 12 }, (_, i) => addMonths(d.from12, i).slice(0, 7));
  const inc12 = months12.map((m) => valueOf(d.income, m));
  const exp12 = months12.map((m) => valueOf(d.expense, m));
  const full = months12.slice(0, -1);
  const avgInc = full.reduce((s, m) => s + valueOf(d.income, m), 0) / full.length;
  const avgExp = full.reduce((s, m) => s + valueOf(d.expense, m), 0) / full.length;
  const savingRate = avgInc > 0 ? (avgInc - avgExp) / avgInc : null;

  // ----- categories this month vs 6-month average
  const avgById = new Map(d.catAvg.map((r) => [r.id, r.value / 6]));
  const cats = d.catNow.filter((r) => r.value > 0).slice(0, 7);
  const catMax = Math.max(1, ...cats.map((r) => Math.max(r.value, avgById.get(r.id) ?? 0)));

  // ----- budget items nearest to (or over) their plan
  const budgetRows = d.budget.lines
    .filter((l) => l.kind === "expense" && l.actual !== null && l.monthlyBudget !== 0)
    .map((l) => ({ l, used: -(l.actual ?? 0), plan: -l.monthlyBudget }))
    .sort((a, b) => b.used / b.plan - a.used / a.plan)
    .slice(0, 6);

  const soon = d.upcoming.filter((b) => b.dueDate <= addDays(today, 14)).slice(0, 8);

  return (
    <div className="home">
      {(overdue.length > 0 || d.autoPending.length > 0 || overBudget.length > 0 || low) && (
        <div className="alerts">
          {overdue.length > 0 && (
            <button className="alert" onClick={() => onNavigate({ kind: "upcoming" })}>
              <span className="alert-icon warn" aria-hidden="true">!</span>
              {boldCount(tn(overdue.length, "zakašnjela stavka", "zakašnjele stavke", "zakašnjelih stavki"), overdue.length)}
            </button>
          )}
          {d.autoPending.length > 0 && (
            <button className="alert" onClick={() => onNavigate({ kind: "upcoming" })}>
              <span className="alert-icon" aria-hidden="true">↻</span>
              {boldCount(t("{n} za automatski unos", { n: d.autoPending.length }), d.autoPending.length)}
            </button>
          )}
          {overBudget.length > 0 && (
            <button className="alert" onClick={() => onNavigate({ kind: "budget" })}>
              <span className="alert-icon neg" aria-hidden="true">!</span>
              {overBudget.length > 3
                ? t("Budžet prekoračen: {names} i još {n}", { names: overBudget.slice(0, 3).map((l) => l.name).join(", "), n: overBudget.length - 3 })
                : t("Budžet prekoračen: {names}", { names: overBudget.map((l) => l.name).join(", ") })}
            </button>
          )}
          {low && (
            <button className="alert" onClick={() => onNavigate({ kind: "cashflow" })}>
              <span className="alert-icon neg" aria-hidden="true">!</span>
              {rich(t("Prognoza: saldo pada na {amount} ({date})"), {
                amount: <span className="sensitive">{euro(low.balance)}</span>, date: formatDate(low.date),
              })}
            </button>
          )}
        </div>
      )}

      <div className="kpis-row">
        <Tile sensitive label={t("Tekući računi")} value={euro(dayBalance)} onClick={() => onNavigate({ kind: "cashflow" })}>
          {t("u zadnjih 30 dana")} <Amount cents={dayBalance - ago30} />
        </Tile>
        <Tile sensitive label={t("Prihodi u {month}", { month: monthIn(monthIdx) })} value={euro(incomeNow)}
          onClick={() => onNavigate({ kind: "analytics", nonce: Date.now() })}>
          {t("prošli mjesec {amount}", { amount: euro(valueOf(d.income, prevMonth)) })}
        </Tile>
        <Tile label={t("Rashodi u {month}", { month: monthIn(monthIdx) })} value={euro(expenseNow)} onClick={() => onNavigate({ kind: "budget" })}>
          {budgetPlan > 0
            ? t("budžet {used} od {plan} ({pct} %)", { used: euro(budgetUsed), plan: euro(budgetPlan), pct: Math.round((budgetUsed / budgetPlan) * 100) })
            : t("prošli mjesec {amount}", { amount: euro(valueOf(d.expense, prevMonth)) })}
        </Tile>
        <Tile sensitive label={t("Saldo na kraju mjeseca")} value={euro(eomBalance)} onClick={() => onNavigate({ kind: "cashflow" })}>
          {t("prognoza · još {items}, neto", { items: tn(restOfMonth.length, "stavka", "stavke", "stavki") })} <Amount cents={restNet} />
        </Tile>
      </div>

      <div className="home-grid">
        <Card title={t("Tijek novca")} sub={t("zadnja 3 mjeseca i prognoza za iduća 3")} span={7}
          link={{ label: t("Tijek novca"), onClick: () => onNavigate({ kind: "cashflow" }) }}>
          <div className="sensitive-chart"><BalanceChart start={d.hist.from} values={values} split={past.length} threshold={0} events={events}
            format={euro} formatAxis={axis} height={240} ariaLabel={t("Saldo tekućih računa: zadnja 3 mjeseca i prognoza za iduća 3")} /></div>
        </Card>

        <Card title={t("Prihodi i rashodi")} sub={t("zadnjih 12 mjeseci, tekući do danas")} span={5}
          link={{ label: t("Analiza"), onClick: () => onNavigate({ kind: "analytics", nonce: Date.now() }) }}>
          <div className="sensitive-chart"><BarChart
            categories={months12.map((m) => monthShort(Number(m.slice(5, 7)) - 1))}
            categoryTitles={months12.map((m) => (m === month ? t("{month} (do danas)", { month: monthLabel(m) }) : monthLabel(m)))}
            series={[
              { name: t("Prihodi"), color: "var(--series-1)", values: inc12 },
              { name: t("Rashodi"), color: "var(--series-2)", values: exp12 },
            ]}
            format={euro}
            formatAxis={axis}
            height={212}
            ariaLabel={t("Prihodi i rashodi po mjesecima, zadnjih 12 mjeseci")}
          /></div>
          <div className="muted small-note home-note">
            {rich(t("Prosjek 11 punih mjeseci: prihodi {income} · rashodi {expense}"), {
              income: <span className="sensitive">{euro(Math.round(avgInc))}</span>, expense: euro(Math.round(avgExp)),
            })}
            {savingRate !== null && <> · {t("ušteda {pct} %", { pct: Math.round(savingRate * 100) })}</>}
          </div>
        </Card>

        <Card title={t("Rashodi u {month} po kategorijama", { month: monthIn(monthIdx) })} sub={t("u usporedbi s prosjekom zadnjih 6 mjeseci")} span={4}>
          {cats.length === 0 && <p className="muted">{t("Ovaj mjesec još nema rashoda.")}</p>}
          {cats.map((r) => {
            const avg = avgById.get(r.id) ?? 0;
            const above = avg > 0 && r.value > avg * 1.2;
            return (
              <button key={r.id ?? r.name} className="hbar-row" onClick={() => r.id && onNavigate({ kind: "analytics", categoryId: r.id, nonce: Date.now() })}>
                <span className="hbar-top">
                  <span className="ellipsis">{tx(r.name)}</span>
                  <span className="num"><b>{euro(r.value)}</b></span>
                </span>
                <span className="hbar-track">
                  <span className="hbar-fill" style={{ width: `${(r.value / catMax) * 100}%` }} />
                  {avg > 0 && <span className="hbar-avg" style={{ left: `${(avg / catMax) * 100}%` }} title={t("Prosjek {amount}", { amount: euro(Math.round(avg)) })} />}
                </span>
                <span className={"hbar-sub" + (above ? " above" : "")}>
                  {t("prosjek {amount}", { amount: euro(Math.round(avg)) })}{above && ` · ${t("iznad prosjeka")}`}
                </span>
              </button>
            );
          })}
        </Card>

        <Card title={t("Budžet")} sub={monthLabel(month)} span={4} link={{ label: t("Budžet"), onClick: () => onNavigate({ kind: "budget" }) }}>
          {budgetRows.length === 0 && <p className="muted">{t("Nema stavki budžeta s kategorijom.")}</p>}
          {budgetRows.map(({ l, used, plan }) => {
            const over = used > plan;
            return (
              <div key={l.itemId} className="mini-budget">
                <span className="hbar-top">
                  <span className="ellipsis">{l.name}</span>
                  <span className="num"><b>{euro(used)}</b> <span className="muted">/ {euro(plan)}</span></span>
                </span>
                <span className="bar"><span className={"fill" + (over ? " over" : "")} style={{ width: `${Math.min(used / plan, 1) * 100}%` }} /></span>
              </div>
            );
          })}
          <div className="muted small-note home-note">
            {rich(t("Ukupno {used} od {plan} · prihodi {income} od plana {incomePlan}"), {
              used: euro(budgetUsed), plan: euro(budgetPlan),
              income: <span className="sensitive">{euro(d.budget.income.actual)}</span>,
              incomePlan: <span className="sensitive">{euro(d.budget.income.plan)}</span>,
            })}
          </div>
        </Card>

        <Card title={t("Nadolazeće")} sub={t("sljedećih 14 dana i zakašnjelo")} span={4}
          link={{ label: t("Sve"), onClick: () => onNavigate({ kind: "upcoming" }) }}>
          {soon.length === 0 && <p className="muted">{t("Ništa ne dospijeva u sljedeća dva tjedna.")}</p>}
          {soon.map((b) => (
            <div key={b.id} className={"home-list-row" + (b.dueDate < today ? " overdue" : "")}>
              <span className="date">{formatDate(b.dueDate)}</span>
              <span className="ellipsis">{b.payee ?? tx(b.category ?? "")}</span>
              <span className="num"><Amount cents={b.amount} /></span>
            </div>
          ))}
        </Card>

        {d.portfolioStart && (
          <Card title={t("Portfelj")} sub={t("vrijednost i uloženo")} span={7}
            link={{ label: t("Portfelj"), onClick: () => onNavigate({ kind: "portfolio" }) }}>
            <div className="pf-summary sensitive">
              <span className="pf-summary-value">{euro(d.portfolio.value)}</span>
              <span className={d.portfolio.value - d.portfolio.cost < 0 ? "amt neg" : "amt pos"}>
                {d.portfolio.value - d.portfolio.cost >= 0 ? "+" : ""}{euro(d.portfolio.value - d.portfolio.cost)}
                {d.portfolio.cost > 0 && ` (${pctFmt.format(((d.portfolio.value - d.portfolio.cost) / d.portfolio.cost) * 100)} %)`}
              </span>
              <span className="muted small-note">
                {t("prema uloženih {amount}", { amount: euro(d.portfolio.cost) })}
                {d.portfolio.missingPrices ? ` · ${t("bez cijene: {n}", { n: d.portfolio.missingPrices })}` : ""}
              </span>
            </div>
            <div className="sensitive-chart"><PortfolioValueChart db={db} version={version} height={190} /></div>
          </Card>
        )}

        <Card title={t("Računi")} span={5}>
          {accounts.map((a) => (
            <button key={a.id} className="home-list-row account-row" onClick={() => onNavigate({ kind: "account", id: a.id })}>
              <span className="ellipsis">{a.name}</span>
              <span className="ellipsis muted">{accountTypeLabel(a.type)}</span>
              <span className="num"><Amount cents={a.balance} sensitive /></span>
            </button>
          ))}
          {d.portfolio.value !== 0 && (
            <button className="home-list-row account-row" onClick={() => onNavigate({ kind: "portfolio" })}>
              <span className="ellipsis">{t("Portfelj")}</span>
              <span className="muted">{t("dionice, štednja")}</span>
              <span className="num"><Amount cents={d.portfolio.value} sensitive /></span>
            </button>
          )}
        </Card>

        <Card title={t("Zadnje transakcije")} span={12}>
          {d.recent.map((tr) => (
            <button key={tr.id} className="home-list-row recent" onClick={() => onNavigate({ kind: "account", id: tr.accountId })}>
              <span className="date">{formatDate(tr.date)}</span>
              <span className="ellipsis">{tr.payee ?? "—"}</span>
              <span className="ellipsis muted">{tx(tr.category ?? "")}</span>
              <span className="ellipsis muted">{tr.account}</span>
              <span className="num"><Amount cents={tr.amount} /></span>
            </button>
          ))}
        </Card>
      </div>
    </div>
  );
}

function Tile({ label, value, children, onClick, sensitive = false }: {
  label: string; value: string; children: ReactNode; onClick: () => void; sensitive?: boolean;
}) {
  return (
    <button className={"stat stat-link" + (sensitive ? " sensitive-nums" : "")} onClick={onClick}>
      <span className="label">{label}</span>
      <span className="value">{value}</span>
      <span className="muted delta">{children}</span>
    </button>
  );
}

function Card({ title, sub, span, link, children }: {
  title: string; sub?: string; span: number; link?: { label: string; onClick: () => void }; children: ReactNode;
}) {
  return (
    <div className={`card home-card span-${span}`}>
      <div className="card-head">
        <h2>{title}{sub && <span className="muted card-sub"> · {sub}</span>}</h2>
        {link && <button className="link" onClick={link.onClick}>{link.label} →</button>}
      </div>
      {children}
    </div>
  );
}
