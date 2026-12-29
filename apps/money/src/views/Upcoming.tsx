import { useEffect, useState } from "react";
import { addDays, addMonths, formatMoney, todayIso, type IsoDate } from "@money/core";
import {
  enterAutoEntries,
  listDueInstances,
  listLinkedBills,
  listUpcomingInstances,
  pendingAutoEntries,
  type AccountSummary,
  type Db,
  type DueInstance,
  type UpcomingInstance,
} from "@money/db";
import { Amount, formatDate, frequencyLabel, monthLabel } from "../format.tsx";
import { useAsync } from "../useAsync.ts";
import { Modal, rich } from "../components/Modal.tsx";
import { t, tc, tError, tn, tx } from "../i18n/index.ts";
import { useRecurringActions } from "../components/useRecurringActions.tsx";
import { RowActions } from "../components/RowMenu.tsx";

interface Props {
  db: Db;
  version: number;
  accounts: AccountSummary[];
  onChanged: () => void;
}

const RANGE_KEY = "money.upcoming.months";
/** 0 = each item's next occurrence only; otherwise every occurrence in that many months. */
const RANGES = [0, 1, 3, 6];

export function Upcoming({ db, version, accounts, onChanged }: Props) {
  const today = todayIso();
  const [months, setMonths] = useState(() => Number(localStorage.getItem(RANGE_KEY) ?? 0) || 0);
  useEffect(() => localStorage.setItem(RANGE_KEY, String(months)), [months]);
  const until = months ? addMonths(today, months) : "9999-12-31";
  const { data, error } = useAsync(() => listUpcomingInstances(db, until, { nextOnly: months === 0 }), [db, version, until, months]);
  const thisMonth = `${today.slice(0, 7)}-01`;
  const nextMonth = addMonths(thisMonth, 1);
  const endOfNext = addDays(addMonths(thisMonth, 2), -1);
  const { data: due } = useAsync(() => listDueInstances(db, endOfNext), [db, version, endOfNext]);
  const { data: autoPending } = useAsync(() => pendingAutoEntries(db, today), [db, version, today]);
  const [confirmAuto, setConfirmAuto] = useState(false);
  const actions = useRecurringActions({ db, version, accounts, onChanged });
  /** Bills from mail linked to an instance ("recurringId:instance"): their amount replaces the template's. */
  const { data: linkedBills } = useAsync(() => listLinkedBills(db), [db, version]);
  const billOf = (b: UpcomingInstance) => linkedBills?.find((l) => l.recurringId === b.recurringId && l.instance === b.instance);

  const in30 = addDays(today, 30);
  const rows = data ?? [];
  const overdueRows = rows.filter((b) => b.dueDate < today);
  const groups: { title: string; rows: UpcomingInstance[]; overdue?: boolean }[] = months === 0
    ? [
      { title: t("Zakašnjelo"), rows: overdueRows, overdue: true },
      { title: t("Sljedećih 30 dana"), rows: rows.filter((b) => b.dueDate >= today && b.dueDate <= in30) },
      { title: t("Kasnije"), rows: rows.filter((b) => b.dueDate > in30) },
    ]
    : [
      { title: t("Zakašnjelo"), rows: overdueRows, overdue: true },
      // Every occurrence, by month.
      ...[...new Set(rows.filter((b) => b.dueDate >= today).map((b) => b.dueDate.slice(0, 7)))].map((ym) => ({
        title: monthLabel(ym), rows: rows.filter((b) => b.dueDate >= today && b.dueDate.startsWith(ym)),
      })),
    ];
  const label = (b: UpcomingInstance) => b.payee ?? (b.category ? tx(b.category) : t("stavka"));

  return (
    <section className="view">
      <header className="view-header">
        <div>
          <h1>{t("Nadolazeće")}</h1>
          <div className="sub">{t("Ponavljajuće stavke i podsjetnici")}</div>
        </div>
        <div className="header-right">
          <MonthTotal label={t("Ovaj mjesec")} month={thisMonth} due={due} />
          <MonthTotal label={t("Sljedeći mjesec")} month={nextMonth} due={due} />
          <button className="btn primary" onClick={actions.create}>{t("+ Nova stavka")}</button>
        </div>
      </header>
      {error ? <p className="error">{tError(error)}</p> : null}
      <div className="scroll">
        {autoPending && autoPending.length > 0 && (
          <div className="banner">
            <span>
              <b>{autoPending.length}</b> {tn(autoPending.length,
                "stavka s automatskim unosom je dospjela",
                "stavke s automatskim unosom su dospjele",
                "stavki s automatskim unosom je dospjelo").replace(/^\d+ /, "")}.
            </span>
            <button className="btn primary" onClick={() => setConfirmAuto(true)}>{t("Pregledaj i unesi…")}</button>
          </div>
        )}
        <div className="upcoming-filter">
          <span className="muted">{t("Prikaz:")}</span>
          <div className="seg" aria-label={t("Prikaz")}>
            {RANGES.map((m) => (
              <button key={m} className={months === m ? "on" : ""} onClick={() => setMonths(m)}>
                {m === 0 ? t("Sljedeća pojava") : tn(m, "mjesec", "mjeseca", "mjeseci")}
              </button>
            ))}
          </div>
          <span className="muted small-note">
            {months === 0 ? t("Za svaku stavku njezina sljedeća pojava.") : t("Sve pojave u razdoblju; svaku možeš urediti zasebno.")}
          </span>
        </div>
        {actions.error && <div className="form-error">{actions.error}</div>}
        {groups.map((g) =>
          g.rows.length ? (
            <div key={g.title} className="card">
              <h2 className={g.overdue ? "overdue" : undefined}>{g.title}</h2>
              <div className="table">
                <div className="grid-head bill-cols">
                  <span>{t("Rok")}</span>
                  <span>{t("Primatelj")}</span>
                  <span>{t("Kategorija")}</span>
                  <span>{t("Učestalost")}</span>
                  <span>{t("Račun")}</span>
                  <span className="num">{t("Iznos")}</span>
                  <span />
                </div>
                {g.rows.map((b) => {
                  const bill = billOf(b);
                  const billAmount = bill?.amount != null ? (b.amount > 0 ? 1 : -1) * bill.amount : null;
                  return (
                  <div key={`${b.recurringId}:${b.instance}`} className={"bill-cols line" + (g.overdue ? " overdue" : "") + (b.isNext ? "" : " later")}>
                    <span className="date" title={b.overridden && b.dueDate !== b.scheduledDate
                      ? t("Prema rasporedu: {date}", { date: formatDate(b.scheduledDate) }) : undefined}>
                      {formatDate(b.dueDate)}
                    </span>
                    <span className="with-badges">
                      <span className="ellipsis" title={b.payee ?? undefined}>{b.payee ?? (b.category?.startsWith("[") ? t("Transfer") : null)}</span>
                      {b.overridden && <span className="badge changed-badge" title={t("Ova pojava je izmijenjena; serija je ista.")}>{t("izmijenjeno")}</span>}
                      {bill && (
                        <span className="badge bill-badge" title={bill.dueDate
                          ? t("Račun iz maila, rok {date}", { date: formatDate(bill.dueDate) }) : t("Račun iz maila")}>
                          {tc("bill", "račun")}
                        </span>
                      )}
                    </span>
                    <span className="ellipsis muted">{b.category && tx(b.category)}</span>
                    <span className="muted">
                      {frequencyLabel(b.frequency, b.interval)}
                      {b.autoEnterDays !== null && <span className="badge" title={t("Automatski unos")}>{t("auto")}</span>}
                    </span>
                    <span className="ellipsis muted">{b.account}</span>
                    <span className="num" title={billAmount !== null && billAmount !== b.amount
                      ? t("Iznos s računa; predložak {amount}", { amount: formatMoney(b.amount) }) : undefined}>
                      <Amount cents={billAmount ?? b.amount} />
                    </span>
                    <RowActions
                      primary={b.isNext ? {
                        label: t("Unesi"), onClick: () => actions.enter(b.recurringId),
                        title: bill ? t("Unos s barkodom za plaćanje") : undefined,
                      } : null}
                      items={[
                        b.isNext && {
                          label: t("Preskoči"),
                          onClick: () => actions.skip({ id: b.recurringId, instance: b.instance, label: label(b), dueDate: b.dueDate, amount: b.amount }),
                        },
                        { label: t("Uredi samo ovu pojavu"), onClick: () => actions.editInstance(b.recurringId, b.instance), separator: b.isNext },
                        { label: t("Uredi cijelu seriju (sve buduće pojave)"), onClick: () => actions.edit(b.recurringId, label(b)) },
                      ]}
                    />
                  </div>
                  );
                })}
              </div>
            </div>
          ) : null,
        )}
      </div>

      {actions.dialogs}

      {confirmAuto && autoPending && (
        <Modal title={t("Automatski unos dospjelih stavki")} onClose={() => setConfirmAuto(false)} width={640}>
          <div className="auto-list">
            {autoPending.map((d) => (
              <div key={`${d.recurringId}-${d.instance}`} className="auto-row">
                <span className="date">{formatDate(d.dueDate)}</span>
                <span className="ellipsis">{d.input.payeeName ?? (d.input.transferAccountId ? t("Transfer") : null)}</span>
                <span className="num"><Amount cents={d.input.amount} /></span>
              </div>
            ))}
          </div>
          <div className="modal-actions">
            <button className="btn" onClick={() => setConfirmAuto(false)}>{t("Odustani")}</button>
            <button className="btn primary" autoFocus onClick={() => {
              setConfirmAuto(false);
              void actions.run(() => enterAutoEntries(db, today));
            }}>{t("Unesi sve ({n})", { n: autoPending.length })}</button>
          </div>
        </Modal>
      )}
    </section>
  );
}

/** Net of the recurring instances due in a month (not yet entered), with payments and deposits. */
function MonthTotal({ label, month, due }: { label: string; month: IsoDate; due: DueInstance[] | null | undefined }) {
  const ym = month.slice(0, 7);
  const list = due?.filter((d) => d.dueDate.startsWith(ym)) ?? [];
  const out = list.filter((d) => d.amount < 0).reduce((s, d) => s + d.amount, 0);
  const inn = list.filter((d) => d.amount > 0).reduce((s, d) => s + d.amount, 0);
  return (
    <div className="balance-box month-total" title={tn(list.length,
      "nadolazeća pojava u mjesecu (bez već unesenih)",
      "nadolazeće pojave u mjesecu (bez već unesenih)",
      "nadolazećih pojava u mjesecu (bez već unesenih)")}>
      <span className="label">{label} · {monthLabel(ym)}</span>
      <Amount cents={out + inn} currency="EUR" sensitive />
      <span className="kpi-sub muted">
        {rich(t("isplate {out} · uplate {in}"), {
          out: <Amount cents={-out} signed={false} />,
          in: <Amount cents={inn} signed={false} sensitive />,
        })}
      </span>
    </div>
  );
}

