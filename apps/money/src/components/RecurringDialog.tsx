import { Fragment, useMemo, useState, type ReactNode } from "react";
import { addMonths, formatDate, formatMoney, parseHrDate, todayIso, type Frequency } from "@money/core";
import {
  saveRecurring,
  type AccountSummary,
  type CategoryOption,
  type Db,
  type PayeeOption,
  type RecurringInput,
  type SplitInput,
} from "@money/db";
import { Modal } from "./Modal.tsx";
import { Combobox, type ComboOption } from "./Combobox.tsx";
import { SplitDialog } from "./SplitDialog.tsx";
import { CategoryField } from "./CategoryField.tsx";
import { categoryComboOptions } from "./categoryOptions.ts";
import { AmountInput, amountOf } from "./AmountInput.tsx";
import { DateInput } from "./DateInput.tsx";
import { t, tError } from "../i18n/index.ts";

type EndMode = "never" | "date" | "count";

/** Interval unit words [one, more]; built at render so they follow the language. */
const units = (): Record<Exclude<Frequency, "once">, [string, string]> => ({
  daily: [t("dan"), t("dana")],
  weekly: [t("tjedan"), t("tjedna")],
  monthly: [t("mjesec"), t("mjeseca")],
  yearly: [t("godinu"), t("godine")],
});

interface Props {
  db: Db;
  accounts: AccountSummary[];
  payees: PayeeOption[];
  categories: CategoryOption[];
  /** Item to edit, or a new one: null, or without an id when it is filled in already. */
  initial: RecurringInput | null;
  /** Shown above the form. */
  header?: ReactNode;
  /** "Spremi" by default. */
  submitLabel?: string;
  /** Waited for, so a second click cannot save the item twice. */
  onSaved: (id: string) => void | Promise<void>;
  onDelete?: () => void;
  onClose: () => void;
}

