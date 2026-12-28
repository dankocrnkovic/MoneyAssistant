import { useRef, useState, type ComponentProps } from "react";
import {
  addCategory, loadCategoryRows, MAX_CATEGORY_DEPTH, planCategory, suggestCategoryPlace, type CategoryOption, type CategoryRow, type Db,
} from "@money/db";
import { categoriesChanged } from "../categoryList.ts";
import { useAsync } from "../useAsync.ts";
import { t, tError } from "../i18n/index.ts";
import { Combobox, type ComboOption } from "./Combobox.tsx";
import { Modal } from "./Modal.tsx";

type Kind = "income" | "expense";

/**
 * The category field of a transaction, a recurring item and a split line: a Combobox that can
 * also add a category that is not there yet, and picks it.
 */
export function CategoryField({ db, kind, ...props }: Omit<ComponentProps<typeof Combobox>, "create" | "ref"> & {
  db: Db;
  /** What the amount is; the kind offered first for a new category. */
  kind: Kind;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const close = () => {
    setAdding(null);
    inputRef.current?.focus();
  };
  return (
    <>
      <Combobox
        ref={inputRef}
        {...props}
        create={{
          label: (typed) => (typed ? t("+ Nova kategorija „{name}”…", { name: typed }) : t("+ Nova kategorija…")),
          none: t("Nema takve kategorije."),
          onCreate: setAdding,
        }}
      />
      {adding !== null && (
        <NewCategoryDialog
          db={db}
          text={adding}
          kind={kind}
          onClose={close}
          onDone={(c) => {
            categoriesChanged();
            props.onPick({ id: `c:${c.id}`, label: c.path });
            close();
          }}
        />
      )}
    </>
  );
}

interface DialogProps {
  db: Db;
  text: string;
  kind: Kind;
  onClose: () => void;
  onDone: (category: CategoryOption) => void;
}

function NewCategoryDialog(props: DialogProps) {
  const { data: tree, error } = useAsync(() => loadCategoryRows(props.db), [props.db]);
  return (
    <Modal title={t("Nova kategorija")} onClose={props.onClose} width={460} fullScreen={false}>
      {error ? <div className="form-error" role="alert">{tError(error)}</div> : null}
      {tree && <NewCategoryForm {...props} tree={tree} />}
    </Modal>
  );
}

function NewCategoryForm({ db, text, kind: initialKind, tree, onClose, onDone }: DialogProps & { tree: CategoryRow[] }) {
  const [initial] = useState(() => suggestCategoryPlace(tree, initialKind, text));
  const [kind, setKind] = useState(initialKind);
  const [name, setName] = useState(initial.name);
  const [parentId, setParentId] = useState(initial.parentId);
  const [parentText, setParentText] = useState(() => tree.find((n) => n.id === initial.parentId)?.path ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const plan = planCategory(tree, kind, parentId, name);
  const none = t("(ništa, glavna kategorija)");
  const parents: ComboOption[] = [
    { id: "", label: none },
    ...tree.filter((n) => n.kind === kind && n.depth > 0 && n.depth < MAX_CATEGORY_DEPTH
      && ((!n.hidden && !n.hiddenAbove) || n.id === initial.parentId))
      .map((n) => ({ id: n.id, label: n.path, treeLabel: n.name, depth: n.depth })),
  ];
  const setParent = (id: string | null, text: string) => {
    setParentId(id);
    setParentText(text);
    setError(null);
  };
  /** Typed, but not one from the list. */
  const parentUnknown = !!parentText.trim() && !parentId;

  const save = async () => {
    if (saving) return;
    if (plan.status === "empty") return setError(t("Upiši naziv kategorije."));
    if (parentUnknown) return setError(t("Odaberi nadređenu kategoriju s popisa."));
    setSaving(true);
    try {
      onDone(await addCategory(db, kind, parentId, name));
    } catch (e) {
      setError(tError(e));
      setSaving(false);
    }
  };

  const note = plan.status === "exists" ? t("Ova kategorija već postoji.")
    : plan.status === "hidden" ? t("Ova kategorija već postoji, ali je skrivena. Opet će se prikazivati u popisima.")
    : plan.status === "too-deep" ? t("Kategorije mogu imati najviše tri razine.")
    : plan.unhide.length ? t("Opet će se prikazivati i skrivena kategorija {name}.", { name: plan.unhide.map((c) => c.name).join(", ") })
    : plan.names.length > 1 ? t("Dodat će se i nadređena kategorija {name}.", { name: plan.names.slice(0, -1).join(" : ") })
    : null;

  return (
    // Inside the form of the transaction, whose Enter saves it: keys stay here.
    <div onKeyDown={(e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.defaultPrevented && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        void save();
      }
    }}>
      <div className="form-grid">
        <label htmlFor="new-category">{t("Naziv")}</label>
        <input id="new-category" className="cell" autoFocus value={name} placeholder={t("Naziv kategorije")}
          onChange={(e) => { setName(e.target.value); setError(null); }} />
        <label>{t("Vrsta")}</label>
        <div className="form-inline">
          <div className="seg">
            {([["expense", t("Rashod")], ["income", t("Prihod")]] as const).map(([k, label]) => (
              <button key={k} className={kind === k ? "on" : ""} aria-pressed={kind === k}
                onClick={() => { if (k !== kind) { setKind(k); setParent(null, ""); } }}>{label}</button>
            ))}
          </div>
        </div>
        <label>{t("Unutar")}</label>
        <Combobox className="cell" text={parentText} options={parents} placeholder={none} invalid={parentUnknown}
          onTextChange={(v) => setParent(null, v)} onPick={(o) => setParent(o.id || null, o.id ? o.label : "")} />
      </div>
      <p className="new-category-note" aria-live="polite">
        {plan.path && !parentUnknown && <b>{plan.path}</b>}
        {note && <span className={plan.status === "too-deep" ? "amt neg" : "muted"}>{note}</span>}
      </p>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>{t("Odustani")}</button>
        <button className="btn primary" disabled={saving || plan.status === "too-deep"} onClick={() => void save()}>
          {plan.status === "exists" ? t("Odaberi") : plan.status === "hidden" ? t("Prikaži i odaberi") : t("Dodaj i odaberi")}
        </button>
      </div>
    </div>
  );
}
