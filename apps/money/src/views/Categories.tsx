import { useState, type KeyboardEvent, type ReactNode } from "react";
import {
  categoriesBelow,
  categoryHeight,
  createCategory,
  deleteCategory,
  listCategoryTree,
  MAX_CATEGORY_DEPTH,
  moveCategory,
  renameCategory,
  setCategoryHidden,
  type CategoryNode,
  type Db,
} from "@money/db";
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
  onAnalyze: (categoryId: string) => void;
}

type Inline = { mode: "rename"; id: string; text: string } | { mode: "add"; parentId: string; text: string } | null;

export function Categories({ db, version, onChanged, onAnalyze }: Props) {
  const { data: tree, error } = useAsync(() => listCategoryTree(db), [db, version]);
  const [showHidden, setShowHidden] = useState(false);
  const [filter, setFilter] = useState("");
  const [inline, setInline] = useState<Inline>(null);
  const [moving, setMoving] = useState<CategoryNode | null>(null);
  const [deleting, setDeleting] = useState<CategoryNode | null>(null);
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

  const nodes = tree ?? [];
  const f = filter.trim().toLowerCase();
  // A match shows with the categories above it and everything below it.
  const found = new Set<string>();
  if (f) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    for (const n of nodes) {
      if (n.depth === 0 || !n.name.toLowerCase().includes(f)) continue;
      for (let up: CategoryNode | undefined = n; up && !found.has(up.id); up = byId.get(up.parentId ?? "")) found.add(up.id);
      for (const id of categoriesBelow(nodes, n.id)) found.add(id);
    }
  }
  const visible = nodes.filter((n) => n.depth === 0 || ((showHidden || (!n.hidden && !n.hiddenAbove)) && (!f || found.has(n.id))));

  const saveInline = async () => {
    if (!inline) return;
    const ok = await run(() => inline.mode === "rename"
      ? renameCategory(db, inline.id, inline.text)
      : createCategory(db, inline.parentId, inline.text));
    if (ok) setInline(null);
  };
  const inlineKeys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") void saveInline();
    if (e.key === "Escape") setInline(null);
  };

  const inlineInput = (
    <span className="cat-inline">
      <input
        className="cell"
        autoFocus
        value={inline?.text ?? ""}
        placeholder={t("Naziv kategorije")}
        onChange={(e) => inline && setInline({ ...inline, text: e.target.value })}
        onKeyDown={inlineKeys}
      />
      <button className="mini primary" onClick={() => void saveInline()}>✓</button>
      <button className="mini" onClick={() => setInline(null)}>✕</button>
    </span>
  );

  return (
    <section className="view">
      <header className="view-header">
        <div>
          <h1>{t("Kategorije")}</h1>
          <div className="sub">{t("Do tri razine, npr. Automobil : Gorivo : Dizel. Brisanje korištene kategorije prebacuje transakcije u drugu.")}</div>
        </div>
        <div className="header-right">
          <label className="check">
            <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /> {t("Prikaži skrivene")}
          </label>
          <SearchField placeholder={t("Traži kategoriju…")} value={filter} onChange={setFilter} />
        </div>
      </header>
      {error ? <p className="error">{tError(error)}</p> : null}
      {/* Above the list, which may be scrolled; an open dialog shows it itself. */}
      {actionError && !moving && !deleting && (
        <div className="form-error" role="alert" ref={(el) => el?.scrollIntoView({ block: "nearest" })}>{actionError}</div>
      )}
      <div className="scroll">
        {nodes.filter((n, i) => n.depth === 0 && nodes.findIndex((o) => o.depth === 0 && o.kind === n.kind) === i).map((root) => (
          <div key={root.id} className="card">
            <div className="cat-card-head">
              <h2>{root.kind === "expense" ? t("Rashodi") : t("Prihodi")}</h2>
              <button className="mini" onClick={() => setInline({ mode: "add", parentId: root.id, text: "" })}>{t("+ Kategorija")}</button>
            </div>
            {inline?.mode === "add" && inline.parentId === root.id && <div className="cat-row depth-1">{inlineInput}</div>}
            {visible.filter((n) => n.depth > 0 && n.kind === root.kind).map((n) => (
              <div key={n.id}>
                <div className={`cat-row depth-${n.depth}` + (n.hidden ? " hidden-cat" : "")}>
                  {inline?.mode === "rename" && inline.id === n.id ? inlineInput : (
                    <span className="cat-name" onDoubleClick={() => setInline({ mode: "rename", id: n.id, text: n.name })}>
                      {n.name}
                      {n.hidden && <span className="badge">{t("skrivena")}</span>}
                    </span>
                  )}
                  <span className="muted cat-usage">
                    {n.usage
                      ? tn(n.usage, "transakcija", "transakcije", "transakcija").replace(String(n.usage), n.usage.toLocaleString("hr-HR"))
                      : t("nekorištena")}
                  </span>
                  <RowActions
                    primary={{ label: t("Analiza"), onClick: () => onAnalyze(n.id) }}
                    items={[
                      n.depth < MAX_CATEGORY_DEPTH && { label: t("Dodaj potkategoriju"), onClick: () => setInline({ mode: "add", parentId: n.id, text: "" }) },
                      { label: t("Preimenuj"), onClick: () => setInline({ mode: "rename", id: n.id, text: n.name }) },
                      { label: t("Premjesti"), onClick: () => { setActionError(null); setMoving(n); } },
                      { label: n.hidden ? t("Prikaži") : t("Sakrij"), onClick: () => void run(() => setCategoryHidden(db, n.id, !n.hidden)) },
                      { label: t("Obriši"), onClick: () => { setActionError(null); setDeleting(n); }, danger: true, separator: true },
                    ]}
                  />
                </div>
                {inline?.mode === "add" && inline.parentId === n.id && <div className={`cat-row depth-${n.depth + 1}`}>{inlineInput}</div>}
              </div>
            ))}
          </div>
        ))}
      </div>

      {moving && (
        <MoveDialog
          node={moving}
          nodes={nodes}
          error={actionError}
          onClose={() => setMoving(null)}
          onMove={async (parentId) => {
            if (await run(() => moveCategory(db, moving.id, parentId))) setMoving(null);
          }}
        />
      )}
      {deleting && (nodes.some((n) => n.parentId === deleting.id) ? (
        <HasChildrenDialog node={deleting} nodes={nodes} onClose={() => setDeleting(null)} />
      ) : deleting.usage + deleting.references > 0 ? (
        <DeleteDialog
          node={deleting}
          nodes={nodes}
          error={actionError}
          onClose={() => setDeleting(null)}
          onDelete={async (replacementId) => {
            if (await run(() => deleteCategory(db, deleting.id, replacementId))) setDeleting(null);
          }}
        />
      ) : (
        <ConfirmDialog
          title={t("Brisanje kategorije")}
          message={<>{rich(t("Obrisati nekorištenu kategoriju {name}?"), { name: <b>{deleting.name}</b> })}</>}
          confirmLabel={t("Obriši")}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const n = deleting;
            setDeleting(null);
            void run(() => deleteCategory(db, n.id, null));
          }}
        />
      ))}
    </section>
  );
}

