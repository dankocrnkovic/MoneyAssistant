import { memo, useCallback, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import {
  formatDate, formatMoney, MAX_STATEMENT_BYTES, readStatementFile, todayIso, type Cents, type Statement, type StatementFormat,
} from "@money/core";
import {
  forgetStatementRule, importStatement, listPayees, listStatementImports, newChoice, reviewStatement, statementBalance, undoPreview,
  undoStatementImport, usualCategory, type AccountSummary, type Db, type ReviewRow, type SplitInput, type StatementChoice,
  type StatementImport as EarlierImport, type StatementReview, type StatementTxn, type UndoPreview,
} from "@money/db";
import { useCategoryOptions } from "../categoryList.ts";
import { storedDbPath } from "../db.ts";
import { Amount } from "../format.tsx";
import { t, tError, tn, tx } from "../i18n/index.ts";
import { useNarrow } from "../narrow.ts";
import {
  carryOver, change, choose, sameRows, startChoices, tabOf, undecided, type Chosen, type NewChoice, type StatementTab,
} from "../statementChoices.ts";
import { syncNow } from "../sync.ts";
import { useAsync } from "../useAsync.ts";
import { categoryComboOptions } from "./categoryOptions.ts";
import { CategoryField } from "./CategoryField.tsx";
import { Combobox, type ComboOption } from "./Combobox.tsx";
import { ConfirmDialog, Modal } from "./Modal.tsx";
import { RowMenu, type MenuItem } from "./RowMenu.tsx";
import { SplitDialog } from "./SplitDialog.tsx";
import "./StatementImport.css";

/** Phones name the type of a CSV file in different ways, and grey out what is not listed. */
const ACCEPT = ".csv,.xls,.txt,text/csv,text/comma-separated-values,text/plain,application/csv,application/vnd.ms-excel";
/** Longest wait for the changes of other devices before a statement is compared. */
const SYNC_WAIT_MS = 20_000;

const BANKS: Record<StatementFormat, string> = { revolut: "Revolut", zaba: "Zagrebačka banka", pbz: "PBZ" };

interface Loaded {
  fileName: string;
  /** The bank of the statements imported into this account before, when this one is from another. */
  usualBank: string | null;
  statement: Statement;
  review: StatementReview;
}

/** What happens with the rounding up; "later": not decided. */
type RoundUp = { mode: "import" | "skip" | "later"; accountId: string };

interface Props {
  db: Db;
  account: AccountSummary;
  accounts: AccountSummary[];
  onClose: () => void;
  /** Transactions were entered or taken back. */
  onChanged: () => void;
}

/** Importing a bank statement (CSV) into an account: choosing the file, the review, and earlier imports. */
export function StatementImport({ db, account, accounts, onClose, onChanged }: Props) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [chosen, setChosen] = useState<Chosen>({ choices: new Map(), touched: new Set() });
  const [roundUp, setRoundUp] = useState<RoundUp>({ mode: "later", accountId: "" });
  const [setOpening, setSetOpening] = useState(false);
  const [done, setDone] = useState<{ importId: string; written: number; matched: number; left: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [syncFailed, setSyncFailed] = useState(false);
  /** Asked before the choices are lost: what to do then. */
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const title = t("Uvoz izvoda · {account}", { account: account.name });

  const start = (review: StatementReview) => {
    setChosen(startChoices(review));
    setRoundUp({ mode: review.roundUpAccountId ? "import" : "later", accountId: review.roundUpAccountId ?? "" });
    setSetOpening(review.empty && review.opening === 0);
  };

  const run = async (what: string, action: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(tError(e));
    } finally {
      setBusy(null);
    }
  };

  /** What another device entered has to be here before the statement is compared with it. */
  const bringOthers = async () => {
    const path = storedDbPath();
    const running = path ? syncNow(db, path) : null;
    if (!running) return setSyncFailed(false);
    const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), SYNC_WAIT_MS));
    const r = await Promise.race([running, late]);
    setSyncFailed(!r || !!r.error);
    if (r?.imported?.packages) onChanged();
  };

  const open = (file: File) => run(t("Čitam izvod…"), async () => {
    if (file.size > MAX_STATEMENT_BYTES) throw new Error("Datoteka je prevelika za izvod.");
    const statement = readStatementFile(new Uint8Array(await file.arrayBuffer()), account.currency);
    await bringOthers();
    const review = await reviewStatement(db, statement, account.id, todayIso());
    const before = (await listStatementImports(db, account.id)).map((x) => x.format);
    const usualBank = before.length && !before.includes(statement.format) ? BANKS[before[0] as StatementFormat] ?? null : null;
    setLoaded({ fileName: file.name, usualBank, statement, review });
    start(review);
  });

  /** Reads the account again; choices the user made stay. */
  const refresh = async (from: Loaded, keep: boolean) => {
    const review = await reviewStatement(db, from.statement, account.id, todayIso());
    setLoaded({ ...from, review });
    if (keep) setChosen((c) => carryOver(c, review));
    else start(review);
  };

  const all = useMemo(() => {
    const out = new Map(chosen.choices);
    for (const r of loaded?.review.rows ?? []) {
      if (r.state !== "roundUp") continue;
      if (roundUp.mode === "skip") out.set(r.row.index, { kind: "skip" });
      else if (roundUp.mode === "import" && roundUp.accountId) out.set(r.row.index, { kind: "round" });
    }
    return out;
  }, [chosen, loaded, roundUp]);

  const opening = loaded && setOpening && loaded.review.empty ? loaded.statement.startBalance : null;

  const write = () => loaded && run(t("Upisujem…"), async () => {
    try {
      const r = await importStatement(db, loaded.statement, loaded.review, all, {
        roundUpAccountId: roundUp.accountId || null, roundUpMemo: t("Zaokruživanje kupnji"), openingBalance: opening,
      });
      setDone({ ...r, left: loaded.review.rows.filter((x) => x.state !== "imported" && x.state !== "skipped" && !all.has(x.row.index)).length });
      onChanged();
    } catch (e) {
      // Also when the account changed meanwhile: the rows are compared again.
      await refresh(loaded, true);
      throw e;
    }
  });

  const leave = (then: () => void) => {
    if (busy) return;
    if (chosen.touched.size && loaded && !done) setLeaving(() => then);
    else then();
  };
  const close = () => leave(onClose);

  return (
    <Modal title={title} onClose={close} width={loaded && !done ? 1180 : 620}>
      {error && <div className="form-error statement-error" role="alert">{error}</div>}
      {done ? (
        <Done done={done} busy={!!busy} onClose={onClose}
          onRest={() => void run(t("Čitam izvod…"), async () => { await refresh(loaded!, false); setDone(null); })}
          onUndo={() => void run(t("Poništavam…"), async () => {
            await undoStatementImport(db, done.importId, { keepChanged: false });
            onChanged();
            await refresh(loaded!, true);
            setDone(null);
          })} />
      ) : loaded ? (
        <Review db={db} accounts={accounts} account={account} loaded={loaded} chosen={chosen} setChosen={setChosen} all={all}
          roundUp={roundUp} setRoundUp={setRoundUp} opening={opening} setOpening={setSetOpening} syncFailed={syncFailed} busy={busy}
          onOther={() => leave(() => { setLeaving(null); setLoaded(null); setError(null); })} onClose={close} onWrite={() => void write()}
          onForget={(key) => void run(t("Čitam izvod…"), async () => { await forgetStatementRule(db, key); await refresh(loaded, true); })} />
      ) : (
        <Start db={db} account={account} busy={busy} onFile={(f) => void open(f)} onClose={onClose} onChanged={onChanged} onError={setError} />
      )}
      {leaving && (
        <ConfirmDialog title={t("Zatvoriti uvoz?")} message={t("Ništa još nije upisano, a tvoj odabir na ovom izvodu neće se spremiti.")}
          confirmLabel={t("Zatvori")} onCancel={() => setLeaving(null)} onConfirm={leaving} />
      )}
    </Modal>
  );
}

