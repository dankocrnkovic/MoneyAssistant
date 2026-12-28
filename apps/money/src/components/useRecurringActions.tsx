import { useState, type ReactNode } from "react";
import { todayIso, type Cents, type IsoDate } from "@money/core";
import {
  clearInstanceOverride,
  deleteRecurring,
  getRecurring,
  getReadyBill,
  getRecurringDraft,
  listPayees,
  skipRecurring,
  type AccountSummary,
  type Db,
  type InboxBill,
  type RecurringDraft,
  type RecurringInput,
  saveInstanceOverride,
} from "@money/db";
import { Amount, formatDate } from "../format.tsx";
import { useCategoryOptions } from "../categoryList.ts";
import { useAsync } from "../useAsync.ts";
import { ConfirmDialog, Modal, rich } from "./Modal.tsx";
import { t, tError } from "../i18n/index.ts";
import { TransactionEditor } from "./TransactionEditor.tsx";
import { RecurringDialog } from "./RecurringDialog.tsx";
import { EnterBillDialog } from "./BillDialogs.tsx";

export interface SkipTarget {
  id: string;
  instance: number;
  label: string;
  dueDate: IsoDate;
  amount: Cents;
}

/**
 * Enter / skip / edit / create / delete for recurring items, shared by the Upcoming and
 * Cash flow screens. Render `dialogs` once in the view.
 */
