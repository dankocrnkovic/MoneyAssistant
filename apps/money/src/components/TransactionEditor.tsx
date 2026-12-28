import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { addDays, adjustSplits, formatDate, formatMoney, parseHrDate, type IsoDate } from "@money/core";
import {
  lastForPayee,
  saveTransaction,
  type AccountSummary,
  type CategoryOption,
  type Db,
  type PayeeOption,
  type SplitInput,
  type TransactionInput,
} from "@money/db";
import { Combobox, type ComboOption } from "./Combobox.tsx";
import { CategoryField } from "./CategoryField.tsx";
import { SplitDialog } from "./SplitDialog.tsx";
import { categoryComboOptions } from "./categoryOptions.ts";
import { AmountInput, amountOf } from "./AmountInput.tsx";
import { DateInput } from "./DateInput.tsx";
import { t, tError } from "../i18n/index.ts";

type CategoryPick = { kind: "cat"; id: string } | { kind: "xfer"; accountId: string } | null;

interface Props {
  db: Db;
  accountId: string;
  accounts: AccountSummary[];
  payees: PayeeOption[];
  categories: CategoryOption[];
  /** Existing transaction to edit, or null for a new one. */
  initial: TransactionInput | null;
  defaultDate: IsoDate;
  onSaved: (id: string, date: IsoDate) => void;
  onCancel: () => void;
  /** Shown as a "Obriši" button when editing an existing transaction. */
  onDelete?: () => void;
  autoFocus?: boolean;
  /** "row" (default): one register line. "form": labelled fields with Cancel / submit buttons, for dialogs. */
  layout?: "row" | "form";
  /** Text of the submit button in the form layout (default "Spremi"). */
  submitLabel?: string;
  /** Replaces saving the transaction (e.g. saving a change to one recurring instance instead). */
  onSubmit?: (input: TransactionInput) => Promise<void>;
  /** An extra button on the left of the form layout's footer. */
  secondaryAction?: { label: string; onClick: () => void };
}

