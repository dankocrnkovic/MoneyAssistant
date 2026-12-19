import { useState } from "react";
import { createAccount, type AccountType, type Db } from "@money/db";
import { t, tError } from "../i18n/index.ts";
import { Modal } from "./Modal.tsx";
import { AmountInput, amountOf } from "./AmountInput.tsx";

/** New account: name, type, currency and opening balance. */
export function AccountDialog({ db, onClose, onSaved }: { db: Db; onClose: () => void; onSaved: (id: string) => void }) {
  const [name, setName] = useState("");
  const [type, setType] = useState<AccountType>("bank");
  const [currency, setCurrency] = useState("EUR");
  const [opening, setOpening] = useState("");
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const amount = opening.trim() ? amountOf(opening) : 0;
    if (amount === null) return setError(t("Neispravan početni saldo."));
    try {
      onSaved(await createAccount(db, { name, type, currency, openingBalance: amount }));
    } catch (e) {
      setError(tError(e));
    }
  };
  return (
    <Modal title={t("Novi račun")} onClose={onClose} width={480}>
      <div className="form-grid" onKeyDown={(e) => {
        if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement) && !e.defaultPrevented) {
          e.preventDefault();
          void save();
        }
      }}>
        <label htmlFor="acc-name">{t("Naziv")}</label>
        <input id="acc-name" className="cell" value={name} autoFocus onChange={(e) => setName(e.target.value)} />
        <label htmlFor="acc-type">{t("Vrsta")}</label>
        <select id="acc-type" className="cell select" value={type} onChange={(e) => setType(e.target.value as AccountType)}>
          <option value="bank">{t("Tekući račun")}</option>
          <option value="savings">{t("Štedni račun")}</option>
          <option value="credit">{t("Kreditna kartica")}</option>
          <option value="cash">{t("Gotovina")}</option>
        </select>
        <label htmlFor="acc-cur">{t("Valuta")}</label>
        <input id="acc-cur" className="cell narrow" value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
        <label>{t("Početni saldo")}</label>
        <span className="form-amount"><AmountInput value={opening} onChange={setOpening} ariaLabel={t("Početni saldo")} placeholder="0,00" /></span>
      </div>
      {error && <div className="form-error">{error}</div>}
      <div className="modal-actions">
        <button className="btn" onClick={onClose}>{t("Odustani")}</button>
        <button className="btn primary" onClick={() => void save()}>{t("Spremi")}</button>
      </div>
    </Modal>
  );
}
