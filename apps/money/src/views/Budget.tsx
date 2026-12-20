import { useMemo, useState, type ReactNode } from "react";
import { addMonths, formatMoney, todayIso } from "@money/core";
import {
  deleteBudgetItem,
  getBudgetMonth,
  listBudgetGroups,
  listCategoryOptions,
  saveBudgetItem,
  type BudgetFrequency,
  type BudgetGroupOption,
  type BudgetKind,
  type BudgetLine,
  type BudgetTotals,
  type CategoryOption,
  type Db,
} from "@money/db";
import { Amount, monthLabel } from "../format.tsx";
import { useAsync } from "../useAsync.ts";
import { ConfirmDialog, Modal } from "../components/Modal.tsx";
import { Combobox } from "../components/Combobox.tsx";
import { categoryComboOptions } from "../components/categoryOptions.ts";
import { AmountInput, amountOf } from "../components/AmountInput.tsx";
import { t, tError } from "../i18n/index.ts";

interface Props {
  db: Db;
  version: number;
  onChanged: () => void;
}

export function Budget({ db, version, onChanged }: Props) {
  const [month, setMonth] = useState(() => todayIso().slice(0, 7));
  const { data, error } = useAsync(() => getBudgetMonth(db, month), [db, month, version]);
  const { data: categories } = useAsync(() => listCategoryOptions(db), [db, version]);
  const { data: groups } = useAsync(() => listBudgetGroups(db), [db, version]);
  const [editing, setEditing] = useState<{ kind: BudgetKind; line: BudgetLine | null } | null>(null);
  const [deleting, setDeleting] = useState<BudgetLine | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const shift = (n: number) => setMonth((m) => addMonths(`${m}-01`, n).slice(0, 7));

  const income = data?.lines.filter((l) => l.kind === "income") ?? [];
  const expense = data?.lines.filter((l) => l.kind === "expense") ?? [];
  const inc = data?.income;
  const exp = data?.expense;

  return (
    <section className="view">
      <header className="view-header">
        <div>
          <h1>{t("Budžet")}</h1>
          <div className="month-picker">
            <button onClick={() => shift(-1)} aria-label={t("Prethodni mjesec")}>‹</button>
            <span>{monthLabel(month)}</span>
            <button onClick={() => shift(1)} aria-label={t("Sljedeći mjesec")}>›</button>
          </div>
        </div>
        {inc && exp && (
          <div className="kpis">
            <Kpi sensitive label={t("Ostvareni prihod")} cents={inc.actual} sub={<>{t("plan")} <Amount cents={inc.plan} signed={false} /></>} />
            <Kpi label={t("Ostvareni rashod")} cents={exp.covered}
              sub={<>{t("plan")} <Amount cents={-exp.plan} signed={false} /></>}
              title={t("Rashodi u kategorijama koje pokrivaju stavke budžeta")} />
            <Kpi label={t("Preostalo od plana")} cents={exp.covered - exp.plan} />
            <Kpi sensitive label={t("Neto mjeseca")} cents={inc.actual + exp.actual} title={t("Svi prihodi minus svi rashodi u mjesecu")} />
          </div>
        )}
      </header>
      {error ? <p className="error">{tError(error)}</p> : null}
      {actionError && <div className="form-error">{actionError}</div>}
      <div className="scroll">
        {inc && (
          <div className="card sensitive-nums">
            <div className="card-head">
              <h2>{t("Prihodi")}</h2>
              <button className="mini" onClick={() => setEditing({ kind: "income", line: null })}>{t("+ Stavka")}</button>
            </div>
            {income.map((l) => <BudgetRow key={l.itemId} line={l} onEdit={() => setEditing({ kind: "income", line: l })} />)}
            <OtherRow kind="income" cents={inc.other} />
            <TotalRow kind="income" totals={inc} />
            {income.some((l) => l.actual === null) && (
              <p className="muted small-note">
                {t("Stavke bez kategorije (npr. iz Money-a) nemaju vlastito ostvarenje; njihov prihod je u „Ostali prihodi”. Uredi stavku i odaberi kategoriju da vidiš ostvarenje po stavci.")}
              </p>
            )}
          </div>
        )}
        {exp && (
          <div className="card">
            <div className="card-head">
              <h2>{t("Rashodi")}</h2>
              <button className="mini" onClick={() => setEditing({ kind: "expense", line: null })}>{t("+ Stavka")}</button>
            </div>
            {expense.map((l) => <BudgetRow key={l.itemId} line={l} onEdit={() => setEditing({ kind: "expense", line: l })} />)}
            <TotalRow kind="expense" totals={exp} />
            <OtherRow kind="expense" cents={exp.other} />
          </div>
        )}
      </div>

      {editing && categories && groups && (
        <BudgetItemDialog
          db={db}
          kind={editing.kind}
          line={editing.line}
          categories={categories}
          groups={groups}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChanged();
          }}
          onDelete={editing.line ? () => setDeleting(editing.line) : undefined}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={t("Brisanje stavke budžeta")}
          message={withBold(t("Obrisati stavku {name} iz budžeta? Transakcije se ne mijenjaju."), deleting.name)}
          confirmLabel={t("Obriši")}
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            const l = deleting;
            setDeleting(null);
            setEditing(null);
            setActionError(null);
            try {
              await deleteBudgetItem(db, l.itemId);
              onChanged();
            } catch (e) {
              setActionError(tError(e));
            }
          }}
        />
      )}
    </section>
  );
}