// ---------- choosing the file ----------

function Start({ db, account, busy, onFile, onClose, onChanged, onError }: {
  db: Db; account: AccountSummary; busy: string | null; onFile: (file: File) => void; onClose: () => void; onChanged: () => void;
  onError: (message: string | null) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [version, setVersion] = useState(0);
  const { data: earlier } = useAsync(() => listStatementImports(db, account.id), [db, account.id, version]);
  const [undoing, setUndoing] = useState<{ item: EarlierImport; preview: UndoPreview } | null>(null);
  const [keep, setKeep] = useState(true);
  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) onFile(file);
  };
  const guard = async (action: () => Promise<void>) => {
    onError(null);
    try {
      await action();
    } catch (e) {
      onError(tError(e));
    }
  };
  return (
    <>
      <p className="statement-intro">
        {t("Odaberi izvod svog računa. Aplikacija preskoči ono što je već uneseno i predloži ostalo; ništa se ne upisuje dok ne potvrdiš.")}
      </p>
      <p className="muted small-note">
        {t("Za sada čita izvode Revoluta (CSV), Zagrebačke banke (XLS) i PBZ-a (XLS), a banku prepozna sama. Datoteka se ne kopira i ne šalje nikamo.")}
      </p>
      <div className="statement-pick">
        <button className="btn primary" disabled={!!busy} onClick={() => fileRef.current?.click()}>{t("Odaberi datoteku…")}</button>
        {busy && <span className="muted">{busy}</span>}
        <input ref={fileRef} type="file" accept={ACCEPT} hidden onChange={pick} />
      </div>
      {!!earlier?.length && (
        <div className="statement-earlier">
          <h3>{t("Raniji uvozi")}</h3>
          {earlier.map((x) => (
            <div key={x.id} className="statement-earlier-row">
              <div>
                <div>{formatDate(x.from)} – {formatDate(x.to)}</div>
                <div className="muted small-note">
                  {t("uvezeno {date}", { date: formatDate(x.at.slice(0, 10)) })}
                  {" · "}{t("upisano {n}", { n: x.entered })}
                  {x.matched > 0 && <> · {t("već uneseno {n}", { n: x.matched })}</>}
                  {x.skipped > 0 && <> · {t("preskočeno {n}", { n: x.skipped })}</>}
                </div>
              </div>
              <button className="btn" disabled={!!busy} onClick={() => void guard(async () => {
                setKeep(true);
                setUndoing({ item: x, preview: await undoPreview(db, x.id) });
              })}>{t("Poništi…")}</button>
            </div>
          ))}
        </div>
      )}
      <div className="modal-actions"><button className="btn" onClick={onClose}>{t("Zatvori")}</button></div>
      {undoing && (
        <ConfirmDialog
          title={t("Poništiti uvoz?")}
          confirmLabel={t("Poništi uvoz")}
          onCancel={() => setUndoing(null)}
          onConfirm={() => {
            const { item } = undoing;
            setUndoing(null);
            void guard(async () => {
              await undoStatementImport(db, item.id, { keepChanged: keep });
              setVersion((v) => v + 1);
              onChanged();
            });
          }}
          message={
            <>
              <p>{t("Brišu se transakcije koje je uvoz upisao ({n}). One koje su postojale prije uvoza ostaju.", {
                n: undoing.preview.created - (keep ? undoing.preview.changed.length : 0) })}</p>
              {undoing.preview.changed.length > 0 && (
                <>
                  <p>{t("Ove su poslije mijenjane ili imaju fotografiju:")}</p>
                  <ul className="statement-changed">
                    {undoing.preview.changed.slice(0, 8).map((c) => <li key={c.id}><TxnText txn={c} /></li>)}
                    {undoing.preview.changed.length > 8 && <li>{t("i još {n}", { n: undoing.preview.changed.length - 8 })}</li>}
                  </ul>
                  <label className="check"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> {t("Zadrži ih")}</label>
                </>
              )}
            </>
          }
        />
      )}
    </>
  );
}

