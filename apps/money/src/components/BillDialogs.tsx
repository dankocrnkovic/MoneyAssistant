import { useEffect, useMemo, useState } from "react";
import { formatHub3Reference, formatMoney, todayIso } from "@money/core";
import {
  draftRecurringForBill, getBillDraft, knownBillAccounts, linkBill, listPayees, suggestRecurringForBill,
  type AccountSummary, type BillDraft, type Db, type InboxBill, type RecurringInput, type UpcomingBill,
} from "@money/db";
import { t, tError } from "../i18n/index.ts";
import { Amount, formatDate } from "../format.tsx";
import { useCategoryOptions } from "../categoryList.ts";
import { useAsync } from "../useAsync.ts";
import { inTauri, storedDbPath } from "../db.ts";
import { spendingAccountId } from "../spendingAccount.ts";
import { Modal } from "./Modal.tsx";
import { RecurringDialog } from "./RecurringDialog.tsx";
import { TransactionEditor } from "./TransactionEditor.tsx";
import { viewFile } from "./FileViewer.tsx";
import { hub3BarcodeSvg } from "../bills/barcode.ts";
import "../views/Bills.css";

/** Who, how much and when, at the top of both dialogs. */
function BillHeader({ bill }: { bill: InboxBill }) {
  return (
    <div className="enter-summary">
      <div className="enter-who">
        <span className="enter-payee">{bill.payeeName ?? bill.sender ?? bill.subject}</span>
        <span className="muted">
          {bill.dueDate ? t("Rok {date}", { date: formatDate(bill.dueDate) }) : t("Primljeno {date}", { date: formatDate(bill.receivedAt.slice(0, 10)) })}
          {bill.iban && <> · {bill.iban}</>}
        </span>
      </div>
      {bill.amount !== null && <span className="enter-amount"><Amount cents={bill.amount} currency="EUR" signed={false} /></span>}
    </div>
  );
}

/**
 * Links a bill to a recurring item. Items whose rules partly match come first, then by payee name
 * and amount. The link teaches the item's rule, so later bills of the issuer link themselves.
 * An item that does not exist yet is made from here: its form filled in from the bill, linked on save.
 */