/** A text with {name} in it, the name in bold. */
function withBold(text: string, name: string): ReactNode {
  const [before, after = ""] = text.split("{name}");
  return <>{before}<b>{name}</b>{after}</>;
}

function Kpi({ label, cents, sub, title, sensitive = false }: {
  label: string; cents: number; sub?: ReactNode; title?: string; sensitive?: boolean;
}) {
  return (
    <div className={"kpi" + (sensitive ? " sensitive-nums" : "")} title={title}>
      <span className="label">{label}</span>
      <Amount cents={cents} currency="EUR" />
      {sub && <span className="kpi-sub muted">{sub}</span>}
    </div>
  );
}

/**
 * Progress of `done` against `plan` (both positive in the kind's direction). For expenses going
 * over the plan is bad; for income it is good.
 */
function Progress({ kind, done, plan }: { kind: BudgetKind; done: number; plan: number }) {
  const over = done > plan;
  const pct = plan > 0 ? Math.min(done / plan, 1) : done > 0 ? 1 : 0;
  const bad = kind === "expense" && over;
  const rest = Math.abs(plan - done);
  const text = kind === "expense"
    ? (over ? t("Prekoračeno za") : t("Preostalo"))
    : (over ? t("Više od plana za") : t("Nedostaje do plana"));
  return (
    <>
      <div className="bar">
        <div className={"fill" + (bad ? " over" : kind === "income" ? " income" : "")} style={{ width: `${Math.max(pct, 0) * 100}%` }} />
      </div>
      <div className={"budget-rest" + (bad ? " over" : over ? " good" : "")}>
        {text} <Amount cents={rest} signed={false} />
      </div>
    </>
  );
}

function BudgetRow({ line: l, onEdit }: { line: BudgetLine; onEdit: () => void }) {
  const sign = l.kind === "income" ? 1 : -1;
  const plan = sign * l.monthlyBudget;
  const done = l.actual === null ? null : sign * l.actual;
  return (
    <div className="budget-row" onDoubleClick={onEdit}>
      <div className="budget-top">
        <span className="name">
          {l.name}
          {l.frequency === "yearly" && <span className="badge" title={t("Godišnje {amount}", { amount: formatMoney(l.amount) })}>{t("godišnje")}</span>}
        </span>
        <span className="muted">{l.group}</span>
        <span className="num">
          {done === null
            ? <span className="muted">{t("plan")} <Amount cents={plan} signed={false} /></span>
            : <><Amount cents={done} signed={false} /> <span className="muted">/ <Amount cents={plan} signed={false} /></span></>}
        </span>
        <span className="row-actions">
          <button className="mini" onClick={onEdit}>{t("Uredi")}</button>
        </span>
      </div>
      {done === null
        ? <div className="budget-rest">{t("Bez kategorije: ostvarenje se ne prati po ovoj stavci.")}</div>
        : <Progress kind={l.kind} done={done} plan={plan} />}
    </div>
  );
}

function OtherRow({ kind, cents }: { kind: BudgetKind; cents: number }) {
  if (!cents) return null;
  return (
    <div className="budget-row other">
      <div className="budget-top">
        <span className="name">{kind === "income" ? t("Ostali prihodi") : t("Ostali rashodi")}</span>
        <span className="muted">{kind === "income" ? t("nisu u stavkama budžeta") : t("izvan budžeta, nisu u ukupnom")}</span>
        <span className="num"><Amount cents={kind === "income" ? cents : -cents} signed={false} /></span>
        <span />
      </div>
    </div>
  );
}

function TotalRow({ kind, totals }: { kind: BudgetKind; totals: BudgetTotals }) {
  const sign = kind === "income" ? 1 : -1;
  const plan = sign * totals.plan;
  const done = sign * (kind === "income" ? totals.actual : totals.covered);
  return (
    <div className="budget-row total">
      <div className="budget-top">
        <span className="name">{kind === "income" ? t("Ukupno prihodi") : t("Ukupno u budžetu")}</span>
        <span />
        <span className="num">
          <Amount cents={done} signed={false} /> <span className="muted">/ <Amount cents={plan} signed={false} /></span>
        </span>
        <span />
      </div>
      <Progress kind={kind} done={done} plan={plan} />
    </div>
  );
}