function Done({ done, busy, onUndo, onRest, onClose }: {
  done: { written: number; matched: number; left: number }; busy: boolean; onUndo: () => void; onRest: () => void; onClose: () => void;
}) {
  return (
    <>
      <div className="statement-done">
        <p><b>{tn(done.written, "Upisana je {n} transakcija.", "Upisane su {n} transakcije.", "Upisano je {n} transakcija.")}</b></p>
        {done.matched > 0 && <p>{t("Već uneseno: {n}.", { n: done.matched })}</p>}
        {done.left > 0 && (
          <p>{t("Čeka odluku: {n}. Možeš nastaviti sada ili kasnije istom datotekom.", { n: done.left })}{" "}
            <button className="link" disabled={busy} onClick={onRest}>{t("Nastavi")}</button></p>
        )}
      </div>
      <div className="modal-actions">
        <button className="btn" disabled={busy} onClick={onUndo}>{t("Poništi uvoz")}</button>
        <span className="spacer" />
        <button className="btn primary" autoFocus disabled={busy} onClick={onClose}>{t("Zatvori")}</button>
      </div>
    </>
  );
}

// ---------- the review ----------

interface ReviewProps {
  db: Db;
  account: AccountSummary;
  accounts: AccountSummary[];
  loaded: Loaded;
  chosen: Chosen;
  setChosen: (update: (c: Chosen) => Chosen) => void;
  /** With the rounding up. */
  all: ReadonlyMap<number, StatementChoice>;
  roundUp: RoundUp;
  setRoundUp: (r: RoundUp) => void;
  /** The opening balance that will be set. */
  opening: Cents | null;
  setOpening: (on: boolean) => void;
  syncFailed: boolean;
  busy: string | null;
  onOther: () => void;
  onClose: () => void;
  onWrite: () => void;
  onForget: (ruleKey: string) => void;
}

/** What a row needs to change itself; the same object while nothing in it changes, so only changed rows draw again. */
interface RowTools {
  db: Db;
  payees: ComboOption[];
  /** Categories and the user's other accounts. */
  categories: ComboOption[];
  accounts: AccountSummary[];
  narrow: boolean;
  onChoose: (r: ReviewRow, c: StatementChoice | null) => void;
  onChange: (r: ReviewRow, patch: Partial<NewChoice>) => void;
  onSplit: (r: ReviewRow, lines: SplitInput[], as: "new" | "due") => void;
  onForget: (ruleKey: string) => void;
  onOpen: (r: ReviewRow) => void;
}

