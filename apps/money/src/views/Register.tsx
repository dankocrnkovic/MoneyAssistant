import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { todayIso, type IsoDate } from "@money/core";
import {
  billsByTransaction,
  deleteTransaction,
  getRegister,
  getTransaction,
  listAttachments,
  listPayees,
  statementDescriptions,
  type AccountSummary,
  type Db,
  type RegisterRow,
  type TransactionInput,
} from "@money/db";
import { Amount, formatDate, monthName } from "../format.tsx";
import { useCategoryOptions } from "../categoryList.ts";
import { useAsync } from "../useAsync.ts";
import { SearchField } from "../components/SearchField.tsx";
import { TransactionEditor } from "../components/TransactionEditor.tsx";
import { ConfirmDialog, Modal, rich } from "../components/Modal.tsx";
import { t, tError, tn, tx } from "../i18n/index.ts";
import { inTauri } from "../db.ts";
import { isBillImage } from "../bills/files.ts";
import { viewFile } from "../components/FileViewer.tsx";
import { Icon } from "../components/Icon.tsx";
import { AddExpenseDialog } from "../components/AddExpenseDialog.tsx";
import { StatementImport } from "../components/StatementImport.tsx";
import { useNarrow } from "../narrow.ts";

/** Height of the sticky column header inside the scroll area (see .register .grid-head). */
const HEADER_HEIGHT = 30;
const NEW_ROW = "__new__";

interface Props {
  db: Db;
  account: AccountSummary;
  accounts: AccountSummary[];
  version: number;
  onChanged: () => void;
  /** Another account picked in the header. */
  onSelectAccount: (id: string) => void;
  /** Opens the settings of this account (name, type, default, closing). On a phone they open from the list of accounts. */
  onAccountSettings: (account: AccountSummary) => void;
  /** Opens the portfolio, where buying, selling and savings entries are edited. */
  onOpenPortfolio?: () => void;
}