export function useRecurringActions({ db, version, accounts, onChanged }: {
  db: Db; version: number; accounts: AccountSummary[]; onChanged: () => void;
}) {
  const { data: payees } = useAsync(() => listPayees(db), [db, version]);
  const categories = useCategoryOptions(db, version);
  const [entering, setEntering] = useState<RecurringDraft | null>(null);
  /** Entering an instance that has a bill from mail: the bill amount and its payment barcode. */
  const [paying, setPaying] = useState<InboxBill | null>(null);
  /** One instance being changed on its own (not the series). */
  const [changing, setChanging] = useState<RecurringDraft | null>(null);
  const [skipping, setSkipping] = useState<SkipTarget | null>(null);
  /** Edit dialog: null = closed, { initial: null } = new item. */
  const [editing, setEditing] = useState<{ initial: RecurringInput | null; label?: string } | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
      onChanged();
    } catch (e) {
      setError(tError(e));
    }
  };

  /** Enters the next instance; with the bill from mail when one is linked to it (unless `plain`). */
  const enter = async (id: string, plain = false) => {
    const bill = plain ? null : await getReadyBill(db, id);
    if (bill) return setPaying(bill);
    const draft = await getRecurringDraft(db, id);
    if (draft) setEntering(draft);
  };
  const editInstance = async (id: string, instance: number) => {
    const draft = await getRecurringDraft(db, id, instance);
    if (draft) setChanging(draft);
  };
  const edit = async (id: string, label: string) => {
    const initial = await getRecurring(db, id);
    if (initial) setEditing({ initial, label });
  };

  const dialogs: ReactNode = (
    <>
      {paying && (
        <EnterBillDialog db={db} bill={paying} accounts={accounts}
          onClose={() => setPaying(null)}
          onSaved={() => {
            setPaying(null);
            onChanged();
          }}
          onWithoutBill={() => {
            const id = paying.recurringId;
            setPaying(null);
            if (id) void enter(id, true);
          }}
        />
      )}
      {entering && payees && categories && (
        <Modal title={t("Unos ponavljajuće stavke")} onClose={() => setEntering(null)} width={620}>
          <div className={"enter-summary" + (entering.dueDate < todayIso() ? " overdue" : "")}>
            <div className="enter-who">
              <span className="enter-payee">{entering.input.payeeName ?? t("ponavljajuća stavka")}</span>
              <span className="muted">
                {t("Rok {date}", { date: formatDate(entering.dueDate) })}
                {entering.dueDate < todayIso() && <span className="badge warn-badge">{t("zakašnjelo")}</span>}
                {entering.overridden && <span className="badge changed-badge">{t("izmijenjeno")}</span>}
                {" · "}{accounts.find((a) => a.id === entering.input.accountId)?.name}
              </span>
            </div>
            <span className="enter-amount"><Amount cents={entering.input.amount} currency="EUR" /></span>
          </div>
          <p className="muted modal-hint">{t("Prije unosa možeš promijeniti datum, iznos ili kategoriju. Promjena vrijedi samo za ovu pojavu.")}</p>
          <TransactionEditor
            db={db}
            layout="form"
            submitLabel={t("Unesi transakciju")}
            accountId={entering.input.accountId}
            accounts={accounts}
            payees={payees}
            categories={categories}
            initial={entering.input}
            defaultDate={entering.dueDate}
            autoFocus
            onSaved={() => {
              setEntering(null);
              onChanged();
            }}
            onCancel={() => setEntering(null)}
          />
        </Modal>
      )}

      {changing && payees && categories && (
        <Modal title={t("Izmjena pojave")} onClose={() => setChanging(null)} width={620}>
          <div className="enter-summary">
            <div className="enter-who">
              <span className="enter-payee">{changing.input.payeeName ?? t("ponavljajuća stavka")}</span>
              <span className="muted">
                {t("Prema rasporedu: {date}", { date: formatDate(changing.scheduledDate) })}
                {changing.overridden && <span className="badge changed-badge">{t("izmijenjeno")}</span>}
                {" · "}{accounts.find((a) => a.id === changing.input.accountId)?.name}
              </span>
            </div>
            <span className="enter-amount"><Amount cents={changing.input.amount} currency="EUR" /></span>
          </div>
          <p className="muted modal-hint">{t("Izmjena vrijedi samo za ovu pojavu. Serija i ostale pojave ostaju iste.")}</p>
          <TransactionEditor
            db={db}
            layout="form"
            submitLabel={t("Spremi za ovu pojavu")}
            accountId={changing.input.accountId}
            accounts={accounts}
            payees={payees}
            categories={categories}
            initial={{ ...changing.input, recurring: undefined }}
            defaultDate={changing.dueDate}
            autoFocus
            onSubmit={(input) => saveInstanceOverride(db, changing.recurringId, changing.instance, input)}
            secondaryAction={changing.overridden ? {
              label: t("Vrati na predložak"),
              onClick: () => {
                const c = changing;
                setChanging(null);
                void run(() => clearInstanceOverride(db, c.recurringId, c.instance));
              },
            } : undefined}
            onSaved={() => {
              setChanging(null);
              onChanged();
            }}
            onCancel={() => setChanging(null)}
          />
        </Modal>
      )}

      {editing && payees && categories && (
        <RecurringDialog
          db={db}
          accounts={accounts}
          payees={payees}
          categories={categories}
          initial={editing.initial}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChanged();
          }}
          onDelete={editing.initial?.id ? () => setDeleting({ id: editing.initial!.id!, label: editing.label ?? t("stavka") }) : undefined}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title={t("Brisanje ponavljajuće stavke")}
          message={rich(t("Obrisati ponavljajuću stavku {name}? Već unesene transakcije ostaju u registru."), {
            name: <b>{deleting.label}</b>,
          })}
          confirmLabel={t("Obriši")}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const d = deleting;
            setDeleting(null);
            setEditing(null);
            void run(() => deleteRecurring(db, d.id));
          }}
        />
      )}

      {skipping && (
        <ConfirmDialog
          title={t("Preskakanje pojave")}
          message={
            rich(t("Preskočiti {name} s rokom {date} ({amount})? Transakcija se neće unijeti, a sljedeći rok pomiče se na iduću pojavu."), {
              name: <b>{skipping.label}</b>,
              date: formatDate(skipping.dueDate),
              amount: <Amount cents={skipping.amount} />,
            })
          }
          confirmLabel={t("Preskoči")}
          onCancel={() => setSkipping(null)}
          onConfirm={() => {
            const s = skipping;
            setSkipping(null);
            void run(() => skipRecurring(db, s.id, s.instance));
          }}
        />
      )}
    </>
  );

  return {
    enter: (id: string) => void enter(id),
    skip: setSkipping,
    edit: (id: string, label: string) => void edit(id, label),
    editInstance: (id: string, instance: number) => void editInstance(id, instance),
    create: () => setEditing({ initial: null }),
    run,
    error,
    dialogs,
  };
}