function Review(p: ReviewProps) {
  const { db, account, accounts, loaded, chosen, setChosen, all, roundUp, onForget } = p;
  const { statement, review } = loaded;
  const narrow = useNarrow();
  const { data: payees } = useAsync(() => listPayees(db), [db]);
  const categories = useCategoryOptions(db);
  const [picked, setPicked] = useState<StatementTab | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [splitting, setSplitting] = useState<{ row: ReviewRow; lines: SplitInput[]; as: "new" | "due" } | null>(null);
  /** On a phone: the row whose fields are open. */
  const [detail, setDetail] = useState<number | null>(null);

  const others = useMemo(() => accounts.filter((a) => a.id !== account.id && !a.closed), [accounts, account.id]);
  const onChoose = useCallback((r: ReviewRow, c: StatementChoice | null) => setChosen((s) => choose(s, r, c)), [setChosen]);
  const onChange = useCallback((r: ReviewRow, patch: Partial<NewChoice>) => setChosen((s) => change(review, s, r, patch)), [setChosen, review]);
  const tools: RowTools = useMemo(() => ({
    db, accounts: others, narrow, onForget, onChoose, onChange,
    payees: (payees ?? []).map((x) => ({ id: x.id, label: x.name })),
    categories: categoryComboOptions(categories ?? [], others),
    onSplit: (row, lines, as) => setSplitting({ row, lines, as }),
    onOpen: (r) => setDetail(r.row.index),
  }), [db, others, narrow, payees, categories, onChoose, onChange, onForget]);

  const byTab = useMemo(() => {
    const out: Record<StatementTab, ReviewRow[]> = { check: [], new: [], entered: [], roundUp: [], skipped: [] };
    for (const r of review.rows) out[tabOf(r)].push(r);
    return out;
  }, [review]);
  const waiting = undecided(review, chosen).length;
  const roundWaits = byTab.roundUp.length > 0 && (roundUp.mode === "later" || (roundUp.mode === "import" && !roundUp.accountId));
  const tabs = ([
    ["check", t("Za provjeru"), waiting], ["new", t("Novo"), byTab.new.length], ["entered", t("Već uneseno"), byTab.entered.length],
    ["roundUp", t("Zaokruživanje"), byTab.roundUp.length], ["skipped", t("Preskočeno"), byTab.skipped.length],
  ] as const).filter(([id]) => byTab[id].length > 0);
  const tab = picked && byTab[picked].length ? picked : tabs[0]?.[0] ?? "new";
  const rows = byTab[tab];

  const months = new Set(byTab.roundUp.filter((r) => all.get(r.row.index)?.kind === "round").map((r) => r.row.date.slice(0, 7))).size;
  const count = (kind: StatementChoice["kind"]) => [...all.values()].filter((c) => c.kind === kind).length;
  const entering = count("new") + count("due") + months;
  const noCategory = [...all.values()].filter((c) => c.kind === "new" && !c.categoryId && !c.transferAccountId && !c.splits.length).length;
  const chosenRows = rows.filter((r) => selected.has(r.row.index));
  const canSelect = !narrow && (tab === "new" || tab === "check");
  const forSelected = (f: (s: Chosen, r: ReviewRow) => Chosen) => {
    setChosen((s) => chosenRows.reduce(f, s));
    setSelected(new Set());
  };
  const select = useCallback((i: number, on: boolean) => setSelected((s) => {
    const n = new Set(s);
    if (on) n.add(i); else n.delete(i);
    return n;
  }), []);
  const detailRow = detail === null ? undefined : review.rows[detail];
  const newRow = (r: ReviewRow): StatementChoice => all.get(r.row.index) ?? newChoice(r);

  return (
    <>
      <div className="statement-head">
        <div className="statement-file">
          <span className="ellipsis" title={loaded.fileName}>{loaded.fileName}</span>
          <span className="muted">{BANKS[statement.format]} · {formatDate(statement.from)} – {formatDate(statement.to)} · {tn(statement.rows.length, "stavka", "stavke", "stavki")}</span>
          <button className="link" onClick={p.onOther}>{t("Druga datoteka…")}</button>
        </div>
        <Balance {...p} />
        <Notes statement={statement} usualBank={loaded.usualBank} syncFailed={p.syncFailed} />
      </div>
      <div className="seg statement-tabs" role="tablist">
        {tabs.map(([id, label, n]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""}
            onClick={() => { setPicked(id); setSelected(new Set()); }}>
            {label} <span className={id === "check" && n ? "statement-count warn" : "statement-count"}>{id === "check" && !n ? "✓" : n}</span>
          </button>
        ))}
      </div>
      {canSelect && chosenRows.length > 0 && (
        <div className="statement-bulk">
          <b>{t("Odabrano: {n}", { n: chosenRows.length })}</b>
          <BulkField kind="payee" tools={tools} onPick={(o) => forSelected((s, r) => change(review, s, r, { payeeId: o.id, payeeName: o.label, transferAccountId: null }))} />
          <BulkField kind="category" tools={tools} onPick={(o) => forSelected((s, r) => change(review, s, r, categoryPatch(o)))} />
          <button className="btn" onClick={() => forSelected((s, r) => choose(s, r, { kind: "skip" }))}>{t("Ne uvozi")}</button>
          <button className="link" onClick={() => setSelected(new Set())}>{t("Poništi odabir")}</button>
        </div>
      )}
      <div className="statement-rows">
        {tab === "roundUp" ? <RoundUps {...p} rows={rows} others={others} /> : (
          <>
            {canSelect && rows.length > 1 && (
              <label className="check statement-all">
                <input type="checkbox" checked={chosenRows.length === rows.length}
                  onChange={(e) => setSelected(new Set(e.target.checked ? rows.map((r) => r.row.index) : []))} /> {t("Označi sve")}
              </label>
            )}
            {rows.map((r) => (
              <Row key={r.row.index} r={r} choice={all.get(r.row.index) ?? null} tools={tools} selectable={canSelect}
                selected={selected.has(r.row.index)} onSelect={select} />
            ))}
          </>
        )}
      </div>
      <div className="modal-actions statement-actions">
        <span className="statement-foot">
          {waiting > 0 && <span className="warn">{t("Čeka odluku i neće se upisati: {n}", { n: waiting })}</span>}
          {roundWaits && <button className="link" onClick={() => setPicked("roundUp")}>{t("Zaokruživanje čeka odluku")}</button>}
          {noCategory > 0 && <span className="muted">{t("Bez kategorije: {n}", { n: noCategory })}</span>}
          {p.busy && <span className="muted">{p.busy}</span>}
        </span>
        <button className="btn" onClick={p.onClose}>{t("Odustani")}</button>
        <button className="btn primary btn-confirm" disabled={!!p.busy || !all.size} onClick={p.onWrite}>
          {entering ? tn(entering, "Upiši {n} stavku", "Upiši {n} stavke", "Upiši {n} stavki") : t("Potvrdi")}
        </button>
      </div>

      {detailRow && (
        <Modal title={detailRow.row.description} onClose={() => setDetail(null)}>
          <Detail r={detailRow} choice={newRow(detailRow)} tools={tools} same={sameRows(review, chosen, detailRow).length} onDone={() => setDetail(null)} />
        </Modal>
      )}
      {splitting && categories && (
        <SplitDialog db={db} categories={categories} splits={splitting.lines} total={splitting.row.row.amount} sign={splitting.row.row.amount < 0 ? -1 : 1}
          initialCategoryId={splitting.as === "new" ? categoryOf(all.get(splitting.row.row.index)) : null}
          onClose={() => setSplitting(null)}
          onSave={(lines) => {
            const { row, as } = splitting;
            if (as === "due") {
              if (lines.length) onChoose(row, { kind: "due", recurringId: row.due!.recurringId, splits: lines });
            } else onChange(row, { splits: lines, ...(lines.length ? { categoryId: null, transferAccountId: null } : {}) });
            setSplitting(null);
          }} />
      )}
    </>
  );
}

