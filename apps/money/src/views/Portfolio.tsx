import { useState, type ReactNode } from "react";
import { formatMoney, parseHrDate, todayIso, toEur, type Cents, type HoldingAction, type HoldingKind, type SymbolMatch } from "@money/core";
import {
  deleteHolding,
  deleteHoldingTxn,
  getHoldingEntries,
  listHoldings,
  saveHolding,
  saveHoldingTxn,
  setSavingsBalance,
  type AccountSummary,
  type Db,
  type HoldingSummary,
  type HoldingTxnRow,
} from "@money/db";
import { Amount, formatDate } from "../format.tsx";
import { useAsync } from "../useAsync.ts";
import { ConfirmDialog, Modal } from "../components/Modal.tsx";
import { AmountInput, amountOf } from "../components/AmountInput.tsx";
import { DateInput } from "../components/DateInput.tsx";
import { PortfolioValueChart } from "../charts/PortfolioValueChart.tsx";
import { RowActions, type MenuItem } from "../components/RowMenu.tsx";
import { fetchEcbRates, fetchQuote, lastRefresh, refreshPrices, searchSymbols, type RefreshResult } from "../quotes.ts";
import { t, tError, tx, tc } from "../i18n/index.ts";

interface Props {
  db: Db;
  version: number;
  accounts: AccountSummary[];
  onChanged: () => void;
}

const euro = (v: number) => formatMoney(v, "EUR");
const qtyFmt = new Intl.NumberFormat("hr-HR", { maximumFractionDigits: 6 });
const priceFmt = new Intl.NumberFormat("hr-HR", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const pctFmt = new Intl.NumberFormat("hr-HR", { maximumFractionDigits: 1, minimumFractionDigits: 1, signDisplay: "exceptZero" });
const timeFmt = new Intl.DateTimeFormat("hr-HR", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });
const pct = (part: number, of: number) => (of ? `${pctFmt.format((part / of) * 100)} %` : "—");
/** "16,48" / "16.48" → 16.48; null when not a number. */
const parseNum = (s: string): number | null => {
  const t = s.trim().replace(/\s/g, "");
  if (!t) return null;
  const n = Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
  return Number.isFinite(n) ? n : null;
};

const actionLabel = (a: HoldingAction): string => ({
  buy: t("Kupnja"), sell: t("Prodaja"), dividend: t("Dividenda"), deposit: t("Uplata"), withdraw: tc("štednja", "Isplata"), interest: t("Kamate"),
})[a];

/** Accusative form for "Obrisati … od …?". */
const actionAcc = (a: HoldingAction): string => ({
  buy: t("kupnju"), sell: t("prodaju"), dividend: t("dividendu"), deposit: t("uplatu"), withdraw: t("isplatu"), interest: t("kamate"),
})[a];