export function Register({ db, account, accounts, version, onChanged, onSelectAccount, onAccountSettings, onOpenPortfolio }: Props) {
  const { data: rows, error } = useAsync(() => getRegister(db, account.id), [db, account.id, version]);
  const { data: payees } = useAsync(() => listPayees(db), [db, version]);
  const categories = useCategoryOptions(db, version);
  /** Bills from mail paid by these transactions: their PDF opens from the row. */
  const { data: bills } = useAsync(() => billsByTransaction(db, account.id), [db, account.id, version]);
  /** Receipt photos kept with expenses. */
  const { data: photos } = useAsync(() => listAttachments(db, account.id), [db, account.id, version]);
  /** What the bank called the payments that came from a statement. */
  const { data: fromBank } = useAsync(() => statementDescriptions(db, account.id), [db, account.id, version]);
  const filesOf = (id: string): string[] => !inTauri ? [] : [
    ...[bills?.get(id)?.filePath ?? []].flat(), ...(photos?.get(id) ?? []).map((a) => a.filePath)];
  const [filter, setFilter] = useState("");
  /** Only this year ("2026") and month ("03"); empty for all. A month alone is that month of every year. */
  const [year, setYear] = useState("");
  const [month, setMonth] = useState("");
  const inPeriod = (date: IsoDate) => (!year || date.startsWith(year)) && (!month || date.slice(5, 7) === month);
  const filtered = !!(filter.trim() || year || month);
  const clearPeriod = () => { setYear(""); setMonth(""); };
  const [addingExpense, setAddingExpense] = useState(false);
  /** The account a statement is being imported into. */
  const [importing, setImporting] = useState<AccountSummary | null>(null);
  const narrow = useNarrow();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  /** The transaction being edited: in its row (the row's Edit button), else in a window. */
  const [editing, setEditing] = useState<{ id: string; initial: TransactionInput; inRow: boolean } | null>(null);
  const [newKey, setNewKey] = useState(0);
  const [defaultDate, setDefaultDate] = useState<IsoDate>(todayIso());
  const [confirmDelete, setConfirmDelete] = useState<RegisterRow | null>(null);
  /** Pending scroll: to the end and/or to a row; waits until that row is loaded. */
  const [scrollTarget, setScrollTarget] = useState<{ id?: string; end?: boolean } | null>({ end: true });
  const gridRef = useRef<HTMLDivElement>(null);

  const visible = useMemo(() => {
    if (!rows) return [];
    const f = filter.trim().toLowerCase();
    const some = year || month ? rows.filter((r) => inPeriod(r.date)) : rows;
    if (!f) return some;
    return some.filter((r) =>
      [r.payee, r.category, r.memo, r.number, ...r.splits.map((s) => s.category)]
        .some((v) => v?.toLowerCase().includes(f)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, filter, year, month]);
  /** Years with transactions, newest first; the chosen one too, when another account has none in it. */
  const years = useMemo(() => [...new Set([...(rows ?? []).map((r) => r.date.slice(0, 4)), ...(year ? [year] : [])])].sort().reverse(), [rows, year]);
  const keys = useMemo(() => [...visible.map((r) => r.id), NEW_ROW], [visible]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: keys.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 38,
    scrollMargin: HEADER_HEIGHT,
    overscan: 12,
    getItemKey: (i) => keys[i],
  });

  // Reset when switching accounts; Money shows the newest transactions at the bottom.
  useEffect(() => {
    setEditing(null);
    setSelected(null);
    setScrollTarget({ end: true });
  }, [account.id]);
  useEffect(() => setScrollTarget({ end: true }), [filter, year, month]);

  useEffect(() => {
    if (!rows || scrollTarget === null || narrow) return;
    if (scrollTarget.id && !keys.includes(scrollTarget.id)) return; // not reloaded yet
    if (scrollTarget.end) virtualizer.scrollToIndex(keys.length - 1, { align: "end" });
    else if (scrollTarget.id) virtualizer.scrollToIndex(keys.indexOf(scrollTarget.id), { align: "auto" });
    setScrollTarget(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, keys, scrollTarget, narrow]);

  const [notice, setNotice] = useState<string | null>(null);
  const startEdit = useCallback(async (id: string, inRow = false) => {
    if (rows?.find((r) => r.id === id)?.isPortfolio) {
      setNotice(t("Ova transakcija pripada portfelju (kupnja, prodaja ili štednja) pa se uređuje na ekranu Portfelj."));
      return;
    }
    setNotice(null);
    const initial = await getTransaction(db, id);
    if (initial) setEditing({ id, initial, inRow });
  }, [db, rows]);

  const afterSave = (id: string, date: IsoDate, isNew: boolean) => {
    setEditing(null);
    setSelected(id);
    if (isNew) {
      // A new one is always seen, also when it is not from the chosen month.
      if (!inPeriod(date)) clearPeriod();
      setDefaultDate(date);
      setNewKey((k) => k + 1);
      setScrollTarget({ id, end: true });
    } else {
      setScrollTarget({ id });
    }
    onChanged();
    if (!isNew) gridRef.current?.focus();
  };

  const closeWindow = () => {
    setEditing(null);
    gridRef.current?.focus();
  };

  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (editing) return;
    const idx = selected ? visible.findIndex((r) => r.id === selected) : -1;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = Math.max(0, Math.min(visible.length - 1, idx < 0 ? visible.length - 1 : idx + (e.key === "ArrowDown" ? 1 : -1)));
      if (visible[next]) {
        setSelected(visible[next].id);
        virtualizer.scrollToIndex(next, { align: "auto" });
      }
    } else if (e.key === "Enter" && selected) {
      e.preventDefault();
      void startEdit(selected);
    } else if (e.key === "Delete" && idx >= 0) {
      e.preventDefault();
      setConfirmDelete(visible[idx]);
    }
  };

  const toggle = (id: string) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const ready = payees && categories;
  return (
    <section className="view register">
      <header className="view-header register-header">
        <div className="register-title">
          <div className="register-name">
            <h1>
              <select className="register-account" aria-label={t("Račun")} value={account.id} onChange={(e) => onSelectAccount(e.target.value)}>
                {accounts.filter((a) => !a.closed).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                {accounts.some((a) => a.closed) && (
                  <optgroup label={t("Zatvoreni računi")}>
                    {accounts.filter((a) => a.closed).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </optgroup>
                )}
              </select>
            </h1>
            {!narrow && (
              <button className="register-settings" onClick={() => onAccountSettings(account)}
                title={t("Postavke računa {name}", { name: account.name })} aria-label={t("Postavke računa {name}", { name: account.name })}>
                <Icon name="settings" size={17} />
              </button>
            )}
          </div>
          <div className="sub">
            {/* Number with thousands separators, noun from tn() (English plural: "transakcija#pl"). */}
            {filtered && rows && <>{t("{n} od", { n: visible.length.toLocaleString("hr-HR") })}{" "}</>}
            {account.transactionCount.toLocaleString("hr-HR")}{" "}
            {tn(account.transactionCount, "transakcija", "transakcije", "transakcija").replace(/^\d+ /, "")} · {account.currency}
            {account.closed && ` · ${t("zatvoren")}`}
            <span className="hint-keys">{t("Dvoklik ili Enter otvara transakciju · Del za brisanje · zadnji red za novu transakciju")}</span>
          </div>
        </div>
        <div className="register-tools">
          {!account.closed && (
            <button className="btn home-add" onClick={() => setAddingExpense(true)} title={t("Nova transakcija, upisana ili s fotografije računa")}>
              <Icon name="plus" size={15} /> {t("Dodaj transakciju")}
            </button>
          )}
          {!account.closed && !narrow && (
            <button className="btn home-add" onClick={() => setImporting(account)} title={t("Transakcije iz izvoda banke")}>
              <Icon name="statement" size={15} /> {t("Uvezi izvod…")}
            </button>
          )}
          <SearchField placeholder={t("Traži primatelja, kategoriju, bilješku…")} value={filter} onChange={setFilter} />
          <div className="register-period">
            <select className={"cell select" + (month ? " on" : "")} aria-label={t("Mjesec")} value={month} onChange={(e) => setMonth(e.target.value)}>
              <option value="">{t("Svi mjeseci")}</option>
              {Array.from({ length: 12 }, (_, i) => <option key={i} value={String(i + 1).padStart(2, "0")}>{monthName(i)}</option>)}
            </select>
            <select className={"cell select" + (year ? " on" : "")} aria-label={t("Godina")} value={year} onChange={(e) => setYear(e.target.value)}>
              <option value="">{t("Sve godine")}</option>
              {years.map((y) => <option key={y} value={y}>{y}.</option>)}
            </select>
            {(year || month) && (
              <button className="search-clear" onClick={clearPeriod} title={t("Prikaži sva razdoblja")} aria-label={t("Prikaži sva razdoblja")}>✕</button>
            )}
          </div>
        </div>
        <div className="balance-box register-balance">
          <span className="label">{t("Saldo")}</span>
          <Amount cents={account.balance} currency={account.currency} sensitive />
          {account.balanceWithFuture !== account.balance && (
            <span className="kpi-sub muted" title={t("S već unesenim transakcijama koje imaju datum nakon današnjeg")}>
              {t("s budućima")} <Amount cents={account.balanceWithFuture} currency={account.currency} signed={false} sensitive />
            </span>
          )}
        </div>
      </header>

      {error ? <p className="error">{tError(error)}</p> : null}
      {notice && (
        <div className="banner notice-banner">
          <span>{notice}</span>
          <span className="banner-actions">
            {onOpenPortfolio && <button className="btn primary" onClick={onOpenPortfolio}>{t("Otvori Portfelj")}</button>}
            <button className="btn" onClick={() => setNotice(null)}>{t("Zatvori")}</button>
          </span>
        </div>
      )}

      {filtered && rows && !visible.length && (
        <p className="register-none">
          {t("Nema takvih transakcija.")}{" "}
          <button className="link" onClick={() => { setFilter(""); clearPeriod(); }}>{t("Prikaži sve")}</button>
        </p>
      )}

      {narrow ? (
        <RegisterCards rows={visible} showBalance={!filter} selected={selected}
          onOpen={(id) => { setSelected(id); void startEdit(id); }} />
      ) : (
      <div className="grid-body" ref={scrollRef}>
        <div className="grid-head reg-cols">
          <span>{t("Datum")}</span>
          <span>{t("Br.")}</span>
          <span>{t("Primatelj")}</span>
          <span>{t("Kategorija")}</span>
          <span>{t("Bilješka")}</span>
          <span className="num">{t("Isplata")}</span>
          <span className="num">{t("Uplata")}</span>
          <span className="num">{t("Saldo")}</span>
          <span />
        </div>
        <div
          ref={gridRef}
          tabIndex={0}
          className="grid-rows"
          onKeyDown={onGridKey}
          style={{ height: virtualizer.getTotalSize(), position: "relative" }}
        >
          {virtualizer.getVirtualItems().map((vi) => {
            const key = keys[vi.index];
            const style = { position: "absolute" as const, top: 0, left: 0, right: 0, transform: `translateY(${vi.start - HEADER_HEIGHT}px)` };
            if (key === NEW_ROW) {
              return (
                <div key={vi.key} data-index={vi.index} ref={virtualizer.measureElement} className="row new-row" style={style}>
                  {ready && (
                    <TransactionEditor
                      key={`new-${account.id}-${newKey}`}
                      db={db}
                      accountId={account.id}
                      accounts={accounts}
                      payees={payees}
                      categories={categories}
                      initial={null}
                      defaultDate={defaultDate}
                      autoFocus={newKey > 0}
                      onSaved={(id, date) => afterSave(id, date, true)}
                      onCancel={() => setNewKey((k) => k + 1)}
                    />
                  )}
                </div>
              );
            }
            const r = visible[vi.index];
            const isEditing = editing?.id === r.id && editing.inRow;
            return (
              <div
                key={vi.key}
                data-index={vi.index}
                ref={virtualizer.measureElement}
                className={"row" + (vi.index % 2 ? " odd" : "") + (selected === r.id ? " selected" : "") + (isEditing ? " editing" : "")}
                style={style}
                onClick={() => setSelected(r.id)}
                onDoubleClick={() => !isEditing && void startEdit(r.id)}
              >
                {isEditing && ready ? (
                  <TransactionEditor
                    db={db}
                    accountId={account.id}
                    accounts={accounts}
                    payees={payees}
                    categories={categories}
                    initial={editing.initial}
                    defaultDate={r.date}
                    autoFocus
                    onDelete={() => {
                      setEditing(null);
                      setConfirmDelete(r);
                    }}
                    onSaved={(id, date) => afterSave(id, date, false)}
                    onCancel={() => {
                      setEditing(null);
                      gridRef.current?.focus();
                    }}
                  />
                ) : (
                  <RegisterLine row={r} expanded={expanded.has(r.id)} onToggle={() => toggle(r.id)} showBalance={!filter}
                    onEdit={() => { setSelected(r.id); void startEdit(r.id, true); }} files={filesOf(r.id)} fromBank={fromBank?.get(r.id)} />
                )}
              </div>
            );
          })}
        </div>
      </div>
      )}
      {/* On a phone the round button adds a transaction, typed or from a receipt photo, to this account. */}
      {narrow && !account.closed && (
        <button className="fab" onClick={() => setAddingExpense(true)} title={t("Nova transakcija")} aria-label={t("Nova transakcija")}>
          <Icon name="plus" size={26} />
        </button>
      )}
      {ready && editing && (narrow || !editing.inRow) && (
        <Modal title={t("Uređivanje transakcije")} onClose={closeWindow} width={640}>
          {filesOf(editing.id).length > 0 && (
            <div className="files-row">
              {filesOf(editing.id).map((path) => (
                <button key={path} className="btn" onClick={() => viewFile(path)}>
                  <Icon name={isBillImage(path) ? "image" : "pdf"} size={16} /> {isBillImage(path) ? t("Otvori fotografiju") : t("Otvori PDF")}
                </button>
              ))}
            </div>
          )}
          {fromBank?.has(editing.id) && <p className="muted modal-hint">{t("S izvoda: {text}", { text: fromBank.get(editing.id)! })}</p>}
          <TransactionEditor
            key={editing.id}
            db={db}
            layout="form"
            accountId={account.id}
            accounts={accounts}
            payees={payees}
            categories={categories}
            initial={editing.initial}
            defaultDate={editing.initial.date}
            autoFocus={!narrow}
            onDelete={() => {
              const r = rows?.find((x) => x.id === editing.id);
              setEditing(null);
              if (r) setConfirmDelete(r);
            }}
            onSaved={(id, date) => afterSave(id, date, false)}
            onCancel={closeWindow}
          />
        </Modal>
      )}

      {confirmDelete && (
        <ConfirmDialog
          title={t("Brisanje transakcije")}
          message={
            <>
              {rich(t("Obrisati transakciju {payee} od {date} na iznos {amount}?"), {
                payee: <b>{confirmDelete.payee ?? t("(bez primatelja)")}</b>,
                date: formatDate(confirmDelete.date),
                amount: <Amount cents={confirmDelete.amount} />,
              })}
              {confirmDelete.isPortfolio && <p>{t("Ovo je transakcija portfelja, pa će se obrisati i zapis u portfelju ({label}).", {
                label: tx(confirmDelete.category ?? "").replace(/^(Portfelj|Portfolio): /, ""),
              })}</p>}
              {confirmDelete.isTransfer && <p>{t("Ovo je prijenos, pa će se obrisati i odgovarajuća transakcija na računu {account}.", {
                account: confirmDelete.category?.replace(/^\[|\]$/g, "") ?? "",
              })}</p>}
            </>
          }
          confirmLabel={t("Obriši")}
          onCancel={() => {
            setConfirmDelete(null);
            gridRef.current?.focus();
          }}
          onConfirm={async () => {
            const id = confirmDelete.id;
            const idx = visible.findIndex((r) => r.id === id);
            setConfirmDelete(null);
            await deleteTransaction(db, id);
            setSelected(visible[idx + 1]?.id ?? visible[idx - 1]?.id ?? null);
            onChanged();
            gridRef.current?.focus();
          }}
        />
      )}
      {addingExpense && (
        <AddExpenseDialog db={db} accounts={accounts} defaultAccountId={account.id} onClose={() => setAddingExpense(false)}
          onSaved={() => { setAddingExpense(false); onChanged(); }}
          onImportStatement={narrow ? (id) => { setAddingExpense(false); setImporting(accounts.find((a) => a.id === id) ?? account); } : undefined} />
      )}
      {importing && (
        <StatementImport db={db} accounts={accounts} account={importing} onChanged={onChanged} onClose={() => setImporting(null)} />
      )}
    </section>
  );
}

/**
 * The register on a phone: a card per transaction, newest first (date, payee, category, amount,
 * running balance). Tapping a card opens it for editing.
 */
function RegisterCards({ rows, showBalance, selected, onOpen }: {
  rows: RegisterRow[]; showBalance: boolean; selected: string | null; onOpen: (id: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const list = useMemo(() => [...rows].reverse(), [rows]);
  const virtualizer = useVirtualizer({
    count: list.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 62,
    overscan: 10,
    getItemKey: (i) => list[i].id,
  });
  return (
    <div className="grid-body reg-cards" ref={scrollRef}>
      <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
        {virtualizer.getVirtualItems().map((vi) => {
          const r = list[vi.index];
          const category = r.isSplit ? t("Split ({n})", { n: r.splits.length }) : r.category ? tx(r.category) : "";
          return (
            <button key={vi.key} data-index={vi.index} ref={virtualizer.measureElement}
              className={"reg-card" + (selected === r.id ? " selected" : "")}
              style={{ position: "absolute", top: 0, left: 0, right: 0, transform: `translateY(${vi.start}px)` }}
              onClick={() => onOpen(r.id)}>
              <span className="reg-card-line">
                <span className="ellipsis reg-card-payee">{r.payee ?? t("(bez primatelja)")}</span>
                <Amount cents={r.amount} sensitive={r.amount > 0} />
              </span>
              <span className="reg-card-line small">
                <span className="ellipsis muted">
                  {formatDate(r.date)}
                  {category && <> · <span className={r.isTransfer || r.isPortfolio ? "transfer" : undefined}>{category}</span></>}
                  {r.memo && <> · {r.memo}</>}
                </span>
                {showBalance && <span className="muted reg-card-balance"><Amount cents={r.runningBalance} signed={false} sensitive /></span>}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function RegisterLine({ row: r, expanded, onToggle, showBalance, onEdit, files, fromBank }: {
  row: RegisterRow; expanded: boolean; onToggle: () => void; showBalance: boolean; onEdit: () => void;
  /** The bill (from mail or added) this transaction paid, and its receipt photos. */
  files: readonly string[];
  /** The description on the bank statement it came from. */
  fromBank?: string;
}) {
  return (
    <>
      <div className="reg-cols line">
        <span className="date">{formatDate(r.date)}</span>
        <span className="muted">{r.number}</span>
        <span className="ellipsis" title={fromBank && t("S izvoda: {text}", { text: fromBank })}>{r.payee}</span>
        <span className={"ellipsis" + (r.isTransfer || r.isPortfolio ? " transfer" : "")}>
          {r.isSplit ? (
            <button className="split-toggle" onClick={(e) => { e.stopPropagation(); onToggle(); }}>
              {expanded ? "▾" : "▸"} {t("Split ({n})", { n: r.splits.length })}
            </button>
          ) : (
            r.category && tx(r.category)
          )}
        </span>
        <span className="ellipsis muted">{r.memo}</span>
        <span className="num">{r.amount < 0 ? <Amount cents={-r.amount} signed={false} /> : null}</span>
        <span className="num">{r.amount > 0 ? <Amount cents={r.amount} signed={false} sensitive /> : null}</span>
        <span className="num">{showBalance ? <Amount cents={r.runningBalance} sensitive /> : null}</span>
        <span className="row-tools">
          {/* Paid with a bill or entered from a receipt: its PDF or photo is always one click away. */}
          {files.map((path) => {
            const photo = isBillImage(path);
            const label = photo ? t("Otvori račun (fotografija)") : t("Otvori račun (PDF)");
            return (
              <button key={path} className="pdf-link" title={label} aria-label={label}
                onClick={(e) => { e.stopPropagation(); viewFile(path); }}
                onDoubleClick={(e) => e.stopPropagation()}>
                <Icon name={photo ? "image" : "pdf"} size={16} />
              </button>
            );
          })}
          <span className="row-edit" onDoubleClick={(e) => e.stopPropagation()}>
            <button className="mini" title={t("Uredi u retku")} onClick={(e) => { e.stopPropagation(); onEdit(); }}>{t("Uredi")}</button>
          </span>
        </span>
      </div>
      {expanded &&
        r.splits.map((s, i) => (
          <div key={i} className="reg-cols line split-line">
            <span />
            <span />
            <span />
            <span className="ellipsis">{s.category}</span>
            <span className="ellipsis muted">{s.memo}</span>
            <span className="num">{s.amount < 0 ? <Amount cents={-s.amount} signed={false} /> : null}</span>
            <span className="num">{s.amount > 0 ? <Amount cents={s.amount} signed={false} sensitive /> : null}</span>
            <span />
            <span />
          </div>
        ))}
    </>
  );
}