const categoryOf = (c: StatementChoice | undefined): string | null => (c?.kind === "new" ? c.categoryId : null);

/** What a pick in the category list means: a category, or a transfer with another account. */
const categoryPatch = (o: ComboOption): Partial<NewChoice> => (o.id.startsWith("x:")
  ? { transferAccountId: o.id.slice(2), categoryId: null, splits: [], payeeId: null, payeeName: null }
  : { categoryId: o.id.slice(2), transferAccountId: null, splits: [] });

/** The account against the statement, and what a difference is made of. */
function Balance({ loaded, all, opening, setOpening }: ReviewProps) {
  const { statement, review } = loaded;
  const check = useMemo(
    () => statementBalance(statement, opening === null ? review : { ...review, opening }, all), [statement, review, all, opening]);
  if (!check) return <div className="muted small-note">{t("Ovaj izvod nema saldo, pa se potpunost ne može provjeriti.")}</div>;
  const payee = (id: string) => review.txns.find((x) => x.id === id)?.payee ?? t("(bez primatelja)");
  const parts: ReactNode[] = [];
  if (check.before) parts.push(<>{t("Račun se nije slagao ni prije ovog izvoda:")} <Amount cents={check.before} /></>);
  for (const m of check.missing.slice(0, 5)) {
    parts.push(<>{t("Nije na izvodu, možda još nije proknjiženo:")} {formatDate(m.date)} {payee(m.id)} <Amount cents={m.amount} /></>);
  }
  if (check.missing.length > 5) parts.push(t("i još {n}", { n: check.missing.length - 5 }));
  if (check.unwritten) parts.push(<>{t("Stavke s izvoda koje se neće upisati:")} <Amount cents={check.unwritten} /></>);
  if (check.amounts) parts.push(<>{t("Razlike u iznosu kod prepoznatih stavki:")} <Amount cents={check.amounts} /></>);
  return (
    <div className="statement-balance">
      <div className="statement-balance-line">
        <span>{t("Saldo na izvodu")} <b><Amount cents={check.bank} signed={false} sensitive /></b></span>
        <span>{t("Račun nakon uvoza")} <b><Amount cents={check.app} signed={false} sensitive /></b></span>
        {check.difference === 0 ? <span className="amt pos">✓ {t("slaže se")}</span>
          : <span className="warn">{t("razlika {amount}", { amount: formatMoney(check.difference) })}</span>}
      </div>
      {check.difference !== 0 && parts.length > 0 && (
        <details>
          <summary>{t("Od čega je razlika")}</summary>
          <ul>{parts.map((x, i) => <li key={i}>{x}</li>)}</ul>
        </details>
      )}
      {review.empty && statement.startBalance !== null && statement.startBalance !== review.opening && (
        <label className="check">
          <input type="checkbox" checked={opening !== null} onChange={(e) => setOpening(e.target.checked)} />{" "}
          {t("Postavi početni saldo računa na {amount}, koliko je bilo prije prve stavke", { amount: formatMoney(statement.startBalance) })}
        </label>
      )}
    </div>
  );
}

/** What the user should know about the file. */
function Notes({ statement: s, usualBank, syncFailed }: { statement: Statement; usualBank: string | null; syncFailed: boolean }) {
  const notes: { text: string; warn: boolean }[] = [];
  const add = (text: string, warn = false) => notes.push({ text, warn });
  if (usualBank) add(t("Dosadašnji izvodi na ovom računu: {usual}. Ovaj: {bank}. Provjeri je li to pravi račun.", { usual: usualBank, bank: BANKS[s.format] }), true);
  if (syncFailed) add(t("Sinkronizacija nije uspjela. Ono što je upisano na drugom uređaju možda ovdje još nedostaje i moglo bi se udvostručiti."), true);
  for (const g of s.gaps.slice(0, 3)) add(t("Saldo se ne nastavlja: između {from} i {to} nedostaje stavka.", { from: formatDate(g.from), to: formatDate(g.to) }), true);
  if (s.unread.length) add(t("Redci datoteke koji nisu pročitani: {lines}", { lines: s.unread.slice(0, 10).join(", ") + (s.unread.length > 10 ? "…" : "") }), true);
  if (s.left.pending) add(t("Još nije proknjiženo: {n}. Doći će sa sljedećim izvodom.", { n: s.left.pending }));
  if (s.left.reverted) add(t("Otkazano: {n}. Ako je takva stavka na računu, obriši je.", { n: s.left.reverted }));
  if (s.left.currencies.length) add(t("Izostavljene su stavke u drugoj valuti: {list}.", { list: s.left.currencies.join(", ") }));
  if (s.left.products.length) add(t("Izostavljene su stavke drugih računa na izvodu: {list}.", { list: s.left.products.join(", ") }));
  if (!notes.length) return null;
  return <ul className="expense-notes statement-notes">{notes.map((n) => <li key={n.text} className={n.warn ? "warn" : undefined}>{n.text}</li>)}</ul>;
}

