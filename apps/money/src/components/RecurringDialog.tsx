import { useMemo, useState, type ReactNode } from "react";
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

type Pick = { kind: "cat"; id: string } | { kind: "xfer"; accountId: string } | null;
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
  const accountName = (id: string) => accounts.find((a) => a.id === id)?.name ?? "?";
  const catPath = useMemo(() => new Map(categories.map((c) => [c.id, c.path])), [categories]);
  const pickLabel = (p: Pick) => (!p ? "" : p.kind === "xfer" ? `[${accountName(p.accountId)}]` : catPath.get(p.id) ?? "");

  const initialPick: Pick = initial?.transferAccountId
    ? { kind: "xfer", accountId: initial.transferAccountId }
    : initial?.categoryId ? { kind: "cat", id: initial.categoryId } : null;

  const [accountId, setAccountId] = useState(initial?.accountId ?? open.find((a) => a.type !== "investment")?.id ?? open[0]?.id ?? "");
  const [payeeText, setPayeeText] = useState(initial?.payeeName ?? "");
  const [payeeId, setPayeeId] = useState<string | null>(initial?.payeeId ?? null);
  const [pick, setPick] = useState<Pick>(initialPick);
  const [catText, setCatText] = useState(pickLabel(initialPick));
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

  const sign = deposit ? 1 : -1;
  const parsedAmount = amountText.trim() ? amountOf(amountText) : null;
  const signedAmount = parsedAmount === null ? null : sign * Math.abs(parsedAmount);

  const save = async () => {
    if (saving) return;
    const nextDate = parseHrDate(nextText);
    if (!nextDate) return setError(t("Neispravan datum sljedećeg roka."));
    let amount = signedAmount;
    if (amountText.trim() && parsedAmount === null) return setError(t("Neispravan iznos."));
    if (amount === null) amount = splits.reduce((s, l) => s + l.amount, 0);
    if (catText.trim() && !pick && !splits.length) return setError(t("Odaberi kategoriju ili račun za prijenos s popisa."));
    const endDate = endMode === "date" ? parseHrDate(endText) : null;
    if (endMode === "date" && !endDate) return setError(t("Neispravan datum završetka."));
    const samePayee = payeeId && payees.find((p) => p.id === payeeId)?.name === payeeText.trim();
    const input: RecurringInput = {
      id: initial?.id,
      accountId,
      payeeId: samePayee ? payeeId : null,
      payeeName: payeeText.trim() || null,
      categoryId: !splits.length && pick?.kind === "cat" ? pick.id : null,
      transferAccountId: !splits.length && pick?.kind === "xfer" ? pick.accountId : null,
      amount,
      memo: memo || null,
      splits,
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

        <label htmlFor="rec-account">{t("Račun")}</label>
        <select id="rec-account" className="cell select" value={accountId} onChange={(e) => {
          setAccountId(e.target.value);
          if (pick?.kind === "xfer" && pick.accountId === e.target.value) { setPick(null); setCatText(""); }
        }}>
          {open.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>

        <label>{t("Primatelj")}</label>
        <Combobox className="cell" text={payeeText} options={payeeOptions} placeholder={t("Primatelj")}
          onTextChange={(t) => { setPayeeText(t); setPayeeId(null); }}
          onPick={(o) => { setPayeeText(o.label); setPayeeId(o.id); }} />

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
            placeholder={t("Kategorija ili [račun] za prijenos")}
            invalid={!!catText.trim() && !pick && !splits.length}
            onTextChange={(t) => { setCatText(t); setPick(null); }}
            onPick={(o) => {
              setCatText(o.label);
              setPick(o.id.startsWith("x:") ? { kind: "xfer", accountId: o.id.slice(2) } : { kind: "cat", id: o.id.slice(2) });
            }}
          />
          <button className="mini" title={t("Split na više kategorija")} onClick={() => setSplitOpen(true)}
            disabled={pick?.kind === "xfer"}>{t("Split")}</button>
        </div>

        <label>{t("Iznos")}</label>
        <div className="form-inline">
          <div className="seg">
            <button className={deposit ? "" : "on"} onClick={() => setDeposit(false)}>{t("Isplata")}</button>
            <button className={deposit ? "on" : ""} onClick={() => setDeposit(true)}>{t("Uplata")}</button>
          </div>
          <div className="form-amount">
            <AmountInput value={amountText} ariaLabel={t("Iznos")} placeholder="0,00"
              onChange={setAmountText} />
          </div>
        </div>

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
          initialCategoryId={pick?.kind === "cat" ? pick.id : null}
          onClose={() => setSplitOpen(false)}
          onSave={(lines, total) => {
            setSplits(lines);
            setDeposit(total > 0);
            setAmountText(total ? formatMoney(Math.abs(total)) : "");
            if (lines.length) { setPick(null); setCatText(""); }
            setSplitOpen(false);
            setError(null);
          }}
        />
      )}
    </Modal>
  );
}
