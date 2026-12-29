import { useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  createPayee,
  deletePayee,
  listPayeeDetails,
  renamePayee,
  setPayeeHidden,
  type Db,
  type PayeeDetails,
} from "@money/db";
import { Amount, formatDate } from "../format.tsx";
import { useAsync } from "../useAsync.ts";
import { SearchField } from "../components/SearchField.tsx";
import { RowActions } from "../components/RowMenu.tsx";
import { ConfirmDialog, Modal } from "../components/Modal.tsx";
import { Combobox, type ComboOption } from "../components/Combobox.tsx";
import { t, tError, tn } from "../i18n/index.ts";

/** A translated text with {placeholders} replaced by elements (e.g. bold names). */
function rich(text: string, values: Record<string, ReactNode>): ReactNode {
  return text.split(/\{(\w+)\}/).map((part, i) => (i % 2 ? <span key={i}>{values[part]}</span> : part));
}

interface Props {
  db: Db;
  version: number;
  onChanged: () => void;
  onAnalyze: (payee: { id: string; name: string }) => void;
}

type SortKey = "name" | "usage" | "lastDate" | "total";
type Inline = { mode: "rename"; id: string; text: string } | { mode: "add"; text: string } | null;

export function Payees({ db, version, onChanged, onAnalyze }: Props) {
  const { data, error } = useAsync(() => listPayeeDetails(db), [db, version]);
  const [filter, setFilter] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "name", desc: false });
  const [inline, setInline] = useState<Inline>(null);
  const [deleting, setDeleting] = useState<PayeeDetails | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>) => {
    setActionError(null);
    try {
      await action();
      onChanged();
      return true;
    } catch (e) {
      setActionError(tError(e));
      return false;
    }
  };

  const rows = useMemo(() => {
    const f = filter.trim().toLowerCase();
    const list = (data ?? []).filter((p) => (showHidden || !p.hidden) && (!f || p.name.toLowerCase().includes(f)));
    const dir = sort.desc ? -1 : 1;
    return list.sort((a, b) => {
      const k = sort.key;
      if (k === "name") return dir * a.name.localeCompare(b.name, "hr");
      const av = k === "lastDate" ? a.lastDate ?? "" : k === "total" ? a.total : a.usage;
      const bv = k === "lastDate" ? b.lastDate ?? "" : k === "total" ? b.total : b.usage;
      return dir * (av < bv ? -1 : av > bv ? 1 : 0);
    });
  }, [data, filter, showHidden, sort]);

  const sortBy = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: key !== "name" }));
  const arrow = (key: SortKey) => (sort.key === key ? (sort.desc ? " ▾" : " ▴") : "");

  const saveInline = async () => {
    if (!inline) return;
    const ok = await run(() => (inline.mode === "rename" ? renamePayee(db, inline.id, inline.text) : createPayee(db, inline.text)));
    if (ok) setInline(null);
  };
  const inlineKeys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") void saveInline();
    if (e.key === "Escape") setInline(null);
  };
  const inlineInput = (
    <span className="cat-inline">
      <input className="cell" autoFocus value={inline?.text ?? ""} placeholder={t("Naziv primatelja")}
        onChange={(e) => inline && setInline({ ...inline, text: e.target.value })} onKeyDown={inlineKeys} />
      <button className="mini primary" onClick={() => void saveInline()}>✓</button>
      <button className="mini" onClick={() => setInline(null)}>✕</button>
    </span>
  );

  const total = data?.filter((p) => !p.hidden).length ?? 0;
  return (
    <section className="view">
      <header className="view-header">
        <div>
          <h1>{t("Primatelji")}</h1>
          <div className="sub">{t("{count} · duplikate spoji brisanjem uz prebacivanje transakcija na pravog primatelja", {
            count: tn(total, "primatelj", "primatelja", "primatelja").replace(String(total), total.toLocaleString("hr-HR")),
          })}</div>
        </div>
        <div className="header-right">
          <label className="check">
            <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /> {t("Prikaži skrivene")}
          </label>
          <SearchField placeholder={t("Traži primatelja…")} value={filter} onChange={setFilter} />
          <button className="btn primary" onClick={() => setInline({ mode: "add", text: filter })}>{t("+ Primatelj")}</button>
        </div>
      </header>
      {error ? <p className="error">{tError(error)}</p> : null}
      <div className="scroll">
        {actionError && <div className="form-error">{actionError}</div>}
        <div className="card">
          <div className="payee-cols grid-head">
            <button className="th" onClick={() => sortBy("name")}>{t("Naziv")}{arrow("name")}</button>
            <button className="th num" onClick={() => sortBy("usage")}>{t("Transakcije")}{arrow("usage")}</button>
            <button className="th num" onClick={() => sortBy("lastDate")}>{t("Zadnja")}{arrow("lastDate")}</button>
            <button className="th num" onClick={() => sortBy("total")}>{t("Ukupno")}{arrow("total")}</button>
            <span />
          </div>
          {inline?.mode === "add" && <div className="payee-cols line">{inlineInput}</div>}
          {rows.map((p) => (
            <div key={p.id} className={"payee-cols line" + (p.hidden ? " hidden-cat" : "")}>
              {inline?.mode === "rename" && inline.id === p.id ? inlineInput : (
                <span className="with-badges cat-name" onDoubleClick={() => setInline({ mode: "rename", id: p.id, text: p.name })}>
                  <span className="ellipsis" title={p.name}>{p.name}</span>
                  {p.hidden && <span className="badge">{t("skriven")}</span>}
                  {p.recurring > 0 && <span className="badge" title={t("Koristi se u ponavljajućim stavkama")}>{t("ponavljajuće")}</span>}
                </span>
              )}
              <span className="num muted">{p.usage ? p.usage.toLocaleString("hr-HR") : "—"}</span>
              <span className="num muted">{p.lastDate ? formatDate(p.lastDate) : "—"}</span>
              <span className="num">{p.usage ? <Amount cents={p.total} /> : <span className="muted">—</span>}</span>
              <RowActions
                primary={{ label: t("Analiza"), onClick: () => onAnalyze({ id: p.id, name: p.name }), disabled: !p.usage }}
                items={[
                  { label: t("Preimenuj"), onClick: () => setInline({ mode: "rename", id: p.id, text: p.name }) },
                  { label: p.hidden ? t("Prikaži") : t("Sakrij"), onClick: () => void run(() => setPayeeHidden(db, p.id, !p.hidden)) },
                  { label: p.usage + p.recurring ? t("Spoji/Obriši") : t("Obriši"), onClick: () => setDeleting(p), danger: true, separator: true },
                ]}
              />
            </div>
          ))}
          {rows.length === 0 && <p className="muted">{t("Nema primatelja za ovaj upit.")}</p>}
        </div>
      </div>

      {deleting && (deleting.usage + deleting.recurring > 0 ? (
        <MergeDialog
          payee={deleting}
          payees={data ?? []}
          onClose={() => setDeleting(null)}
          onConfirm={async (replacementId) => {
            if (await run(() => deletePayee(db, deleting.id, replacementId))) setDeleting(null);
          }}
        />
      ) : (
        <ConfirmDialog
          title={t("Brisanje primatelja")}
          message={<>{rich(t("Obrisati nekorištenog primatelja {name}?"), { name: <b>{deleting.name}</b> })}</>}
          confirmLabel={t("Obriši")}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const p = deleting;
            setDeleting(null);
            void run(() => deletePayee(db, p.id, null));
          }}
        />
      ))}
    </section>
  );
}