function RoundUps({ rows, others, roundUp, setRoundUp }: ReviewProps & { rows: ReviewRow[]; others: AccountSummary[] }) {
  const months = new Map<string, { n: number; sum: Cents }>();
  for (const r of rows) {
    const key = r.row.date.slice(0, 7);
    const m = months.get(key) ?? { n: 0, sum: 0 };
    months.set(key, { n: m.n + 1, sum: m.sum + r.row.amount });
  }
  return (
    <div className="statement-round">
      <p>{t("Banka je kupnje zaokružila i razliku prebacila u štednju. Upisuje se jedan prijenos po mjesecu.")}</p>
      <div className="statement-round-to">
        <label htmlFor="round-account">{t("Na račun")}</label>
        <select id="round-account" className="cell select" value={roundUp.accountId}
          onChange={(e) => setRoundUp({ mode: e.target.value ? "import" : "later", accountId: e.target.value })}>
          <option value="">{t("Odaberi račun…")}</option>
          {others.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <label className="check">
          <input type="checkbox" checked={roundUp.mode === "skip"}
            onChange={(e) => setRoundUp({ ...roundUp, mode: e.target.checked ? "skip" : roundUp.accountId ? "import" : "later" })} /> {t("Ne uvozi")}
        </label>
      </div>
      {!others.length && <p className="warn">{t("Nema drugog otvorenog računa. Dodaj račun štednje pa uvezi istu datoteku ponovno.")}</p>}
      <div className={roundUp.mode === "skip" ? "statement-off" : undefined}>
        {[...months].sort().map(([month, m]) => (
          <div key={month} className="statement-round-row">
            <span>{month.slice(5)}/{month.slice(0, 4)}.</span>
            <span className="muted">{tn(m.n, "stavka", "stavke", "stavki")}</span>
            <Amount cents={m.sum} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** A field over the list that changes every selected row at once. */
function BulkField({ kind, tools, onPick }: { kind: "payee" | "category"; tools: RowTools; onPick: (o: ComboOption) => void }) {
  const [text, setText] = useState("");
  const pick = (o: ComboOption) => {
    setText("");
    onPick(o);
  };
  return kind === "payee"
    ? <Combobox className="cell" text={text} options={tools.payees} placeholder={t("Primatelj…")} onTextChange={setText} onPick={pick} />
    : <CategoryField db={tools.db} kind="expense" className="cell" text={text} options={tools.categories} placeholder={t("Kategorija…")} onTextChange={setText} onPick={pick} />;
}

// ---------- a row ----------

const TxnText = ({ txn }: { txn: StatementTxn }) => (
  <>{formatDate(txn.date)} <b>{txn.payee ?? (txn.transferAccountId ? "" : t("(bez primatelja)"))}</b>{txn.category && <> {tx(txn.category)}</>} <Amount cents={txn.amount} /></>
);

const FROM: Record<"rule" | "history" | "shop", () => string> = {
  rule: () => t("zapamćeno"), history: () => t("iz povijesti"), shop: () => t("prema vrsti trgovine"),
};

const Row = memo(function Row({ r, choice, tools, selectable, selected, onSelect }: {
  r: ReviewRow; choice: StatementChoice | null; tools: RowTools; selectable: boolean; selected: boolean; onSelect: (index: number, on: boolean) => void;
}) {
  const { row } = r;
  const { narrow, onChoose } = tools;
  const settled = r.state === "imported" || (r.state === "skipped" && !choice);
  const off = choice?.kind === "skip" || (r.state === "skipped" && !choice);
  const menu: MenuItem[] = [];
  if (choice?.kind === "new") {
    if (!narrow && !choice.transferAccountId) menu.push({ label: t("Podijeli na kategorije…"), onClick: () => tools.onSplit(r, choice.splits.length ? choice.splits : r.suggestion.template, "new") });
    if (r.state === "maybe" || r.state === "entered") {
      menu.push({ label: t("Ipak je ista stavka"), onClick: () => onChoose(r, { kind: "match", txnId: r.txn!.id, takeAmount: false }) });
    }
    if (r.state === "due" && !r.due!.needsSplit) {
      menu.push({ label: t("Unesi kao nadolazeću"), onClick: () => onChoose(r, { kind: "due", recurringId: r.due!.recurringId, splits: null }) });
    }
    if (r.suggestion.from === "rule" && r.ruleKey) menu.push({ label: t("Zaboravi zapamćeno"), onClick: () => tools.onForget(r.ruleKey!), separator: true });
  }
  if (choice?.kind === "match" || choice?.kind === "due") menu.push({ label: t("Nova stavka"), onClick: () => onChoose(r, newChoice(r)) });
  if (choice?.kind !== "skip" && !settled) menu.push({ label: t("Ne uvozi"), onClick: () => onChoose(r, { kind: "skip" }) });

  const name = choice?.kind === "new" && choice.payeeName ? choice.payeeName : row.description;
  return (
    <div className={"statement-row" + (off ? " statement-off" : "") + (!choice && !settled ? " waits" : "")}>
      {selectable && <input type="checkbox" checked={selected} aria-label={t("Označi")} onChange={(e) => onSelect(row.index, e.target.checked)} />}
      <span className="statement-date">{formatDate(row.date)}</span>
      <span className="statement-name">
        <span className="ellipsis" title={row.description}>{narrow ? name : row.description}</span>
        {row.fee > 0 && <span className="muted small-note">{t("s naknadom {amount}", { amount: formatMoney(row.fee) })}</span>}
      </span>
      <span className="statement-amount"><Amount cents={row.amount} sensitive={row.amount > 0} /></span>
      <div className="statement-what">
        <What r={r} choice={choice} tools={tools} />
      </div>
      <span className="statement-menu">{menu.length > 0 && <RowMenu items={menu} />}</span>
    </div>
  );
});

/** What a row is or will be, with what can be done about it. */
function What({ r, choice, tools }: { r: ReviewRow; choice: StatementChoice | null; tools: RowTools }) {
  const { onChoose, narrow } = tools;
  const asNew = () => onChoose(r, newChoice(r));
  const change = <button className="link" onClick={() => onChoose(r, null)}>{t("Promijeni")}</button>;
  /** Decided by the user, who may think again; what the app decided by itself is changed in the menu. */
  const again = tabOf(r) === "check" && change;

  if (r.state === "imported") return <span className="muted">{t("uvezeno ranije")}{r.txn && <>: <TxnText txn={r.txn} /></>}</span>;
  if (choice?.kind === "skip") {
    return <span className="muted">{t("neće se uvesti")} <button className="link" onClick={() => (tabOf(r) === "check" ? onChoose(r, null) : asNew())}>{t("Vrati")}</button></span>;
  }
  if (choice?.kind === "match") {
    return <span>{t("već uneseno")}: <TxnText txn={r.txn!} />{choice.takeAmount && <> → <Amount cents={r.row.amount} /></>} {again}</span>;
  }
  if (choice?.kind === "due") {
    return <span>{t("nadolazeća stavka")}: <b>{r.due!.payee}</b> {r.due!.category && tx(r.due!.category)}, {t("rok {date}", { date: formatDate(r.due!.dueDate) })} {again}</span>;
  }
  if (choice?.kind === "new") {
    return narrow ? <NewSummary r={r} choice={choice} tools={tools} /> : <NewFields r={r} choice={choice} tools={tools} />;
  }

  // ----- not decided
  if (r.state === "skipped") {
    return <span className="muted">{t("preskočeno ranije, ili je transakcija obrisana")} <button className="link" onClick={asNew}>{t("Ipak uvezi")}</button></span>;
  }
  if (r.state === "maybe") {
    const other = r.txn!.amount !== r.row.amount;
    return (
      <div className="statement-ask">
        <span>{t("Imaš:")} <TxnText txn={r.txn!} /></span>
        <span className="statement-buttons">
          <button className="btn" onClick={() => onChoose(r, { kind: "match", txnId: r.txn!.id, takeAmount: false })}>{t("Isto je")}</button>
          {other && r.canTakeAmount && (
            <button className="btn" onClick={() => onChoose(r, { kind: "match", txnId: r.txn!.id, takeAmount: true })}>{t("Isto je, preuzmi iznos s izvoda")}</button>
          )}
          <button className="btn" onClick={asNew}>{t("Nova stavka")}</button>
        </span>
      </div>
    );
  }
  if (r.state === "due") {
    const { due } = r;
    return (
      <div className="statement-ask">
        <span>{t("Nadolazeće:")} <b>{due!.payee}</b> {due!.category && tx(due!.category)}, {t("rok {date}", { date: formatDate(due!.dueDate) })} <Amount cents={due!.amount} /></span>
        <span className="statement-buttons">
          <button className="btn" onClick={() => (due!.needsSplit ? tools.onSplit(r, due!.template, "due") : onChoose(r, { kind: "due", recurringId: due!.recurringId, splits: null }))}>
            {due!.needsSplit ? t("Unesi kao nadolazeću i podijeli…") : t("Unesi kao nadolazeću")}
          </button>
          <button className="btn" onClick={asNew}>{t("Nova stavka")}</button>
        </span>
      </div>
    );
  }
  if (r.suggestion.needsSplit) {
    return (
      <div className="statement-ask">
        <span>{t("Zapamćena podjela ne odgovara ovom iznosu.")}</span>
        <span className="statement-buttons">
          <button className="btn" onClick={() => tools.onSplit(r, r.suggestion.template, "new")}>{t("Podijeli…")}</button>
          <button className="btn" onClick={asNew}>{t("Bez podjele")}</button>
        </span>
      </div>
    );
  }
  return (
    <div className="statement-ask">
      <span className="statement-buttons">
        <select className="cell select" value="" aria-label={r.row.amount > 0 ? t("S mog računa…") : t("Na moj račun…")}
          onChange={(e) => tools.onChange(r, { transferAccountId: e.target.value, payeeId: null, payeeName: null, categoryId: null, splits: [] })}>
          <option value="">{r.row.amount > 0 ? t("S mog računa…") : t("Na moj račun…")}</option>
          {tools.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <button className="btn" onClick={() => { tools.onChange(r, {}); if (narrow) tools.onOpen(r); }}>
          {r.suggestion.payeeName ? t("Primatelj: {name}", { name: r.suggestion.payeeName }) : t("Primatelj…")}
        </button>
      </span>
    </div>
  );
}

/** The payee and category of a new row on a phone; a tap opens the fields. */
function NewSummary({ r, choice, tools }: { r: ReviewRow; choice: NewChoice; tools: RowTools }) {
  const what = categoryText(choice, tools);
  return (
    <button className="statement-summary" onClick={() => tools.onOpen(r)}>
      <span className={"ellipsis" + (what ? "" : " warn")}>{what || t("odaberi kategoriju")}</span>
      <span className="muted">›</span>
    </button>
  );
}

function categoryText(c: NewChoice, tools: RowTools): string {
  if (c.splits.length) return t("Split ({n})", { n: c.splits.length });
  const id = c.transferAccountId ? `x:${c.transferAccountId}` : c.categoryId ? `c:${c.categoryId}` : null;
  return id ? tools.categories.find((o) => o.id === id)?.label ?? "" : "";
}

/** Payee and category of a new transaction. */
function NewFields({ r, choice, tools, form = false }: { r: ReviewRow; choice: NewChoice; tools: RowTools; form?: boolean }) {
  const { db, onChange } = tools;
  /** What is being typed into the category field; null when it shows what is chosen. */
  const [typed, setTyped] = useState<string | null>(null);
  const sign = r.row.amount < 0 ? -1 : 1;
  const split = () => tools.onSplit(r, choice.splits.length ? choice.splits : r.suggestion.template, "new");

  const pickPayee = async (o: ComboOption) => {
    const patch: Partial<NewChoice> = { payeeId: o.id, payeeName: o.label };
    if (!choice.categoryId && !choice.splits.length) {
      const usual = await usualCategory(db, o.id, sign, r.row.amount).catch(() => null);
      if (usual) Object.assign(patch, usual);
    }
    onChange(r, patch);
  };

  const payee = !choice.transferAccountId && (
    <Combobox className="cell" text={choice.payeeName ?? ""} options={tools.payees} placeholder={t("Primatelj")}
      onTextChange={(v) => onChange(r, { payeeId: null, payeeName: v || null })} onPick={(o) => void pickPayee(o)} />
  );
  const category = (
    <div className="cat-cell">
      <CategoryField db={db} kind={sign > 0 ? "income" : "expense"} className="cell" options={tools.categories} placeholder={t("Kategorija")}
        text={typed ?? categoryText(choice, tools)} readOnly={choice.splits.length > 0} onClickReadOnly={split} invalid={!!typed?.trim()}
        onTextChange={(v) => {
          setTyped(v);
          onChange(r, { categoryId: null, ...(choice.transferAccountId ? { transferAccountId: null, payeeId: r.suggestion.payeeId, payeeName: r.suggestion.payeeName } : {}) });
        }}
        onPick={(o) => {
          setTyped(null);
          const patch = categoryPatch(o);
          // From a transfer back to a payment: the payee as suggested.
          if (choice.transferAccountId && !patch.transferAccountId) Object.assign(patch, { payeeId: r.suggestion.payeeId, payeeName: r.suggestion.payeeName });
          onChange(r, patch);
        }} />
      {!choice.transferAccountId && <button className="mini" title={t("Split na više kategorija")} onClick={split}>{t("Split")}</button>}
    </div>
  );
  if (form) {
    return (
      <div className="form-grid">
        {payee && <><label>{t("Primatelj")}</label>{payee}</>}
        <label>{t("Kategorija")}</label>
        {category}
      </div>
    );
  }
  const from = r.suggestion.from && sameAsSuggested(r, choice) ? FROM[r.suggestion.from]() : null;
  const isNew = !choice.payeeId && !choice.transferAccountId && !!choice.payeeName;
  return (
    <div className="statement-new">
      <div className={"statement-fields" + (payee ? "" : " one")}>{payee}{category}</div>
      <div className="statement-hint muted small-note">
        {[isNew && t("novi primatelj"), from].filter(Boolean).join(" · ")}
        <Remember r={r} choice={choice} tools={tools} />
      </div>
    </div>
  );
}

const sameAsSuggested = (r: ReviewRow, c: NewChoice): boolean =>
  c.categoryId === r.suggestion.categoryId && c.transferAccountId === r.suggestion.transferAccountId && c.payeeId === r.suggestion.payeeId;

function Remember({ r, choice, tools, same = 0 }: { r: ReviewRow; choice: NewChoice; tools: RowTools; same?: number }) {
  if (!r.ruleKey) return null;
  // An exception from what is remembered stays one, unless the user says otherwise.
  const text = r.suggestion.from === "rule" && !sameAsSuggested(r, choice) ? t("Od sada uvijek ovako") : t("Zapamti");
  return (
    <label className="check">
      <input type="checkbox" checked={choice.remember} onChange={(e) => tools.onChange(r, { remember: e.target.checked })} />{" "}
      {same ? t("{text} i primijeni na još {n}", { text, n: same }) : text}
    </label>
  );
}

/** A row on a phone, opened over the list. */
function Detail({ r, choice, tools, same, onDone }: {
  r: ReviewRow; choice: StatementChoice; tools: RowTools; same: number; onDone: () => void;
}) {
  const c = choice.kind === "new" ? choice : newChoice(r);
  return (
    <>
      <div className="statement-detail-head">
        <span>{formatDate(r.row.date)}</span>
        <Amount cents={r.row.amount} />
      </div>
      <NewFields r={r} choice={c} tools={tools} form />
      <p className="statement-remember"><Remember r={r} choice={c} tools={tools} same={same} /></p>
      <div className="modal-actions">
        <button className="btn" onClick={() => { tools.onChoose(r, { kind: "skip" }); onDone(); }}>{t("Ne uvozi")}</button>
        <button className="btn primary" onClick={onDone}>{t("Gotovo")}</button>
      </div>
    </>
  );
}