/** A translated sentence with one {placeholder} replaced by a React node (e.g. a bold name). */
const withNode = (text: string, key: string, node: ReactNode): ReactNode => {
  const [before, after = ""] = text.split(`{${key}}`);
  return <>{before}{node}{after}</>;
};
/** Prices on screen: 2 decimals (4 below 1 €); the exact value is in the tooltip. */
const money2 = new Intl.NumberFormat("hr-HR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const showPrice = (p: number) => (p < 1 ? priceFmt.format(p) : money2.format(p));

type TradeTarget = { holding: HoldingSummary; action: HoldingAction; entry?: HoldingTxnRow };

/** Stocks, funds and savings with their current value; buying and selling moves money to and from an account. */
export function Portfolio({ db, version, accounts, onChanged }: Props) {
  const { data: holdings, error } = useAsync(() => listHoldings(db), [db, version]);
  const { data: lastResult } = useAsync(() => lastRefresh(db), [db, version]);
  const [refreshing, setRefreshing] = useState(false);
  const [result, setResult] = useState<RefreshResult | null>(null);
  const [editing, setEditing] = useState<{ holding: HoldingSummary | null; kind: HoldingKind } | null>(null);
  const [trade, setTrade] = useState<TradeTarget | null>(null);
  const [balanceFor, setBalanceFor] = useState<HoldingSummary | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showClosed, setShowClosed] = useState(false);
  const [chartMonths, setChartMonths] = useState(0);
  const cashAccounts = accounts.filter((a) => !a.closed);

  const refresh = async () => {
    setRefreshing(true);
    try {
      setResult(await refreshPrices(db));
      onChanged();
    } catch (e) {
      setResult({ updated: 0, errors: [{ name: "Cijene", message: e instanceof Error ? e.message : String(e) }], at: new Date().toISOString(), ratesDate: null });
    } finally {
      setRefreshing(false);
    }
  };

  const all = holdings ?? [];
  const isOpen = (h: HoldingSummary) => !h.closed && (h.kind === "savings" || h.quantity > 0 || h.entries === 0);
  const stocks = all.filter((h) => h.kind === "stock" && isOpen(h));
  // The date most stock prices are from: a price from another day is shown as stale.
  const stockPriceDate = mostCommon(stocks.map((h) => h.priceDate).filter((d): d is string => !!d));
  const savings = all.filter((h) => h.kind === "savings" && isOpen(h));
  const closed = all.filter((h) => !isOpen(h));
  const open = [...stocks, ...savings];
  const total = open.reduce((s, h) => s + (h.value ?? 0), 0);
  const cost = open.reduce((s, h) => s + (h.value === null ? 0 : h.costBasis), 0);
  const unrealized = open.reduce((s, h) => s + (h.gain ?? 0), 0);
  const realized = all.reduce((s, h) => s + h.realized + h.dividends, 0);
  const noSymbol = stocks.filter((h) => !h.symbol);
  const noPrice = stocks.filter((h) => h.symbol && h.price === null);
  const shown = result ?? lastResult;

  return (
    <section className="view sensitive-nums sensitive-chart">
      <header className="view-header">
        <div>
          <h1>{t("Portfelj")}</h1>
          <div className="sub">
            {shown
              ? shown.ratesDate
                ? t("Cijene: Yahoo Finance, tečaj ECB {date} · osvježeno {time}", { date: formatDate(shown.ratesDate), time: timeFmt.format(new Date(shown.at)) })
                : t("Cijene: Yahoo Finance · osvježeno {time}", { time: timeFmt.format(new Date(shown.at)) })
              : t("Cijene još nisu dohvaćene")}
          </div>
        </div>
        <div className="header-right">
          <button className="btn" onClick={() => void refresh()} disabled={refreshing}>{refreshing ? t("Dohvaćam…") : t("Osvježi cijene")}</button>
          <button className="btn primary" onClick={() => setEditing({ holding: null, kind: "stock" })}>+ {t("Dionica / fond")}</button>
          <button className="btn" onClick={() => setEditing({ holding: null, kind: "savings" })}>+ {t("Štednja")}</button>
        </div>
      </header>
      {error ? <p className="error">{tError(error)}</p> : null}
      <div className="scroll">
        {result && result.errors.length > 0 && (
          <div className="banner warn-banner">
            <span>{t("Neke cijene nisu dohvaćene: {list}", { list: result.errors.map((e) => `${tx(e.name)}: ${tError(e.message)}`).join(" · ") })}</span>
          </div>
        )}
        {(noSymbol.length > 0 || noPrice.length > 0) && (
          <div className="banner">
            <span>
              {noSymbol.length > 0 && <>{t("Bez simbola nema automatske cijene:")} {noSymbol.map((h, i) => (
                <span key={h.id}>{i > 0 && ", "}<button className="link" onClick={() => setEditing({ holding: h, kind: h.kind })}>{h.name}</button></span>
              ))}. </>}
              {noPrice.length > 0 && <>{t("Još nema cijene za: {names}.", { names: noPrice.map((h) => h.name).join(", ") })} </>}
            </span>
          </div>
        )}

        <div className="kpis-row">
          <div className="stat"><span className="label">{t("Ukupna vrijednost")}</span><span className="value">{euro(total)}</span>
            <span className="muted delta">{t("dionice {stocks} · štednja {savings}", { stocks: euro(stocks.reduce((s, h) => s + (h.value ?? 0), 0)), savings: euro(savings.reduce((s, h) => s + (h.value ?? 0), 0)) })}</span></div>
          <div className="stat"><span className="label">{t("Uloženo")}</span><span className="value">{euro(cost)}</span>
            <span className="muted delta">{t("nabavna vrijednost i uplate")}</span></div>
          <div className="stat"><span className="label">{t("Neostvarena dobit")}</span><span className="value"><Amount cents={unrealized} /></span>
            <span className="muted delta">{t("{pct} · uz kamate štednje", { pct: pct(unrealized, cost) })}</span></div>
          <div className="stat"><span className="label">{t("Ostvarena dobit")}</span><span className="value"><Amount cents={realized} /></span>
            <span className="muted delta">{t("prodaje i dividende")}</span></div>
        </div>

        <div className="card">
          <div className="card-head">
            <h2>{t("Vrijednost kroz vrijeme")}</h2>
            <div className="seg">
              {[[12, t("godina")], [36, t("3 godine")], [0, t("sve")]].map(([m, label]) => (
                <button key={m} className={chartMonths === m ? "on" : ""} onClick={() => setChartMonths(m as number)}>{label}</button>
              ))}
            </div>
          </div>
          <PortfolioValueChart db={db} version={version} months={chartMonths || undefined} />
          <p className="muted small-note">{t("Između spremljenih cijena vrijednost se drži zadnje poznate cijene; cijene se od sada spremaju svaki dan kad se aplikacija otvori.")}</p>
        </div>

        <div className="card">
          <div className="card-head"><h2>{t("Dionice i fondovi")}</h2></div>
          {stocks.length === 0 ? <p className="muted">{t("Nema dionica. Dodaj ih gumbom „+ Dionica / fond”.")}</p> : (
            <div className="table">
              <div className="grid-head pf-cols">
                <span>{t("Naziv")}</span><span className="num">{t("Količina")}</span><span className="num">{t("Prosj. nabavna")}</span>
                <span className="num">{t("Cijena")}</span><span className="num">{t("Vrijednost")}</span><span className="num">{t("Dobit / gubitak")}</span>
                <span className="num">{t("Udio")}</span><span />
              </div>
              {stocks.map((h) => (
                <HoldingRows key={h.id} db={db} version={version} h={h} total={total} expanded={expanded === h.id}
                  onToggle={() => setExpanded(expanded === h.id ? null : h.id)}
                  onTrade={(action, entry) => setTrade({ holding: h, action, entry })}
                  onEdit={() => setEditing({ holding: h, kind: h.kind })}
                  onChanged={onChanged}
                  primary={{ label: t("Kupi"), onClick: () => setTrade({ holding: h, action: "buy" }) }}
                  menu={[
                    { label: t("Prodaj"), onClick: () => setTrade({ holding: h, action: "sell" }), disabled: h.quantity <= 0 },
                    { label: t("Dividenda"), onClick: () => setTrade({ holding: h, action: "dividend" }) },
                  ]}
                  cells={<>
                    <span className="num">{qtyFmt.format(h.quantity)}</span>
                    <span className="num" title={h.avgPrice !== null ? `${priceFmt.format(h.avgPrice)} €` : undefined}>{h.avgPrice !== null ? `${showPrice(h.avgPrice)} €` : "—"}</span>
                    <span className="num" title={h.price !== null ? `${priceFmt.format(h.price)} €${h.quote !== null ? ` = ${priceFmt.format(h.quote)} ${h.quoteCurrency}` : ""} · ${h.priceDate ? formatDate(h.priceDate) : ""} · ${h.priceSource ?? ""}` : undefined}>
                      {h.price !== null ? (
                        // EUR for the totals; below it the quote in its own currency (e.g. USD), and its date
                        // only when it is older than the other prices (the refresh time is in the header).
                        <span className="price-cell">
                          <span>{showPrice(h.price)} €</span>
                          {h.quote !== null && h.quoteCurrency && h.quoteCurrency !== "EUR" ? (
                            <span className="muted small-note">{showPrice(h.quote)} {h.quoteCurrency}</span>
                          ) : null}
                          {h.priceDate && h.priceDate !== stockPriceDate ? (
                            <span className="small-note stale">{formatDate(h.priceDate)}</span>
                          ) : null}
                        </span>
                      ) : "—"}
                    </span>
                    <span className="num">{h.value !== null ? <b>{euro(h.value)}</b> : "—"}</span>
                    <span className="num">{h.gain !== null ? <><Amount cents={h.gain} /> <span className={"small-note " + (h.gain < 0 ? "amt neg" : "amt pos")}>{pct(h.gain, h.costBasis)}</span></> : "—"}</span>
                    <span className="num"><Share value={h.value ?? 0} total={total} /></span>
                  </>}
                />
              ))}
            </div>
          )}
        </div>

        <div className="card">
          <div className="card-head"><h2>{t("Štednja")}</h2></div>
          {savings.length === 0 ? <p className="muted">{t("Nema štednje. Dodaj je gumbom „+ Štednja”.")}</p> : (
            <div className="table">
              <div className="grid-head pf-cols">
                <span>{t("Naziv")}</span><span className="num">{t("Kamata")}</span><span className="num">{t("Uloženo")}</span>
                <span className="num">{t("Kamate")}</span><span className="num">{t("Stanje")}</span><span className="num">{t("Prinos")}</span>
                <span className="num">{t("Udio")}</span><span />
              </div>
              {savings.map((h) => (
                <HoldingRows key={h.id} db={db} version={version} h={h} total={total} expanded={expanded === h.id}
                  onToggle={() => setExpanded(expanded === h.id ? null : h.id)}
                  onTrade={(action, entry) => setTrade({ holding: h, action, entry })}
                  onEdit={() => setEditing({ holding: h, kind: h.kind })}
                  onChanged={onChanged}
                  primary={{ label: t("Uplati"), onClick: () => setTrade({ holding: h, action: "deposit" }) }}
                  menu={[
                    { label: t("Isplati"), onClick: () => setTrade({ holding: h, action: "withdraw" }), disabled: h.balance <= 0 },
                    { label: t("Upiši stanje (kamata)"), onClick: () => setBalanceFor(h) },
                  ]}
                  cells={<>
                    <span className="num">{h.interestRate !== null ? `${pctFmt.format(h.interestRate).replace("+", "")} %` : "—"}</span>
                    <span className="num">{euro(h.costBasis)}</span>
                    <span className="num"><Amount cents={h.interest} /></span>
                    <span className="num"><b>{euro(h.balance)}</b></span>
                    <span className="num">{pct(h.interest, h.costBasis)}</span>
                    <span className="num"><Share value={h.value ?? 0} total={total} /></span>
                  </>}
                />
              ))}
            </div>
          )}
        </div>

        {closed.length > 0 && (
          <div className="card">
            <div className="card-head">
              <h2>{t("Zatvorene pozicije")}</h2>
              <button className="link" onClick={() => setShowClosed((v) => !v)}>{showClosed ? t("Sakrij") : t("Prikaži ({n})", { n: closed.length })}</button>
            </div>
            {showClosed && (
              <div className="table">
                <div className="grid-head pf-cols">
                  <span>{t("Naziv")}</span><span className="num">{t("Prvi unos")}</span><span /><span /><span />
                  <span className="num">{t("Ostvarena dobit")}</span><span /><span />
                </div>
                {closed.map((h) => (
                  <HoldingRows key={h.id} db={db} version={version} h={h} total={total} expanded={expanded === h.id}
                    onToggle={() => setExpanded(expanded === h.id ? null : h.id)}
                    onTrade={(action, entry) => setTrade({ holding: h, action, entry })}
                    onEdit={() => setEditing({ holding: h, kind: h.kind })}
                    onChanged={onChanged}
                    primary={null}
                    menu={h.kind === "stock" ? [{ label: t("Kupi"), onClick: () => setTrade({ holding: h, action: "buy" }) }] : []}
                    cells={<>
                      <span className="num muted">{h.firstDate ? formatDate(h.firstDate) : "—"}</span><span /><span /><span />
                      <span className="num"><Amount cents={h.realized + h.dividends + h.interest} /></span><span />
                    </>}
                  />
                ))}
              </div>
            )}
          </div>
        )}
        <p className="muted small-note">
          {t("Nabavna vrijednost računa se prosječnom cijenom (kao kod Revoluta). Kupnje, prodaje, uplate i isplate zapisuju se i na odabrani račun, bez kategorije, pa ne ulaze u prihode, rashode ni budžet.")}
        </p>
      </div>

      {editing && (
        <HoldingDialog db={db} holding={editing.holding} kind={editing.kind} onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); onChanged(); }} />
      )}
      {trade && (
        <TradeDialog db={db} target={trade} accounts={cashAccounts} onClose={() => setTrade(null)}
          onSaved={() => { setTrade(null); onChanged(); }} />
      )}
      {balanceFor && (
        <BalanceDialog db={db} holding={balanceFor} onClose={() => setBalanceFor(null)}
          onSaved={() => { setBalanceFor(null); onChanged(); }} />
      )}
    </section>
  );
}

