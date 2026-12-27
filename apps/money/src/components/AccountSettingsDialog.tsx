import { useState } from "react";
import { activeRecurringCount, setAccountClosed, setDefaultAccount, updateAccount, type AccountSummary, type Db } from "@money/db";
import { Amount } from "../format.tsx";
import { t, tError, tn } from "../i18n/index.ts";
import { useAsync } from "../useAsync.ts";
import { accountTypeLabel, accountTypes } from "./AccountDialog.tsx";
import { ConfirmDialog, Modal, rich } from "./Modal.tsx";

/**
 * Settings of an account, from the gear next to it: name, type, whether it is the default one, and
 * closing it (or opening a closed one again). Deleting is not here: only a closed account can be
 * deleted, from the list of closed accounts.
 */
export function AccountSettingsDialog({ db, account, accounts, onClose, onSaved }: {
  db: Db; account: AccountSummary; accounts: AccountSummary[]; onClose: () => void; onSaved: () => void;
}) {
  const [name, setName] = useState(account.name);
  const [type, setType] = useState(account.type);
  const [isDefault, setIsDefault] = useState(account.isDefault);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { data: recurring } = useAsync(() => activeRecurringCount(db, account.id), [db, account.id]);
  const types = accountTypes();
  const only = accounts.filter((a) => !a.closed).length === 1;

  /** Saves the fields and then does `more` (closing, opening again). */
  const save = async (more?: () => Promise<void>) => {
    try {
      if (name.trim() !== account.name || type !== account.type) await updateAccount(db, account.id, { name, type });
      if (isDefault && !account.isDefault) await setDefaultAccount(db, account.id);
      await more?.();
      onSaved();
    } catch (e) {
      setConfirming(false);
      setError(tError(e));
    }
  };

  return (
    <Modal title={t("Postavke računa")} onClose={onClose} width={440} fullScreen={false}>
      <div className="form-grid account-settings" onKeyDown={(e) => {
        if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) {
          e.preventDefault();
          void save();
        }
      }}>
        <label htmlFor="acc-set-name">{t("Naziv")}</label>
        <input id="acc-set-name" className="cell" value={name} onChange={(e) => setName(e.target.value)} />
        <label htmlFor="acc-set-type">{t("Vrsta")}</label>
        <select id="acc-set-type" className="cell select" value={type} onChange={(e) => setType(e.target.value)}>
          {!types.some((x) => x.id === account.type) && <option value={account.type}>{accountTypeLabel(account.type)}</option>}
          {types.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
        </select>
        {!account.closed && (
          <div className="account-default">
            <label className="check">
              <input type="checkbox" checked={isDefault} disabled={account.isDefault} onChange={(e) => setIsDefault(e.target.checked)} />
              {t("Zadani račun")}
            </label>
            <span className="muted small-note">
              {only ? t("Jedini otvoreni račun uvijek je zadani.")
                : account.isDefault ? t("Za promjenu označi drugi račun kao zadani.")
                  : t("Nudi se prvi za novu transakciju i otvara se u Transakcijama na mobitelu. Vrijedi na svim tvojim uređajima.")}
            </span>
          </div>
        )}
      </div>
      {error && <div className="form-error">{error}</div>}
      <div className="modal-actions">
        {account.closed
          ? <button className="btn" onClick={() => void save(() => setAccountClosed(db, account.id, false))}>{t("Ponovno otvori")}</button>
          : <button className="btn" onClick={() => setConfirming(true)}>{t("Zatvori račun")}</button>}
        <span className="spacer" />
        <button className="btn" onClick={onClose}>{t("Odustani")}</button>
        <button className="btn primary" onClick={() => void save()}>{t("Spremi")}</button>
      </div>
      {confirming && (
        <ConfirmDialog
          title={t("Zatvaranje računa")}
          confirmLabel={t("Zatvori račun")}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void save(() => setAccountClosed(db, account.id, true))}
          message={
            <>
              <p>{rich(t("Zatvoriti račun {name}? Prelazi među zatvorene račune, a transakcije ostaju. Možeš ga ponovno otvoriti u njegovim postavkama."),
                { name: <b>{account.name}</b> })}</p>
              {(account.balance !== 0 || !!recurring) && (
                <ul className="delete-facts">
                  {account.balance !== 0 && (
                    <li>{rich(t("Saldo {amount} više se ne broji u ukupno stanje."), {
                      amount: <Amount cents={account.balance} currency={account.currency} sensitive /> })}</li>
                  )}
                  {!!recurring && (
                    <li>{tn(recurring, "{n} ponavljajuća stavka ovog računa ostaje aktivna.", "{n} ponavljajuće stavke ovog računa ostaju aktivne.",
                      "{n} ponavljajućih stavki ovog računa ostaje aktivno.")}</li>
                  )}
                </ul>
              )}
            </>
          }
        />
      )}
    </Modal>
  );
}