/** Create or edit a recurring item: the transaction it enters and its schedule. */
export function RecurringDialog({ db, accounts, payees, categories, initial, header, submitLabel, onSaved, onDelete, onClose }: Props) {
  const isNew = !initial?.id;
  const open = accounts.filter((a) => !a.closed || a.id === initial?.accountId || a.id === initial?.transferAccountId);
  const catPath = useMemo(() => new Map(categories.map((c) => [c.id, c.path])), [categories]);

  const [accountId, setAccountId] = useState(initial?.accountId ?? open.find((a) => a.type !== "investment")?.id ?? open[0]?.id ?? "");
  const [payeeText, setPayeeText] = useState(initial?.payeeName ?? "");
  const [payeeId, setPayeeId] = useState<string | null>(initial?.payeeId ?? null);
  const [categoryId, setCategoryId] = useState<string | null>(initial?.categoryId ?? null);
  const [catText, setCatText] = useState((initial?.categoryId && catPath.get(initial.categoryId)) || "");
  // A transfer is a kind of its own, like in the form for a new transaction.
  const [transfer, setTransfer] = useState(!!initial?.transferAccountId);
  const [otherId, setOtherId] = useState(initial?.transferAccountId ?? "");
  const [splits, setSplits] = useState<SplitInput[]>(initial?.splits ?? []);
  const [splitOpen, setSplitOpen] = useState(false);
  const [deposit, setDeposit] = useState((initial?.amount ?? -1) > 0);
  const [amountText, setAmountText] = useState(initial?.amount ? formatMoney(Math.abs(initial.amount)) : "");
  const [memo, setMemo] = useState(initial?.memo ?? "");
  const [frequency, setFrequency] = useState<Frequency>(initial?.frequency ?? "monthly");
  const [interval, setInterval] = useState(String(initial?.interval ?? 1));
  const [nextText, setNextText] = useState(formatDate(initial?.nextDate ?? addMonths(todayIso(), 1)));
  const [endMode, setEndMode] = useState<EndMode>(initial?.remaining != null ? "count" : initial?.endDate ? "date" : "never");
  const [endText, setEndText] = useState(initial?.endDate ? formatDate(initial.endDate) : "");
  const [countText, setCountText] = useState(String(initial?.remaining ?? 12));
  const [auto, setAuto] = useState(initial?.autoEnterDays != null);
  const [autoDays, setAutoDays] = useState(String(initial?.autoEnterDays ?? 0));
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const payeeOptions: ComboOption[] = useMemo(() => payees.map((p) => ({ id: p.id, label: p.name })), [payees]);
  const categoryOptions = useMemo(
    () => categoryComboOptions(categories, open.filter((a) => a.id !== accountId && !a.closed)),
    [categories, open, accountId]);

  const others = open.filter((a) => a.id !== accountId && (!a.closed || a.id === otherId));
  // A new transfer needs no payee; one that has it (from Money) keeps it.
  const payeeShown = !transfer || (!!initial?.transferAccountId && !!initial.payeeName);
  const setKind = (kind: "out" | "in" | "transfer") => {
    setError(null);
    setTransfer(kind === "transfer");
    if (kind === "transfer" && !otherId && others.length === 1) setOtherId(others[0].id);
    // A transfer already there may also be one into this account.
    if (kind === "transfer" && transfer) return;
    setDeposit(kind === "in");
  };
  const chooseAccount = (id: string) => {
    // The other account of the transfer chosen as the item's own: the two change places.
    if (id === otherId) setOtherId(accountId);
    setAccountId(id);
  };

  const sign = deposit ? 1 : -1;
  const parsedAmount = amountText.trim() ? amountOf(amountText) : null;
  const signedAmount = parsedAmount === null ? null : sign * Math.abs(parsedAmount);

  const save = async () => {
    if (saving) return;
    const nextDate = parseHrDate(nextText);
    if (!nextDate) return setError(t("Neispravan datum sljedećeg roka."));
    let amount = signedAmount;
    if (amountText.trim() && parsedAmount === null) return setError(t("Neispravan iznos."));
    if (amount === null) amount = transfer ? 0 : splits.reduce((s, l) => s + l.amount, 0);
    if (transfer && !otherId) return setError(t("Odaberi drugi račun za transfer."));
    if (!transfer && catText.trim() && !categoryId && !splits.length) return setError(t("Odaberi kategoriju ili račun za prijenos s popisa."));
    const endDate = endMode === "date" ? parseHrDate(endText) : null;
    if (endMode === "date" && !endDate) return setError(t("Neispravan datum završetka."));
    const samePayee = payeeId && payees.find((p) => p.id === payeeId)?.name === payeeText.trim();
    const input: RecurringInput = {
      id: initial?.id,
      accountId,
      payeeId: samePayee && payeeShown ? payeeId : null,
      payeeName: (payeeShown && payeeText.trim()) || null,
      categoryId: !transfer && !splits.length ? categoryId : null,
      transferAccountId: transfer ? otherId : null,
      amount,
      memo: memo || null,
      splits: transfer ? [] : splits,
      frequency,
      interval: frequency === "once" ? 1 : Number(interval),
      nextDate,
      endDate: frequency === "once" ? null : endDate,
      remaining: frequency === "once" || endMode !== "count" ? null : Number(countText),
      autoEnterDays: auto ? Number(autoDays) : null,
    };
    setSaving(true);
    try {
      await onSaved(await saveRecurring(db, input));
    } catch (e) {
      setError(tError(e));
    } finally {
      setSaving(false);
    }
  };

  const unit = frequency === "once" ? null : units()[frequency];
  const kinds = [
    { kind: "out" as const, label: t("Isplata"), on: !transfer && !deposit },
    { kind: "in" as const, label: t("Uplata"), on: !transfer && deposit },
    ...(transfer || others.length ? [{ kind: "transfer" as const, label: t("Transfer"), on: transfer }] : []),
  ];
  const ownAccount = (
    <Fragment key="own">
      <label htmlFor="rec-account">{!transfer ? t("Račun") : deposit ? t("Na račun") : t("S računa")}</label>
      <select id="rec-account" className="cell select" value={accountId} onChange={(e) => chooseAccount(e.target.value)}>
        {open.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>
    </Fragment>
  );
  const otherAccount = transfer && (
    <Fragment key="other">
      <label htmlFor="rec-other">{deposit ? t("S računa") : t("Na račun")}</label>
      <select id="rec-other" className="cell select" value={otherId} onChange={(e) => { setOtherId(e.target.value); setError(null); }}>
        {!otherId && <option value="">{t("Odaberi račun…")}</option>}
        {others.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>
    </Fragment>
  );
  return (
    <Modal title={isNew ? t("Nova ponavljajuća stavka") : t("Uređivanje ponavljajuće stavke")} onClose={onClose} width={640}>
      {header}
      <div className="form-grid" onKeyDown={(e) => {
        if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement) && !e.defaultPrevented) {
          e.preventDefault();
          void save();
        }
      }}>
        <span className="form-section">{t("Transakcija")}</span>

        <label>{t("Iznos")}</label>
        <div className="form-inline">
          <div className="seg">
            {kinds.map((k) => (
              <button key={k.kind} className={k.on ? "on" : ""} aria-pressed={k.on} onClick={() => setKind(k.kind)}>{k.label}</button>
            ))}
          </div>
          <div className="form-amount">
            <AmountInput value={amountText} ariaLabel={t("Iznos")} placeholder="0,00"
              onChange={setAmountText} />
          </div>
        </div>

        {deposit ? [otherAccount, ownAccount] : [ownAccount, otherAccount]}

        {payeeShown && (
          <>
            <label>{t("Primatelj")}</label>
            <Combobox className="cell" text={payeeText} options={payeeOptions} placeholder={t("Primatelj")}
              onTextChange={(t) => { setPayeeText(t); setPayeeId(null); }}
              onPick={(o) => { setPayeeText(o.label); setPayeeId(o.id); }} />
          </>
        )}

        {!transfer && (
          <>
            <label>{t("Kategorija")}</label>
            <div className="cat-cell">
              <CategoryField
                db={db}
                kind={deposit ? "income" : "expense"}
                className="cell"
                text={splits.length ? t("Split ({n})", { n: splits.length }) : catText}
                readOnly={splits.length > 0}
                onClickReadOnly={() => setSplitOpen(true)}
                options={categoryOptions}
                placeholder={t("Kategorija")}
                invalid={!!catText.trim() && !categoryId && !splits.length}
                onTextChange={(t) => { setCatText(t); setCategoryId(null); }}
                onPick={(o) => {
                  if (o.id.startsWith("x:")) {
                    setCatText("");
                    setTransfer(true);
                    setOtherId(o.id.slice(2));
                    return;
                  }
                  setCatText(o.label);
                  setCategoryId(o.id.slice(2));
                }}
              />
              <button className="mini" title={t("Split na više kategorija")} onClick={() => setSplitOpen(true)}>{t("Split")}</button>
            </div>
          </>
        )}

        <label htmlFor="rec-memo">{t("Bilješka")}</label>
        <input id="rec-memo" className="cell" value={memo} onChange={(e) => setMemo(e.target.value)} />

        <span className="form-section">{t("Raspored")}</span>

        <label htmlFor="rec-freq">{t("Učestalost")}</label>
        <div className="form-inline">
          <select id="rec-freq" className="cell select" value={frequency} onChange={(e) => setFrequency(e.target.value as Frequency)}>
            <option value="once">{t("Jednom")}</option>
            <option value="daily">{t("Dnevno")}</option>
            <option value="weekly">{t("Tjedno")}</option>
            <option value="monthly">{t("Mjesečno")}</option>
            <option value="yearly">{t("Godišnje")}</option>
          </select>
          {unit && (
            <>
              <span className="muted">{t("svakih")}</span>
              <input className="cell num narrow" value={interval} inputMode="numeric" aria-label={t("Razmak")}
                onChange={(e) => setInterval(e.target.value.replace(/\D/g, ""))} />
              <span className="muted">{interval === "1" ? unit[0] : unit[1]}</span>
            </>
          )}
        </div>

        <label htmlFor="rec-next">{frequency === "once" ? t("Datum") : t("Sljedeći rok")}</label>
        <div className="form-inline">
          <DateInput id="rec-next" value={nextText} onChange={setNextText} />
          {!isNew && <span className="muted small-note">{t("Izmjena vrijedi od ove pojave nadalje; unesene transakcije se ne mijenjaju.")}</span>}
        </div>

        {frequency !== "once" && (
          <>
            <label htmlFor="rec-end">{t("Završetak")}</label>
            <div className="form-inline">
              <select id="rec-end" className="cell select" value={endMode} onChange={(e) => setEndMode(e.target.value as EndMode)}>
                <option value="never">{t("Bez završetka")}</option>
                <option value="date">{t("Na datum")}</option>
                <option value="count">{t("Nakon broja pojava")}</option>
              </select>
              {endMode === "date" && (
                <DateInput value={endText} placeholder={t("dd.mm.gggg.")} ariaLabel={t("Datum završetka")} onChange={setEndText} />
              )}
              {endMode === "count" && (
                <>
                  <input className="cell num narrow" value={countText} inputMode="numeric" aria-label={t("Broj preostalih pojava")}
                    onChange={(e) => setCountText(e.target.value.replace(/\D/g, ""))} />
                  <span className="muted">{t("preostalih (uključujući sljedeću)")}</span>
                </>
              )}
            </div>
          </>
        )}

        <label>{t("Automatski unos")}</label>
        <div className="form-inline">
          <label className="check">
            <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
            {t("Unesi automatski")}
          </label>
          {auto && (
            <>
              <input className="cell num narrow" value={autoDays} inputMode="numeric" aria-label={t("Dana prije roka")}
                onChange={(e) => setAutoDays(e.target.value.replace(/\D/g, ""))} />
              <span className="muted">{t("dana prije roka")}</span>
            </>
          )}
        </div>
      </div>

      {error && <div className="form-error">{error}</div>}
      <div className="modal-actions">
        {onDelete && <button className="btn danger-outline" onClick={onDelete}>{t("Obriši stavku")}</button>}
        <span className="spacer" />
        <button className="btn" onClick={onClose}>{t("Odustani")}</button>
        <button className="btn primary" onClick={() => void save()} disabled={saving}>{submitLabel ?? t("Spremi")}</button>
      </div>

      {splitOpen && (
        <SplitDialog
          db={db}
          categories={categories}
          splits={splits}
          total={signedAmount}
          sign={sign}
          initialCategoryId={categoryId}
          onClose={() => setSplitOpen(false)}
          onSave={(lines, total) => {
            setSplits(lines);
            setDeposit(total > 0);
            setAmountText(total ? formatMoney(Math.abs(total)) : "");
            if (lines.length) { setCategoryId(null); setCatText(""); }
            setSplitOpen(false);
            setError(null);
          }}
        />
      )}
    </Modal>
  );
}