function Share({ value, total }: { value: number; total: number }) {
  const p = total > 0 ? value / total : 0;
  return (
    <span className="share" title={`${(p * 100).toFixed(1)} %`}>
      <span className="share-track"><span className="share-fill" style={{ width: `${p * 100}%` }} /></span>
      <span className="share-text">{Math.round(p * 100)} %</span>
    </span>
  );
}

function HoldingRows({ db, version, h, expanded, onToggle, onTrade, onEdit, onChanged, primary, menu, cells }: {
  db: Db; version: number; h: HoldingSummary; total: number; expanded: boolean; onToggle: () => void;
  onTrade: (action: HoldingAction, entry?: HoldingTxnRow) => void; onEdit: () => void; onChanged: () => void;
  primary: { label: string; onClick: () => void } | null; menu: MenuItem[]; cells: ReactNode;
}) {
  return (
    <>
      <div className={"pf-cols line" + (expanded ? " expanded" : "")} onClick={onToggle}>
        <span className="pf-name">
          <span className="pf-caret" aria-hidden="true">{expanded ? "▾" : "▸"}</span>
          <span className="with-badges">
            <span className="ellipsis" title={h.name}>{h.name}</span>
            {h.symbol && <span className="badge">{h.symbol}</span>}
            {h.institution && <span className="ellipsis pf-institution muted small-note">· {h.institution}</span>}
          </span>
        </span>
        {cells}
        <RowActions
          primary={primary}
          items={[
            ...menu,
            { label: expanded ? t("Sakrij povijest") : t("Prikaži povijest"), onClick: onToggle, separator: menu.length > 0 },
            { label: t("Uredi stavku"), onClick: onEdit },
          ]}
        />
      </div>
      {expanded && <HoldingHistory db={db} version={version} h={h} onTrade={onTrade} onChanged={onChanged} />}
    </>
  );
}