export function LinkBillDialog({ db, bill, accounts: allAccounts, onClose, onLinked }: {
  db: Db; bill: InboxBill; accounts: AccountSummary[]; onClose: () => void; onLinked: () => void;
}) {
  const [reload, setReload] = useState(0);
  const { data: items, error: loadError } = useAsync(() => suggestRecurringForBill(db, bill.id), [db, bill.id, reload]);
  const { data: payees } = useAsync(() => listPayees(db), [db]);
  const categories = useCategoryOptions(db);
  /** The new item as filled in from the bill, while its form is open. */
  const [creating, setCreating] = useState<RecurringInput | null>(null);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (items ?? []).filter((i) => !q || `${i.payee ?? ""} ${i.category ?? ""}`.toLowerCase().includes(q));
  }, [items, query]);
  useEffect(() => {
    if (items?.length && chosen === null) setChosen(items[0].id);
  }, [items, chosen]);
  // The accounts the chosen item's bills went to so far: a bill to another one gets a warning.
  const { data: known } = useAsync(async () => ({ item: chosen, accounts: chosen ? await knownBillAccounts(db, chosen) : [] }), [db, chosen]);
  // While another item's accounts are still being read, the last one's are not shown.
  const accounts = known?.item === chosen ? known.accounts : [];
  const otherAccount = !!bill.iban && accounts.length > 0 && !accounts.includes(bill.iban);

  const link = async () => {
    if (!chosen) return;
    try {
      await linkBill(db, bill.id, chosen);
      onLinked();
    } catch (e) {
      setError(tError(e));
    }
  };
  const create = async () => {
    setError(null);
    try {
      setCreating(await draftRecurringForBill(db, bill.id, { accountId: spendingAccountId(allAccounts), today: todayIso() }));
    } catch (e) {
      setError(tError(e));
    }
  };
  const created = async (id: string) => {
    try {
      await linkBill(db, bill.id, id);
      onLinked();
    } catch (e) {
      // The item is saved: back to the list with it chosen, so that it is not made twice.
      setCreating(null);
      setQuery("");
      setChosen(id);
      setReload((n) => n + 1);
      setError(tError(e));
    }
  };

  if (creating && payees && categories) {
    return (
      <RecurringDialog
        db={db}
        accounts={allAccounts}
        payees={payees}
        categories={categories}
        initial={creating}
        header={<>
          <BillHeader bill={bill} />
          <p className="muted modal-hint">{t("Podaci su s računa. Dopuni što treba; kad spremiš stavku, račun se odmah povezuje s njom.")}</p>
        </>}
        submitLabel={t("Spremi i poveži")}
        onClose={() => setCreating(null)}
        onSaved={created}
      />
    );
  }

  return (
    <Modal title={t("Poveži račun sa stavkom")} onClose={onClose} width={620}>
      <BillHeader bill={bill} />
      <p className="muted modal-hint">
        {t("Odaberi ponavljajuću stavku kojoj račun pripada. Sljedeći računi istog izdavatelja povezat će se sami.")}
      </p>
      {error && <div className="form-error">{error}</div>}
      {!error && loadError !== undefined && <div className="form-error">{tError(loadError)}</div>}
      <input className="cell bill-link-search" placeholder={t("Traži stavku…")} value={query} autoFocus
        onChange={(e) => setQuery(e.target.value)} />
      <div className="bill-link-list" role="listbox">
        {shown.map((i: UpcomingBill) => (
          <button key={i.id} role="option" aria-selected={chosen === i.id}
            className={"bill-link-item" + (chosen === i.id ? " on" : "")}
            onClick={() => setChosen(i.id)} onDoubleClick={() => { setChosen(i.id); void link(); }}>
            <span className="ellipsis">{i.payee ?? i.category}</span>
            <span className="ellipsis muted">{i.category}</span>
            <span className="muted">{t("Rok {date}", { date: formatDate(i.dueDate) })}</span>
            <span className="num"><Amount cents={i.amount} /></span>
          </button>
        ))}
        {items && shown.length === 0 && <div className="muted">{t("Nema takve stavke.")}</div>}
      </div>
      {otherAccount && (
        <p className="form-error" role="alert">
          {t("Ovaj račun traži uplatu na {iban}, a dosadašnji računi ove stavke išli su na {known}. Prije plaćanja provjeri račun kod izdavatelja: adresu pošiljatelja i poziv na broj može prepisati bilo tko.",
            { iban: bill.iban!, known: accounts.join(", ") })}
        </p>
      )}
      <div className="modal-actions">
        <button className="btn" disabled={!payees || !categories} title={t("Stavka još ne postoji: napravi je iz podataka s računa")}
          onClick={() => void create()}>{t("+ Nova stavka…")}</button>
        <span className="spacer" />
        <button className="btn" onClick={onClose}>{t("Odustani")}</button>
        <button className="btn primary" disabled={!chosen} onClick={() => void link()}>{t("Poveži")}</button>
      </div>
    </Modal>
  );
}

/**
 * Enters the recurring instance a bill is linked to: the transaction editor prefilled with the
 * bill amount (split adjusted, reference in the memo) and, beside it, the payment barcode to scan
 * in a banking app with the slip details to copy.
 */