/** Inline register editor. Enter saves, Esc cancels, +/- in the date field moves a day. */
export function TransactionEditor(props: Props) {
  const { db, accountId, accounts, payees, categories, initial, defaultDate, onSaved, onCancel } = props;
  const accountName = (id: string) => accounts.find((a) => a.id === id)?.name ?? "?";
  const catPath = useMemo(() => new Map(categories.map((c) => [c.id, c.path])), [categories]);

  const form = props.layout === "form";
  // The form has a transfer as a kind of its own, with the other account below the amount; in the
  // register's line the other account is picked like a category.
  const [transfer, setTransfer] = useState(form && !!initial?.transferAccountId);
  const [otherId, setOtherId] = useState(form ? initial?.transferAccountId ?? "" : "");
  const others = accounts.filter((a) => a.id !== accountId && (!a.closed || a.id === otherId));
  /** The form's direction, also while there is no amount: money comes into this account. */
  const [deposit, setDeposit] = useState(!!initial && initial.amount > 0);
  /** The user has said what kind it is: a payee's last transaction does not change it. */
  const [kindChosen, setKindChosen] = useState(false);
  const pickTransfer = (id: string) => {
    setTransfer(true);
    setOtherId(id);
  };

  const initialPick: CategoryPick = initial?.transferAccountId
    ? form ? null : { kind: "xfer", accountId: initial.transferAccountId }
    : initial?.categoryId ? { kind: "cat", id: initial.categoryId } : null;
  const pickLabel = (p: CategoryPick) =>
    !p ? "" : p.kind === "xfer" ? `[${accountName(p.accountId)}]` : catPath.get(p.id) ?? "";

  const [dateText, setDateText] = useState(formatDate(initial?.date ?? defaultDate));
  const [number, setNumber] = useState(initial?.number ?? "");
  const [payeeText, setPayeeText] = useState(initial?.payeeName ?? "");
  const [payeeId, setPayeeId] = useState<string | null>(initial?.payeeId ?? null);
  const [pick, setPick] = useState<CategoryPick>(initialPick);
  const [catText, setCatText] = useState(pickLabel(initialPick));
  const [memo, setMemo] = useState(initial?.memo ?? "");
  const [outText, setOutText] = useState(initial && initial.amount < 0 ? formatMoney(-initial.amount) : "");
  const [inText, setInText] = useState(initial && initial.amount > 0 ? formatMoney(initial.amount) : "");
  const [splits, setSplits] = useState<SplitInput[]>(initial?.splits ?? []);
  const [splitOpen, setSplitOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const dateRef = useRef<HTMLInputElement>(null);
  const payeeRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);

  // The other account chosen as the transaction's own: the two change places.
  const [ownId, setOwnId] = useState(accountId);
  if (ownId !== accountId) {
    setOwnId(accountId);
    if (otherId === accountId) setOtherId(ownId);
  }

  useEffect(() => {
    // In a dialog the amount is what usually changes (a bill's actual sum); Enter then saves.
    if (props.autoFocus) (form && initial ? amountRef : initial ? payeeRef : dateRef).current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const payeeOptions: ComboOption[] = useMemo(() => payees.map((p) => ({ id: p.id, label: p.name })), [payees]);
  const categoryOptions: ComboOption[] = useMemo(
    () => categoryComboOptions(categories, accounts.filter((a) => a.id !== accountId && !a.closed)),
    [categories, accounts, accountId]);

  const signedAmount = (): number | null => {
    const out = outText.trim() ? amountOf(outText) : null;
    const inn = inText.trim() ? amountOf(inText) : null;
    if (outText.trim() && out === null) return NaN;
    if (inText.trim() && inn === null) return NaN;
    if (out === null && inn === null) return null;
    return (inn ?? 0) - (out ?? 0);
  };

  const applyAmount = (cents: number) => {
    setOutText(cents < 0 ? formatMoney(-cents) : "");
    setInText(cents > 0 ? formatMoney(cents) : "");
    if (cents) setDeposit(cents > 0);
  };

  const onPayeePick = async (o: ComboOption) => {
    setPayeeText(o.label);
    setPayeeId(o.id);
    // Money-style autofill from the payee's last transaction, for a new one without a category
    // yet: with no amount entered, the whole transaction; with one (typed, or read from a
    // receipt), only its category, a split taking the new amount on its largest line.
    if (initial?.id || initial?.recurring || pick || splits.length || transfer) return;
    const last = await lastForPayee(db, o.id, accountId);
    if (!last) return;
    const p: CategoryPick = last.transferAccountId && last.transferAccountId !== accountId
      ? { kind: "xfer", accountId: last.transferAccountId }
      : last.categoryId ? { kind: "cat", id: last.categoryId } : null;
    const amount = signedAmount();
    if (kindChosen && (p?.kind === "xfer" || last.amount > 0 !== deposit)) return;
    if (form && p?.kind === "xfer") {
      pickTransfer(p.accountId);
      if (amount === null) applyAmount(last.amount);
    } else if (amount === null) {
      setPick(p);
      setCatText(pickLabel(p));
      setSplits(last.splits);
      applyAmount(last.amount);
    } else {
      const lines = last.splits.length && !Number.isNaN(amount) ? adjustSplits(last.splits, amount) : null;
      if (last.splits.length && !lines?.length) return;
      setPick(lines ? null : p);
      setCatText(lines ? "" : pickLabel(p));
      setSplits(lines ?? []);
    }
    if (!memo) setMemo(last.memo ?? "");
  };

  // A new transfer needs no payee; one that has it (from Money) keeps it.
  const payeeShown = !transfer || (!!initial?.transferAccountId && !!initial.payeeName);

  const save = async () => {
    if (saving) return;
    const date = parseHrDate(dateText);
    if (!date) return setError(t("Neispravan datum."));
    let amount = signedAmount();
    if (Number.isNaN(amount)) return setError(t("Neispravan iznos."));
    if (amount === null) {
      if (!splits.length || transfer) return setError(t("Upiši iznos isplate ili uplate."));
      amount = splits.reduce((s, l) => s + l.amount, 0);
    }
    if (transfer && !otherId) return setError(t("Odaberi drugi račun za transfer."));
    if (!transfer && catText.trim() && !pick && !splits.length) return setError(t("Odaberi kategoriju ili račun za prijenos s popisa."));
    const samePayee = payeeId && payees.find((p) => p.id === payeeId)?.name === payeeText.trim();
    const input: TransactionInput = {
      id: initial?.id,
      accountId,
      date,
      amount,
      payeeId: samePayee && payeeShown ? payeeId : null,
      payeeName: (payeeShown && payeeText.trim()) || null,
      categoryId: !transfer && !splits.length && pick?.kind === "cat" ? pick.id : null,
      transferAccountId: transfer ? otherId : !splits.length && pick?.kind === "xfer" ? pick.accountId : null,
      memo: memo || null,
      number: number || null,
      splits: transfer ? [] : splits,
      // Entering a recurring item: keep the link so the schedule advances.
      recurring: initial && !initial.id ? initial.recurring : undefined,
    };
    setSaving(true);
    try {
      if (props.onSubmit) {
        await props.onSubmit(input);
        onSaved(initial?.id ?? "", date);
      } else {
        const id = await saveTransaction(db, input);
        onSaved(id, date);
      }
    } catch (e) {
      setError(tError(e));
    } finally {
      setSaving(false);
    }
  };

  const onKey = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
    }
  };

  const onDateKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "+" || e.key === "-") {
      e.preventDefault();
      const d = parseHrDate(dateText) ?? defaultDate;
      setDateText(formatDate(addDays(d, e.key === "+" ? 1 : -1)));
      return;
    }
    onKey(e);
  };

  const amountForSplit = signedAmount();
  const incoming = amountForSplit ? amountForSplit > 0 : form && deposit;

  const categoryField = (
    <div className="cat-cell">
      <CategoryField
        db={db}
        kind={incoming ? "income" : "expense"}
        className="cell"
        text={splits.length ? t("Split ({n})", { n: splits.length }) : catText}
        readOnly={splits.length > 0}
        onClickReadOnly={() => setSplitOpen(true)}
        options={categoryOptions}
        placeholder={t("Kategorija")}
        invalid={!!catText.trim() && !pick && !splits.length}
        onTextChange={(t) => { setCatText(t); setPick(null); }}
        onPick={(o) => {
          if (form && o.id.startsWith("x:")) {
            setCatText("");
            return pickTransfer(o.id.slice(2));
          }
          setCatText(o.label);
          setPick(o.id.startsWith("x:") ? { kind: "xfer", accountId: o.id.slice(2) } : { kind: "cat", id: o.id.slice(2) });
        }}
        onKeyDown={onKey}
      />
      <button className="mini" title={t("Split na više kategorija")} onClick={() => setSplitOpen(true)}
        disabled={pick?.kind === "xfer"}>{t("Split")}</button>
    </div>
  );

  const splitDialog = splitOpen && (
    <SplitDialog
      db={db}
      categories={categories}
      splits={splits}
      total={amountForSplit === null || Number.isNaN(amountForSplit) ? null : amountForSplit}
      sign={incoming ? 1 : -1}
      initialCategoryId={pick?.kind === "cat" ? pick.id : null}
      onClose={() => setSplitOpen(false)}
      onSave={(lines, total) => {
        setSplits(lines);
        applyAmount(total);
        if (lines.length) {
          setPick(null);
          setCatText("");
        }
        setSplitOpen(false);
        setError(null);
      }}
    />
  );

  if (form) {
    const amountText = deposit ? inText : outText;
    const setKind = (kind: "out" | "in" | "transfer") => {
      setKindChosen(true);
      setTransfer(kind === "transfer");
      setError(null);
      if (kind === "transfer" && !otherId && others.length === 1) setOtherId(others[0].id);
      // A transfer already there may also be one into this account.
      if (kind === "transfer" && transfer) return;
      const toDeposit = kind === "in";
      setDeposit(toDeposit);
      setInText(toDeposit ? amountText : "");
      setOutText(toDeposit ? "" : amountText);
    };
    const kinds = [
      { kind: "out" as const, label: t("Trošak"), on: !transfer && !deposit },
      { kind: "in" as const, label: t("Uplata"), on: !transfer && deposit },
      ...(others.length ? [{ kind: "transfer" as const, label: t("Transfer"), on: transfer }] : []),
    ];
    return (
      <div className="editor-form" onKeyDown={(e) => e.stopPropagation()}>
        <div className="form-grid">
          <label>{t("Iznos")}</label>
          <div className="form-inline">
            <div className="seg">
              {kinds.map((k) => (
                <button key={k.kind} className={k.on ? "on" : ""} aria-pressed={k.on} onClick={() => setKind(k.kind)}>{k.label}</button>
              ))}
            </div>
            <span className="form-amount big-amount">
              <AmountInput ref={amountRef} value={amountText} ariaLabel={t("Iznos")} placeholder="0,00"
                onChange={(v) => (deposit ? setInText(v) : setOutText(v))} onKeyDown={onKey} />
            </span>
          </div>
          {transfer && (
            <>
              <label htmlFor="transfer-account">{deposit ? t("S računa") : t("Na račun")}</label>
              <select id="transfer-account" className="cell select" value={otherId} onChange={(e) => { setOtherId(e.target.value); setError(null); }}>
                {!otherId && <option value="">{t("Odaberi račun…")}</option>}
                {others.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            </>
          )}
          <label>{t("Datum")}</label>
          <div className="form-inline">
            <DateInput ref={dateRef} value={dateText} onChange={setDateText} onKeyDown={onDateKey} ariaLabel={t("Datum")} />
          </div>
          {payeeShown && (
            <>
              <label>{t("Primatelj")}</label>
              <Combobox ref={payeeRef} className="cell" text={payeeText} options={payeeOptions} placeholder={t("Primatelj")}
                onTextChange={(v) => { setPayeeText(v); setPayeeId(null); }} onPick={onPayeePick} onKeyDown={onKey} />
            </>
          )}
          {!transfer && (
            <>
              <label>{t("Kategorija")}</label>
              {categoryField}
            </>
          )}
          <label>{t("Bilješka")}</label>
          <input className="cell" value={memo} onChange={(e) => setMemo(e.target.value)} onKeyDown={onKey} aria-label={t("Bilješka")} />
          <label>{t("Broj")}</label>
          <div className="form-inline">
            <input className="cell narrow-wide" value={number} onChange={(e) => setNumber(e.target.value)} onKeyDown={onKey} aria-label={t("Broj")} />
          </div>
        </div>
        {error && <div className="form-error">{error}</div>}
        <div className="modal-actions">
          {props.onDelete && initial?.id && (
            <button className="btn danger-outline" onClick={props.onDelete}>{t("Obriši")}</button>
          )}
          {props.secondaryAction && (
            <button className="btn" onClick={props.secondaryAction.onClick}>{props.secondaryAction.label}</button>
          )}
          <span className="spacer" />
          <button className="btn" onClick={onCancel}>{t("Odustani")}</button>
          <button className="btn primary btn-confirm" onClick={() => void save()} disabled={saving}>
            {props.submitLabel ?? t("Spremi")}
          </button>
        </div>
        {splitDialog}
      </div>
    );
  }

  return (
    <div className="editor" onKeyDown={(e) => e.stopPropagation()}>
      <div className="reg-cols line">
        <DateInput ref={dateRef} value={dateText} onChange={setDateText} onKeyDown={onDateKey} ariaLabel={t("Datum")} />
        <input className="cell" value={number} onChange={(e) => setNumber(e.target.value)} onKeyDown={onKey} aria-label={t("Broj")} />
        <Combobox ref={payeeRef} className="cell" text={payeeText} options={payeeOptions} placeholder={t("Primatelj")}
          onTextChange={(t) => { setPayeeText(t); setPayeeId(null); }} onPick={onPayeePick} onKeyDown={onKey} />
        {categoryField}
        <input className="cell" value={memo} placeholder={t("Bilješka")} onChange={(e) => setMemo(e.target.value)} onKeyDown={onKey} aria-label={t("Bilješka")} />
        <AmountInput value={outText} placeholder={t("Isplata")} ariaLabel={t("Isplata")}
          onChange={(t) => { setOutText(t); if (t) setInText(""); }} onKeyDown={onKey} />
        <AmountInput value={inText} placeholder={t("Uplata")} ariaLabel={t("Uplata")}
          onChange={(t) => { setInText(t); if (t) setOutText(""); }} onKeyDown={onKey} />
        <div className="editor-actions">
          {props.onDelete && initial?.id && (
            <button className="mini danger" title={t("Obriši transakciju")} onClick={props.onDelete}>{t("Obriši")}</button>
          )}
          <button className="mini primary" title={t("Spremi (Enter)")} onClick={() => void save()} disabled={saving}>✓</button>
          <button className="mini" title={t("Odustani (Esc)")} onClick={onCancel}>✕</button>
        </div>
      </div>
      {error && <div className="form-error">{error}</div>}
      {splitDialog}
    </div>
  );
}