function HoldingHistory({ db, version, h, onTrade, onChanged }: {
  db: Db; version: number; h: HoldingSummary; onTrade: (action: HoldingAction, entry?: HoldingTxnRow) => void; onChanged: () => void;
}) {
  const { data } = useAsync(() => getHoldingEntries(db, h.id), [db, version, h.id]);
  const [deleting, setDeleting] = useState<HoldingTxnRow | null>(null);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="pf-history">
      {!data?.length && <p className="muted">{t("Nema transakcija.")}</p>}
      {data?.map((e) => (
        <div key={e.id} className="pf-hist-cols line">
          <span className="date">{formatDate(e.date)}</span>
          <span>{actionLabel(e.action)}</span>
          <span className="num">{e.quantity !== null ? `${qtyFmt.format(e.quantity)} × ${priceFmt.format(e.price ?? 0)} €` : ""}</span>
          <span className="num"><Amount cents={e.action === "buy" || e.action === "deposit" ? -(e.amount + e.fee) : e.action === "sell" ? e.amount - e.fee : e.amount} /></span>
          <span className="ellipsis muted">{e.account ? (e.action === "buy" || e.action === "deposit" ? t("s računa {account}", { account: e.account }) : t("na račun {account}", { account: e.account })) : e.action === "interest" ? t("pripisano stanju") : t("izvan praćenih računa")}{e.fee ? ` · ${t("naknada {fee}", { fee: euro(e.fee) })}` : ""}</span>
          <span className="ellipsis muted">{e.memo}</span>
          <RowActions
            primary={{ label: t("Uredi"), onClick: () => onTrade(e.action, e) }}
            items={[{ label: t("Obriši"), onClick: () => setDeleting(e), danger: true }]}
          />
        </div>
      ))}
      {err && <div className="form-error">{err}</div>}
      {deleting && (
        <ConfirmDialog
          title={t("Brisanje transakcije portfelja")}
          message={<>{t("Obrisati {action} od {date}?", { action: actionAcc(deleting.action), date: formatDate(deleting.date) })}{deleting.account && <> {t("Obrisat će se i transakcija na računu {account}.", { account: deleting.account })}</>}</>}
          confirmLabel={t("Obriši")}
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            const d = deleting;
            setDeleting(null);
            try {
              await deleteHoldingTxn(db, d.id);
              onChanged();
            } catch (e) {
              setErr(tError(e));
            }
          }}
        />
      )}
    </div>
  );
}