export function EnterBillDialog({ db, dbPath = storedDbPath(), bill, accounts, onClose, onSaved, onWithoutBill }: {
  db: Db;
  /** Folder of the bill PDFs; the open database by default. */
  dbPath?: string | null;
  bill: InboxBill;
  accounts: AccountSummary[];
  onClose: () => void;
  onSaved: () => void;
  /** Enter the instance from its template instead (shown as "Bez računa…"). */
  onWithoutBill?: () => void;
}) {
  const { data: payees } = useAsync(() => listPayees(db), [db]);
  const categories = useCategoryOptions(db);
  const [draft, setDraft] = useState<BillDraft | null>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [big, setBig] = useState(false);
  const [error, setError] = useState<string | null>(null);


  useEffect(() => {
    getBillDraft(db, bill.id).then(setDraft, (e) => setError(tError(e)));
    if (bill.hub3Raw) hub3BarcodeSvg(bill.hub3Raw).then(setSvg, (e) => setError(tError(e)));
  }, [db, bill.id, bill.hub3Raw]);

  const reference = formatHub3Reference({ model: bill.model ?? "", reference: bill.reference ?? "" });
  const rows: [string, string | null][] = [
    [t("Primatelj"), bill.payeeName],
    [t("IBAN"), bill.iban],
    [t("Model i poziv na broj"), reference || null],
    [t("Iznos"), bill.amount !== null ? formatMoney(bill.amount) : null],
    [t("Opis plaćanja"), bill.description],
  ];

  return (
    <Modal title={t("Plaćanje računa")} onClose={onClose} width={1000}>
      <BillHeader bill={bill} />
      {error && <div className="form-error">{error}</div>}
      <div className="bill-pay">
        <div className="bill-pay-entry">
          <p className="muted modal-hint">
            {t("Plati skeniranjem barkoda u m-bankingu, a zatim unesi transakciju. Iznos je s računa; datum i kategoriju možeš promijeniti.")}
          </p>
          {draft?.notes.map((n) => <div key={n} className="form-error">{tError(n)}</div>)}
          {draft && payees && categories && (
            <TransactionEditor
              db={db}
              layout="form"
              submitLabel={t("Unesi transakciju")}
              accountId={draft.draft.input.accountId}
              accounts={accounts}
              payees={payees}
              categories={categories}
              initial={draft.draft.input}
              defaultDate={draft.draft.dueDate}
              autoFocus
              onSaved={onSaved}
              onCancel={onClose}
              secondaryAction={onWithoutBill ? { label: t("Bez računa…"), onClick: onWithoutBill } : undefined}
            />
          )}
        </div>
        <aside className="bill-pay-slip">
          {bill.hub3Raw ? (
            <button className="bill-barcode" aria-label={t("Barkod za plaćanje")} title={t("Klikni za veći barkod")}
              disabled={!svg} onClick={() => setBig(true)}>
              {svg ? <div dangerouslySetInnerHTML={{ __html: svg }} /> : <span className="muted">{t("Crtam barkod…")}</span>}
            </button>
          ) : (
            <p className="muted">{t("Račun nema barkod; podatke za plaćanje prepiši ručno.")}</p>
          )}
          <dl className="bill-slip-fields">
            {rows.filter(([, v]) => v).map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  <span>{value}</span>
                  <button className="mini" title={t("Kopiraj")} onClick={() => void navigator.clipboard.writeText(value!)}>
                    {t("Kopiraj")}
                  </button>
                </dd>
              </div>
            ))}
          </dl>
          {inTauri && dbPath && bill.filePath && (
            <button className="link" onClick={() => viewFile(bill.filePath!)}>
              {t("Otvori PDF računa")}
            </button>
          )}
        </aside>
      </div>
      {big && svg && (
        // A modal of its own, so Esc closes only the enlarged barcode.
        <Modal title={t("Barkod za plaćanje")} onClose={() => setBig(false)} width={1100}>
          <button className="bill-barcode-big" onClick={() => setBig(false)}>
            <div dangerouslySetInnerHTML={{ __html: svg }} />
          </button>
          <p className="muted modal-hint">{t("Skeniraj u m-bankingu · klik ili Esc za povratak")}</p>
        </Modal>
      )}
    </Modal>
  );
}