function BudgetItemDialog({ db, kind, line, categories, groups, onSaved, onDelete, onClose }: {
  db: Db; kind: BudgetKind; line: BudgetLine | null; categories: CategoryOption[]; groups: BudgetGroupOption[];
  onSaved: () => void; onDelete?: () => void; onClose: () => void;
}) {
  const mine = useMemo(() => categories.filter((c) => c.kind === kind), [categories, kind]);
  const options = useMemo(() => categoryComboOptions(mine), [mine]);
  const myGroups = groups.filter((g) => g.kind === kind);
  const initialCat = line?.categoryId ?? null;
  const [catId, setCatId] = useState<string | null>(initialCat);
  const [catText, setCatText] = useState(initialCat ? mine.find((c) => c.id === initialCat)?.path ?? "" : "");
  const [name, setName] = useState(line?.customName ?? "");
  const [groupId, setGroupId] = useState(line ? line.groupId ?? "" : myGroups[0]?.id ?? "");
  const [amountText, setAmountText] = useState(line ? formatMoney(line.amount) : "");
  const [frequency, setFrequency] = useState<BudgetFrequency>(line?.frequency ?? "monthly");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const amount = amountText.trim() ? amountOf(amountText) : 0;
  const save = async () => {
    if (saving) return;
    if (amount === null || amount < 0) return setError(t("Neispravan iznos."));
    if (catText.trim() && !catId) return setError(t("Odaberi kategoriju s popisa."));
    setSaving(true);
    try {
      await saveBudgetItem(db, {
        id: line?.itemId, kind, categoryId: catId, name: name.trim() || null, groupId: groupId || null, amount, frequency,
      });
      onSaved();
    } catch (e) {
      setError(tError(e));
    } finally {
      setSaving(false);
    }
  };

  const title = kind === "income"
    ? (line ? t("Stavka prihoda: {name}", { name: line.name }) : t("Nova stavka prihoda"))
    : (line ? t("Stavka rashoda: {name}", { name: line.name }) : t("Nova stavka rashoda"));
  return (
    <Modal title={title} onClose={onClose} width={520}>
      <div className="form-grid" onKeyDown={(e) => {
        if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement) && !e.defaultPrevented) {
          e.preventDefault();
          void save();
        }
      }}>
        <label>{t("Kategorija")}</label>
        <Combobox className="cell" text={catText} options={options}
          placeholder={kind === "income" ? t("Prihodna kategorija (neobavezno)") : t("Kategorija rashoda")}
          invalid={!!catText.trim() && !catId}
          onTextChange={(t) => { setCatText(t); setCatId(null); }}
          onPick={(o) => { setCatText(o.label); setCatId(o.id.slice(2)); }} />

        <label htmlFor="bi-name">{t("Naziv")}</label>
        <input id="bi-name" className="cell" value={name} onChange={(e) => setName(e.target.value)}
          placeholder={catId ? t("(naziv kategorije)") : kind === "income" ? t("npr. Plaća") : t("Naziv stavke")} />

        <label htmlFor="bi-group">{t("Grupa")}</label>
        <select id="bi-group" className="cell select" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
          <option value="">{t("(bez grupe)")}</option>
          {myGroups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>

        <label>{t("Iznos")}</label>
        <div className="form-inline">
          <div className="form-amount">
            <AmountInput value={amountText} onChange={setAmountText} ariaLabel={t("Iznos")} placeholder="0,00" />
          </div>
          <select className="cell select" value={frequency} aria-label={t("Učestalost")}
            onChange={(e) => setFrequency(e.target.value as BudgetFrequency)}>
            <option value="monthly">{t("mjesečno")}</option>
            <option value="yearly">{t("godišnje")}</option>
          </select>
          {frequency === "yearly" && amount !== null && amount > 0 && (
            <span className="muted">{t("= {amount} mjesečno", { amount: formatMoney(Math.round(amount / 12)) })}</span>
          )}
        </div>
      </div>
      {kind === "income" && !catId && (
        <p className="muted small-note">{t("Bez kategorije stavka ulazi samo u plan; ostvareni prihod tada se vidi u „Ostali prihodi”.")}</p>
      )}
      {error && <div className="form-error">{error}</div>}
      <div className="modal-actions">
        {onDelete && <button className="btn danger-outline" onClick={onDelete}>{t("Obriši stavku")}</button>}
        <span className="spacer" />
        <button className="btn" onClick={onClose}>{t("Odustani")}</button>
        <button className="btn primary" onClick={() => void save()} disabled={saving}>{t("Spremi")}</button>
      </div>
    </Modal>
  );
}
