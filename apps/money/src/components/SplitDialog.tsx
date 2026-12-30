import { useState } from "react";
import { formatMoney, type Cents } from "@money/core";
import type { CategoryOption, Db, SplitInput } from "@money/db";
import { CategoryField } from "./CategoryField.tsx";
import { Modal } from "./Modal.tsx";
import { categoryComboOptions } from "./categoryOptions.ts";
import { AmountInput, amountOf } from "./AmountInput.tsx";
import { Amount } from "../format.tsx";
import { t } from "../i18n/index.ts";

interface Line {
  categoryId: string | null;
  catText: string;
  memo: string;
  amountText: string;
  /** Kept as it is (see SplitInput). */
  payeeId?: string;
}

interface Props {
  db: Db;
  categories: CategoryOption[];
  splits: SplitInput[];
  /** Transaction total (signed) or null when not entered yet. */
  total: Cents | null;
  /** -1 for a payment, +1 for a deposit: line amounts are entered in that direction. */
  sign: 1 | -1;
  /** Category of a not-yet-split transaction: becomes the first line with the full amount. */
  initialCategoryId?: string | null;
  onSave: (splits: SplitInput[], total: Cents) => void;
  onClose: () => void;
}

const emptyLine = (): Line => ({ categoryId: null, catText: "", memo: "", amountText: "" });

export function SplitDialog({ db, categories, splits, total, sign, initialCategoryId, onSave, onClose }: Props) {
  const catPath = new Map(categories.map((c) => [c.id, c.path]));
  const [lines, setLines] = useState<Line[]>(() => [
    ...(splits.length === 0 && initialCategoryId && total !== null
      ? [{ categoryId: initialCategoryId, catText: catPath.get(initialCategoryId) ?? "", memo: "", amountText: formatMoney(total * sign) }]
      : []),
    ...splits.map((s) => ({
      categoryId: s.categoryId,
      catText: s.categoryId ? catPath.get(s.categoryId) ?? "" : "",
      memo: s.memo ?? "",
      amountText: formatMoney(s.amount * sign),
      payeeId: s.payeeId,
    })),
    emptyLine(),
  ]);
  const options = categoryComboOptions(categories);

  const update = (i: number, patch: Partial<Line>) =>
    setLines((ls) => {
      const next = ls.map((l, j) => (j === i ? { ...l, ...patch } : l));
      // Always keep one empty line at the end for the next entry.
      const last = next[next.length - 1];
      if (last.catText || last.amountText || last.memo) next.push(emptyLine());
      return next;
    });

  const filled = lines.filter((l) => l.catText || l.amountText || l.memo);
  const parsed = filled.map((l) => ({ ...l, amount: amountOf(l.amountText) }));
  const sum = parsed.reduce((s, l) => s + (l.amount ?? 0) * sign, 0);
  const target = total ?? sum;
  const remaining = target - sum;
  const errors: string[] = [];
  if (parsed.some((l) => l.amount === null)) errors.push(t("Svaka stavka treba iznos."));
  if (parsed.some((l) => !l.categoryId)) errors.push(t("Svaka stavka treba kategoriju s popisa."));
  if (filled.length < 2) errors.push(t("Split treba barem dvije stavke."));
  if (remaining !== 0) errors.push(t("Ostatak za raspodjelu mora biti 0."));

  /** All lines cleared: saving makes a split transaction an ordinary one again. */
  const unsplit = filled.length === 0 && splits.length > 0;

  const save = () => {
    if (unsplit) return onSave([], target);
    if (errors.length) return;
    onSave(parsed.map((l) => ({ categoryId: l.categoryId, amount: l.amount! * sign, memo: l.memo || null, payeeId: l.payeeId })), target);
  };

  const fillRemaining = (i: number) => {
    if (!lines[i].amountText && remaining !== 0) update(i, { amountText: formatMoney(remaining * sign) });
  };

  return (
    <Modal title={t("Split transakcije")} onClose={onClose} width={720}>
      <div className="split-grid split-head">
        <span>{t("Kategorija")}</span>
        <span>{t("Bilješka")}</span>
        <span className="num">{sign < 0 ? t("Isplata") : t("Uplata")}</span>
      </div>
      <div className="split-lines">
        {lines.map((l, i) => (
          <div key={i} className="split-grid">
            <CategoryField
              db={db}
              kind={sign > 0 ? "income" : "expense"}
              className="cell"
              text={l.catText}
              options={options}
              placeholder={t("Kategorija")}
              invalid={!!l.catText && !l.categoryId}
              onTextChange={(t) => update(i, { catText: t, categoryId: null })}
              onPick={(o) => update(i, { catText: o.label, categoryId: o.id.slice(2) })}
            />
            <input className="cell" value={l.memo} placeholder={t("Bilješka")} onChange={(e) => update(i, { memo: e.target.value })} />
            <AmountInput
              value={l.amountText}
              placeholder="0,00"
              onFocus={() => fillRemaining(i)}
              onChange={(t) => update(i, { amountText: t })}
              onKeyDown={(e) => e.key === "Enter" && save()}
            />
          </div>
        ))}
      </div>
      <div className="split-summary">
        <span>{t("Ukupno transakcije:")} <Amount cents={target * sign} signed={false} /></span>
        <span>{t("Raspodijeljeno:")} <Amount cents={sum * sign} signed={false} /></span>
        <span className={remaining ? "warn" : ""}>{t("Ostatak:")} <Amount cents={remaining * sign} signed={false} /></span>
      </div>
      {filled.length > 0 && errors.length > 0 && <div className="form-error">{errors[0]}</div>}
      {unsplit && <div className="sub">{t("Bez stavki: kad spremiš, transakcija više neće biti podijeljena.")}</div>}
      <div className="modal-actions">
        <button className="btn" onClick={() => setLines([emptyLine()])}>{t("Isprazni sve")}</button>
        <span className="spacer" />
        <button className="btn" onClick={onClose}>{t("Odustani")}</button>
        <button className="btn primary" disabled={errors.length > 0 && !unsplit} onClick={save}>{t("Spremi split")}</button>
      </div>
    </Modal>
  );
}
