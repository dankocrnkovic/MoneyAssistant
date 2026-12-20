import { useState } from "react";
import { accountDeletionInfo, deleteAccount, type AccountSummary, type Db } from "@money/db";
import { ConfirmDialog, rich } from "./Modal.tsx";
import { useAsync } from "../useAsync.ts";
import { t, tError, tn } from "../i18n/index.ts";

/** Confirms and deletes a closed account with its transactions and recurring items. */
export function DeleteAccountDialog({ db, account, onDeleted, onClose }: {
  db: Db; account: AccountSummary; onDeleted: () => void; onClose: () => void;
}) {
  const { data: info } = useAsync(() => accountDeletionInfo(db, account.id), [db, account.id]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const confirm = async () => {
    if (busy || !info) return;
    setBusy(true);
    try {
      await deleteAccount(db, account.id);
      onDeleted();
    } catch (e) {
      setError(tError(e));
      setBusy(false);
    }
  };

  return (
    <ConfirmDialog
      title={t("Brisanje računa")}
      confirmLabel={t("Obriši račun")}
      onCancel={onClose}
      onConfirm={() => void confirm()}
      message={
        <>
          <p>{rich(t("Obrisati zatvoreni račun {name}?"), { name: <b>{account.name}</b> })}</p>
          {info && (
            <ul className="delete-facts">
              <li>{info.transactions
                ? tn(info.transactions, "Obrisat će se {n} transakcija računa.", "Obrisat će se {n} transakcije računa.", "Obrisat će se {n} transakcija računa.")
                : t("Račun nema transakcija.")}</li>
              {info.recurring > 0 && (
                <li>{tn(info.recurring, "Obrisat će se {n} ponavljajuća stavka.", "Obrisat će se {n} ponavljajuće stavke.", "Obrisat će se {n} ponavljajućih stavki.")}</li>
              )}
              {info.transfers > 0 && (
                <li>{tn(info.transfers,
                  "{n} prijenos s drugim računima ostaje u tim računima kao obična transakcija, pa se njihova stanja ne mijenjaju.",
                  "{n} prijenosa s drugim računima ostaju u tim računima kao obične transakcije, pa se njihova stanja ne mijenjaju.",
                  "{n} prijenosa s drugim računima ostaje u tim računima kao obične transakcije, pa se njihova stanja ne mijenjaju.")}</li>
              )}
            </ul>
          )}
          <p><b>{t("Brisanje se ne može poništiti.")}</b> {t("Ako želiš, prije toga napravi sigurnosnu kopiju u Postavkama.")}</p>
          {error && <div className="form-error">{error}</div>}
        </>
      }
    />
  );
}