function HoldingDialog({ db, holding, kind: initialKind, onClose, onSaved }: {
  db: Db; holding: HoldingSummary | null; kind: HoldingKind; onClose: () => void; onSaved: () => void;
}) {
  const [kind, setKind] = useState<HoldingKind>(holding?.kind ?? initialKind);
  const [name, setName] = useState(holding?.name ?? "");
  const [symbol, setSymbol] = useState(holding?.symbol ?? "");
  const [institution, setInstitution] = useState(holding?.institution ?? "");
  const [rate, setRate] = useState(holding?.interestRate != null ? String(holding.interestRate).replace(".", ",") : "");
  const [notes, setNotes] = useState(holding?.notes ?? "");
  const [closed, setClosed] = useState(holding?.closed ?? false);
  const [matches, setMatches] = useState<SymbolMatch[] | null>(null);
  const [check, setCheck] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const search = async () => {
    setBusy(true);
    setError(null);
    try {
      setMatches(await searchSymbols(name || symbol));
    } catch (e) {
      setError(t("Pretraga nije uspjela: {error}", { error: tError(e) }));
    } finally {
      setBusy(false);
    }
  };
  const verify = async (sym: string) => {
    setCheck(t("Provjeravam…"));
    try {
      const [q, ecb] = await Promise.all([fetchQuote(sym), fetchEcbRates()]);
      const eur = toEur(q.price, q.currency, ecb.rates);
      setCheck(`${q.name ?? q.symbol}: ${priceFmt.format(q.price)} ${q.currency}${eur !== null && q.currency !== "EUR" ? ` = ${priceFmt.format(eur)} €` : ""} (${formatDate(q.date)})`);
    } catch (e) {
      setCheck(t("Nema cijene: {error}", { error: tError(e) }));
    }
  };

  const save = async () => {
    const r = rate.trim() ? parseNum(rate) : null;
    if (rate.trim() && r === null) return setError(t("Neispravna kamatna stopa."));
    try {
      await saveHolding(db, {
        id: holding?.id, kind, name, symbol: kind === "stock" ? symbol : null, institution, interestRate: r, notes, closed,
      });
      onSaved();
    } catch (e) {
      setError(tError(e));
    }
  };

  return (
    <Modal title={holding ? t("Uređivanje: {name}", { name: holding.name }) : kind === "stock" ? t("Nova dionica ili fond") : t("Nova štednja")} onClose={onClose} width={600}>
      <div className="form-grid">
        <label>{t("Vrsta")}</label>
        <div className="seg">
          <button className={kind === "stock" ? "on" : ""} disabled={!!holding?.entries} onClick={() => setKind("stock")}>{t("Dionica / fond")}</button>
          <button className={kind === "savings" ? "on" : ""} disabled={!!holding?.entries} onClick={() => setKind("savings")}>{t("Štednja")}</button>
        </div>
        <label htmlFor="h-name">{t("Naziv")}</label>
        <input id="h-name" className="cell" value={name} onChange={(e) => setName(e.target.value)} autoFocus={!holding} />
        {kind === "stock" && (
          <>
            <label htmlFor="h-sym">{t("Simbol")}</label>
            <div className="form-inline">
              <input id="h-sym" className="cell sym-field" value={symbol} placeholder={t("npr. NVDA, MSFT, VWCE.DE")}
                onChange={(e) => { setSymbol(e.target.value.toUpperCase()); setCheck(null); }} />
              <button className="btn" onClick={() => void search()} disabled={busy || !(name || symbol).trim()}>{t("Traži po nazivu")}</button>
              {symbol.trim() && <button className="btn" onClick={() => void verify(symbol.trim())}>{t("Provjeri cijenu")}</button>}
            </div>
            {matches && (
              <>
                <span />
                <div className="sym-results">
                  {matches.length === 0 && <span className="muted">{t("Ništa nije pronađeno.")}</span>}
                  {matches.map((m) => (
                    <button key={m.symbol} className="sym-result" onClick={() => {
                      setSymbol(m.symbol);
                      if (!name.trim()) setName(m.name);
                      setMatches(null);
                      void verify(m.symbol);
                    }}>
                      <b>{m.symbol}</b><span className="ellipsis">{m.name}</span><span className="muted">{m.exchange} · {m.type}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
            {check && <><span /><span className="muted small-note">{check}</span></>}
          </>
        )}
        <label htmlFor="h-inst">{kind === "stock" ? t("Broker") : t("Banka")}</label>
        <input id="h-inst" className="cell" value={institution} placeholder={kind === "stock" ? t("npr. Revolut") : t("npr. PBZ")} onChange={(e) => setInstitution(e.target.value)} />
        {kind === "savings" && (
          <>
            <label htmlFor="h-rate">{t("Kamatna stopa")}</label>
            <div className="form-inline">
              <input id="h-rate" className="cell num narrow-wide" value={rate} inputMode="decimal" onChange={(e) => setRate(e.target.value)} />
              <span className="muted">{t("% godišnje (informativno)")}</span>
            </div>
          </>
        )}
        <label htmlFor="h-notes">{t("Bilješka")}</label>
        <input id="h-notes" className="cell" value={notes} onChange={(e) => setNotes(e.target.value)} />
        {holding && (
          <>
            <span />
            <label className="check"><input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} /> {t("Zatvoreno (prikaži među zatvorenim pozicijama)")}</label>
          </>
        )}
      </div>
      {kind === "stock" && (
        <p className="muted small-note">{t("Simbol je oznaka na Yahoo Finance: američke dionice bez nastavka (NVDA), europske s oznakom burze (VWCE.DE za Xetru, SAP.DE…). Šalje se samo simbol.")}</p>
      )}
      {error && <div className="form-error">{error}</div>}
      <div className="modal-actions">
        {holding && holding.entries === 0 && <button className="btn danger-outline" onClick={() => setConfirmDelete(true)}>{t("Obriši")}</button>}
        <span className="spacer" />
        <button className="btn" onClick={onClose}>{t("Odustani")}</button>
        <button className="btn primary" onClick={() => void save()}>{t("Spremi")}</button>
      </div>
      {confirmDelete && holding && (
        <ConfirmDialog title={t("Brisanje stavke")} message={withNode(t("Obrisati {name} iz portfelja?"), "name", <b>{holding.name}</b>)} confirmLabel={t("Obriši")}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={async () => {
            setConfirmDelete(false);
            try {
              await deleteHolding(db, holding.id);
              onSaved();
            } catch (e) {
              setError(tError(e));
            }
          }} />
      )}
    </Modal>
  );
}

function TradeDialog({ db, target, accounts, onClose, onSaved }: {
  db: Db; target: TradeTarget; accounts: AccountSummary[]; onClose: () => void; onSaved: () => void;
}) {
  const { holding: h, entry } = target;
  const stock = h.kind === "stock";
  const actions: HoldingAction[] = stock ? ["buy", "sell", "dividend"] : ["deposit", "withdraw", "interest"];
  const [action, setAction] = useState<HoldingAction>(entry?.action ?? target.action);
  const [dateText, setDateText] = useState(formatDate(entry?.date ?? todayIso()));
  const [qty, setQty] = useState(entry?.quantity != null ? qtyFmt.format(entry.quantity) : "");
  const [price, setPrice] = useState(entry?.price != null ? priceFmt.format(entry.price) : h.price !== null ? priceFmt.format(h.price) : "");
  const [feeText, setFeeText] = useState(entry?.fee ? formatMoney(entry.fee) : "");
  const [amountText, setAmountText] = useState(entry && !entry.quantity ? formatMoney(entry.amount) : "");
  const [accountId, setAccountId] = useState<string>(entry ? entry.accountId ?? "" : accounts.find((a) => a.type !== "investment")?.id ?? "");
  const [memo, setMemo] = useState(entry?.memo ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [fetching, setFetching] = useState(false);

  const trade = action === "buy" || action === "sell";
  const q = parseNum(qty);
  const p = parseNum(price);
  const fee = feeText.trim() ? amountOf(feeText) : 0;
  const gross = q !== null && p !== null ? Math.round(q * p * 100) : null;
  const cashTotal: Cents | null = trade ? (gross === null || fee === null ? null : action === "buy" ? gross + fee : gross - fee) : amountText.trim() ? amountOf(amountText) : null;
  const needsAccount = action !== "interest";
  const into = action === "sell" || action === "withdraw" || action === "dividend";

  const currentPrice = async () => {
    if (!h.symbol) return;
    setFetching(true);
    try {
      const [quote, ecb] = await Promise.all([fetchQuote(h.symbol), fetchEcbRates()]);
      const eur = toEur(quote.price, quote.currency, ecb.rates);
      if (eur !== null) setPrice(priceFmt.format(Math.round(eur * 10000) / 10000));
    } catch (e) {
      setError(tError(e));
    } finally {
      setFetching(false);
    }
  };

  const save = async () => {
    if (saving) return;
    const date = parseHrDate(dateText);
    if (!date) return setError(t("Neispravan datum."));
    if (trade && (q === null || p === null)) return setError(t("Upiši količinu i cijenu."));
    if (fee === null) return setError(t("Neispravna naknada."));
    const amount = trade ? undefined : amountText.trim() ? amountOf(amountText) : null;
    if (!trade && amount === null) return setError(t("Upiši iznos."));
    setSaving(true);
    try {
      await saveHoldingTxn(db, {
        id: entry?.id, holdingId: h.id, date, action, quantity: trade ? q : null, price: trade ? p : null,
        amount: amount ?? undefined, fee: trade ? fee : 0, accountId: needsAccount && accountId ? accountId : null, memo,
      });
      onSaved();
    } catch (e) {
      setError(tError(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={entry ? t("Uređivanje: {name}", { name: h.name }) : `${actionLabel(action)}: ${h.name}`} onClose={onClose} width={560}>
      <div className="form-grid" onKeyDown={(e) => {
        if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement) && !e.defaultPrevented) {
          e.preventDefault();
          void save();
        }
      }}>
        <label>{t("Radnja")}</label>
        <div className="seg">
          {actions.map((a) => (
            <button key={a} className={action === a ? "on" : ""} onClick={() => setAction(a)}>{actionLabel(a)}</button>
          ))}
        </div>
        <label>{t("Datum")}</label>
        <div className="form-inline"><DateInput value={dateText} onChange={setDateText} ariaLabel={t("Datum")} /></div>
        {trade ? (
          <>
            <label htmlFor="t-qty">{t("Količina")}</label>
            <div className="form-inline">
              <input id="t-qty" className="cell num narrow-wide" value={qty} inputMode="decimal" onChange={(e) => setQty(e.target.value)} autoFocus />
              <span className="muted">{action === "sell" ? t("kom (imaš {qty})", { qty: qtyFmt.format(h.quantity) }) : t("kom")}</span>
              {action === "sell" && h.quantity > 0 && <button className="link" onClick={() => setQty(qtyFmt.format(h.quantity))}>{t("sve")}</button>}
            </div>
            <label htmlFor="t-price">{t("Cijena")}</label>
            <div className="form-inline">
              <input id="t-price" className="cell num narrow-wide" value={price} inputMode="decimal" onChange={(e) => setPrice(e.target.value)} />
              <span className="muted">{t("€ po komadu")}</span>
              {h.symbol && <button className="link" onClick={() => void currentPrice()} disabled={fetching}>{fetching ? t("dohvaćam…") : t("trenutna cijena")}</button>}
            </div>
            <label>{t("Naknada")}</label>
            <div className="form-inline"><span className="form-amount"><AmountInput value={feeText} onChange={setFeeText} ariaLabel={t("Naknada")} placeholder="0,00" /></span></div>
          </>
        ) : (
          <>
            <label>{t("Iznos")}</label>
            <div className="form-inline">
              <span className="form-amount"><AmountInput value={amountText} onChange={setAmountText} ariaLabel={t("Iznos")} placeholder="0,00" /></span>
              {action === "interest" && <span className="muted">{t("negativno za gubitak")}</span>}
              {action === "withdraw" && <span className="muted">{t("stanje {balance}", { balance: euro(h.balance) })}</span>}
            </div>
          </>
        )}
        {needsAccount && (
          <>
            <label htmlFor="t-acc">{into ? t("Na račun") : t("S računa")}</label>
            <select id="t-acc" className="cell select" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              {action === "dividend" && <option value="">{t("(izvan praćenih računa)")}</option>}
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </>
        )}
        <label htmlFor="t-memo">{t("Bilješka")}</label>
        <input id="t-memo" className="cell" value={memo} onChange={(e) => setMemo(e.target.value)} />
        <label>{into ? t("Prima se") : action === "interest" ? t("Stanje raste za") : t("Plaća se")}</label>
        <b>{cashTotal !== null ? euro(Math.abs(cashTotal)) : "—"}</b>
      </div>
      {error && <div className="form-error">{error}</div>}
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>{t("Odustani")}</button>
        <button className="btn primary" onClick={() => void save()} disabled={saving}>{t("Spremi")}</button>
      </div>
    </Modal>
  );
}

function BalanceDialog({ db, holding, onClose, onSaved }: { db: Db; holding: HoldingSummary; onClose: () => void; onSaved: () => void }) {
  const [dateText, setDateText] = useState(formatDate(todayIso()));
  const [text, setText] = useState(formatMoney(holding.balance));
  const [error, setError] = useState<string | null>(null);
  const value = amountOf(text);
  const save = async () => {
    const date = parseHrDate(dateText);
    if (!date) return setError(t("Neispravan datum."));
    if (value === null) return setError(t("Neispravan iznos."));
    try {
      await setSavingsBalance(db, holding.id, date, value);
      onSaved();
    } catch (e) {
      setError(tError(e));
    }
  };
  return (
    <Modal title={t("Stanje: {name}", { name: holding.name })} onClose={onClose} width={460}>
      <p className="muted modal-hint">{t("Upiši stanje iz banke ili aplikacije; razlika prema dosadašnjem stanju knjiži se kao kamata (ili gubitak).")}</p>
      <div className="form-grid">
        <label>{t("Datum")}</label>
        <div className="form-inline"><DateInput value={dateText} onChange={setDateText} ariaLabel={t("Datum")} /></div>
        <label>{t("Novo stanje")}</label>
        <div className="form-inline"><span className="form-amount"><AmountInput value={text} onChange={setText} ariaLabel={t("Novo stanje")} /></span></div>
        <label>{t("Kamata")}</label>
        <span>{value !== null ? <Amount cents={value - holding.balance} /> : "—"}</span>
      </div>
      {error && <div className="form-error">{error}</div>}
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>{t("Odustani")}</button>
        <button className="btn primary" onClick={() => void save()}>{t("Spremi")}</button>
      </div>
    </Modal>
  );
}

/** The value that occurs most often (the latest of equally frequent ones), or null for none. */
function mostCommon(values: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best: string | null = null;
  for (const [v, n] of counts) {
    if (best === null || n > counts.get(best)! || (n === counts.get(best)! && v > best)) best = v;
  }
  return best;
}