function MergeDialog({ payee, payees, onClose, onConfirm }: {
  payee: PayeeDetails; payees: PayeeDetails[]; onClose: () => void; onConfirm: (replacementId: string | null) => void;
}) {
  const options: ComboOption[] = payees
    .filter((p) => p.id !== payee.id && !p.hidden)
    .map((p) => ({ id: p.id, label: p.name, hint: p.usage ? t("{n} trans.", { n: p.usage }) : undefined }));
  const [text, setText] = useState("");
  const [target, setTarget] = useState<string | null>(null);
  const [none, setNone] = useState(false);
  return (
    <Modal title={t("Spoji ili obriši „{name}”", { name: payee.name })} onClose={onClose} width={520}>
      <p className="modal-body">
        {rich(payee.recurring > 0
          ? t("Primatelja koristi {n} transakcija i {recurring} ponavljajućih stavki.")
          : t("Primatelja koristi {n} transakcija."),
        { n: <b>{payee.usage.toLocaleString("hr-HR")}</b>, recurring: payee.recurring })}
        {" "}{t("Odaberi primatelja na kojeg se sve prebacuje (spajanje duplikata):")}
      </p>
      <Combobox className="cell" text={text} options={options} placeholder={t("Primatelj na kojeg se prebacuje")}
        readOnly={none}
        onTextChange={(t) => { setText(t); setTarget(null); }} onPick={(o) => { setText(o.label); setTarget(o.id); }} />
      <label className="check modal-check">
        <input type="checkbox" checked={none} onChange={(e) => { setNone(e.target.checked); setText(""); setTarget(null); }} />
        {t("Ne prebacuj, ostavi transakcije bez primatelja")}
      </label>
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>{t("Odustani")}</button>
        <button className="btn danger" disabled={!target && !none} onClick={() => onConfirm(none ? null : target)}>
          {none ? t("Obriši") : t("Spoji i obriši")}
        </button>
      </div>
    </Modal>
  );
}