function pathOf(n: CategoryNode): string {
  if (n.depth === 0) return n.kind === "expense" ? t("Rashodi (prva razina)") : t("Prihodi (prva razina)");
  return n.path;
}

/** A category with subcategories cannot be deleted: says so, and which ones they are. */
function HasChildrenDialog({ node, nodes, onClose }: { node: CategoryNode; nodes: CategoryNode[]; onClose: () => void }) {
  const children = nodes.filter((n) => n.parentId === node.id);
  return (
    <Modal title={t("Obriši „{name}”", { name: node.name })} onClose={onClose} width={440} fullScreen={false}>
      <p className="modal-body">
        {t("Kategorija ima potkategorije. Najprije ih premjesti ili obriši, a onda obriši nju:")}{" "}
        <b>{children.map((n) => (n.hidden ? `${n.name} (${t("skrivena")})` : n.name)).join(", ")}</b>
      </p>
      <div className="modal-actions">
        <button className="btn primary" autoFocus onClick={onClose}>{t("Zatvori")}</button>
      </div>
    </Modal>
  );
}

function MoveDialog({ node, nodes, error, onClose, onMove }: {
  node: CategoryNode; nodes: CategoryNode[]; error: string | null; onClose: () => void; onMove: (parentId: string) => void;
}) {
  const below = categoriesBelow(nodes, node.id);
  const levels = categoryHeight(nodes, node.id);
  const options: ComboOption[] = nodes
    .filter((n) => n.id !== node.id && n.id !== node.parentId && !below.includes(n.id) && n.depth + levels <= MAX_CATEGORY_DEPTH)
    .map((n) => ({ id: n.id, label: pathOf(n), treeLabel: n.depth ? n.name : undefined, depth: n.depth + 1 }));
  const [text, setText] = useState("");
  const [target, setTarget] = useState<string | null>(null);
  return (
    <Modal title={t("Premjesti „{name}”", { name: node.name })} onClose={onClose} width={480}>
      <p className="muted modal-hint">
        {below.length ? t("Potkategorije se premještaju zajedno s njom. Ponuđena su mjesta na kojima sve stane u tri razine.")
          : t("Odaberi novu nadređenu kategoriju ili prvu razinu.")}
      </p>
      <Combobox className="cell" text={text} options={options} placeholder={t("Novo mjesto")}
        onTextChange={(t) => { setText(t); setTarget(null); }} onPick={(o) => { setText(o.label); setTarget(o.id); }} />
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>{t("Odustani")}</button>
        <button className="btn primary" disabled={!target} onClick={() => target && onMove(target)}>{t("Premjesti")}</button>
      </div>
    </Modal>
  );
}

function DeleteDialog({ node, nodes, error, onClose, onDelete }: {
  node: CategoryNode; nodes: CategoryNode[]; error: string | null; onClose: () => void; onDelete: (replacementId: string) => void;
}) {
  const options: ComboOption[] = nodes
    .filter((n) => n.depth > 0 && n.id !== node.id && !n.hidden)
    .map((n) => ({ id: n.id, label: pathOf(n), hint: n.kind === "income" ? t("prihod") : undefined }));
  const [text, setText] = useState("");
  const [target, setTarget] = useState<string | null>(null);
  return (
    <Modal title={t("Obriši „{name}”", { name: node.name })} onClose={onClose} width={500}>
      <p className="modal-body">
        {rich(node.references > 0
          ? t("Kategoriju koristi {n} transakcija/stavki splita te {refs} ponavljajućih stavki ili stavki budžeta.")
          : t("Kategoriju koristi {n} transakcija/stavki splita."),
        { n: <b>{node.usage.toLocaleString("hr-HR")}</b>, refs: node.references })}
        {" "}{t("Odaberi kategoriju u koju će se sve prebaciti:")}
      </p>
      <Combobox className="cell" text={text} options={options} placeholder={t("Zamjenska kategorija")}
        onTextChange={(t) => { setText(t); setTarget(null); }} onPick={(o) => { setText(o.label); setTarget(o.id); }} />
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>{t("Odustani")}</button>
        <button className="btn danger" disabled={!target} onClick={() => target && onDelete(target)}>{t("Prebaci i obriši")}</button>
      </div>
    </Modal>
  );
}
