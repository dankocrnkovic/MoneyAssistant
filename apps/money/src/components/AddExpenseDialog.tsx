import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { formatDate, formatMoney, readReceipt, todayIso, type ReceiptFields } from "@money/core";
import {
  listCategoryOptions, listPayees, rememberReceiptPayee, suggestReceiptExpense, type AccountSummary, type Db, type ReceiptSuggestion,
  type TransactionInput,
} from "@money/db";
import type { ReceiptPhoto } from "../bills/receipt.ts";
import { useAsync } from "../useAsync.ts";
import { t, tError } from "../i18n/index.ts";
import { Modal } from "./Modal.tsx";
import { TransactionEditor } from "./TransactionEditor.tsx";
import { Icon } from "./Icon.tsx";
import { useNarrow } from "../narrow.ts";
import "./AddExpenseDialog.css";

/** A phone or tablet: a photo is taken with the camera or picked from the gallery. */
const hasCamera = /Android|iPhone|iPad/i.test(navigator.userAgent);

/** Account types an everyday expense is paid from (as in @money/db receipts.ts). */
const SPENDING_TYPES = ["bank", "cash", "credit", "other"];

interface Note {
  text: string;
  /** Needs the user's attention (a value may be wrong), not just information. */
  warn: boolean;
}

/** What the user should know about a read receipt: what was not read, what differs, what is new. */
function notesFor(photo: ReceiptPhoto, fields: ReceiptFields, s: ReceiptSuggestion): Note[] {
  const notes: Note[] = [];
  const info = (text: string) => notes.push({ text, warn: false });
  const warn = (text: string) => notes.push({ text, warn: true });
  if (!photo.qr && !photo.text.trim()) {
    warn(t("Na fotografiji nije pronađen ni QR kod ni tekst. Upiši trošak ručno."));
    return notes;
  }
  if (!photo.ocr) info(t("Tekst računa nije pročitan jer ovdje nema OCR-a; podaci su samo s QR koda."));
  if (photo.ocrFailed) warn(t("Čitanje teksta računa nije uspjelo; podaci su samo s QR koda."));
  if (fields.total === null) warn(t("Iznos nije prepoznat."));
  if (fields.date === null) warn(t("Datum nije prepoznat; upisan je današnji."));
  if (fields.conflicts.includes("total")) warn(t("Iznos na QR kodu i u tekstu se razlikuju; upisan je iznos s QR koda."));
  if (fields.conflicts.includes("date")) warn(t("Datum na QR kodu i u tekstu se razlikuju; upisan je datum s QR koda."));
  if (s.payee.kind === "new") info(t("Novi primatelj „{name}” bit će dodan pri spremanju.", { name: s.payee.name ?? "" }));
  if (s.payee.kind === "existing" && s.payee.via === "kind") {
    info(t("Primatelj „{name}” odabran je prema vrsti trgovine.", { name: s.payee.name ?? "" }));
  }
  if (s.payee.kind === "none") warn(t("Primatelj nije prepoznat."));
  if (s.categoryFrom === "shop") info(t("Kategorija je pretpostavljena prema vrsti trgovine."));
  if (s.payee.kind !== "none" && !s.categoryFrom) warn(t("Kategorija nije poznata; odaberi je."));
  if (s.duplicate) {
    warn(t("Možda je već uneseno: {date}, {amount}, {payee} na računu {account}.", {
      date: formatDate(s.duplicate.date), amount: formatMoney(s.duplicate.amount),
      payee: s.duplicate.payee ?? t("bez primatelja"), account: s.duplicate.account,
    }));
  }
  return notes;
}

/**
 * A new expense, typed in or read from a photo of a receipt (docs/06-ai-racuni.md, phase A): the
 * QR code and the text fill the transaction editor, the user corrects them and saves.
 */
export function AddExpenseDialog({ db, accounts, defaultAccountId, onClose, onSaved }: {
  db: Db;
  accounts: AccountSummary[];
  /** Account chosen at first (the register's own), when it is one expenses are paid from. */
  defaultAccountId?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const spending = accounts.filter((a) => !a.closed && SPENDING_TYPES.includes(a.type));
  const [accountId, setAccountId] = useState(() =>
    (spending.find((a) => a.id === defaultAccountId) ?? spending.find((a) => a.favorite) ?? spending[0])?.id ?? "");
  const { data: payees } = useAsync(() => listPayees(db), [db]);
  const { data: categories } = useAsync(() => listCategoryOptions(db), [db]);
  const [draft, setDraft] = useState<TransactionInput | null>(null);
  // The receipt the draft came from: its seller is remembered with the payee chosen on save.
  const [receipt, setReceipt] = useState<ReceiptFields | null>(null);
  // A new draft remounts the editor, which reads its initial values once.
  const [nonce, setNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<Note[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  // On a phone a focused field brings up the keyboard over half the form: no focus at first.
  const narrow = useNarrow();

  useEffect(() => () => {
    if (photoUrl) URL.revokeObjectURL(photoUrl);
  }, [photoUrl]);

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setError(null);
    setNotes([]);
    setPhotoUrl(URL.createObjectURL(file));
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      // zxing loads only when there is a photo to read.
      const { readReceiptPhoto } = await import("../bills/receipt.ts");
      const photo = await readReceiptPhoto(bytes);
      const fields = readReceipt(photo.text, photo.qr);
      const s = await suggestReceiptExpense(db, fields, { accountId, today: todayIso() });
      setDraft(s.input);
      setReceipt(fields);
      setAccountId(s.input.accountId);
      setNonce((n) => n + 1);
      setNotes(notesFor(photo, fields, s));
    } catch (err) {
      setError(tError(err));
    } finally {
      setBusy(false);
    }
  };

  const changeAccount = (id: string) => {
    setAccountId(id);
    if (draft) setDraft({ ...draft, accountId: id });
    setNonce((n) => n + 1);
  };

  return (
    <Modal title={t("Novi trošak")} onClose={onClose} width={photoUrl ? 980 : 640}>
      <div className={photoUrl ? "expense-photo-layout" : undefined}>
        <div>
          <div className="expense-source">
            {hasCamera && (
              <button className="btn" onClick={() => cameraRef.current?.click()} disabled={busy}>
                <Icon name="camera" size={16} /> {t("Slikaj račun")}
              </button>
            )}
            <button className="btn" onClick={() => fileRef.current?.click()} disabled={busy}>
              <Icon name="image" size={16} /> {hasCamera ? t("Odaberi sliku") : t("Otvori sliku računa")}
            </button>
            <span className="muted">{busy ? t("Čitam račun…") : t("Fotografija fiskalnog računa popunit će obrazac.")}</span>
            {/* `capture` opens the camera at once; without it Android offers the gallery and files. */}
            <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => void onFile(e)} />
            <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => void onFile(e)} />
          </div>
          {error && <div className="form-error">{error}</div>}
          {notes.length > 0 && (
            <ul className="expense-notes">
              {notes.map((n) => <li key={n.text} className={n.warn ? "warn" : undefined}>{n.text}</li>)}
            </ul>
          )}
          <div className="form-grid expense-account">
            <label htmlFor="expense-account">{t("Račun")}</label>
            <select id="expense-account" className="cell select" value={accountId} onChange={(e) => changeAccount(e.target.value)}>
              {spending.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </div>
          {accountId && payees && categories ? (
            <TransactionEditor
              key={`${accountId}:${nonce}`}
              db={db}
              layout="form"
              accountId={accountId}
              accounts={accounts}
              payees={payees}
              categories={categories}
              initial={draft ? { ...draft, accountId } : null}
              defaultDate={todayIso()}
              autoFocus={!busy && !narrow}
              onSaved={(id) => {
                if (receipt && id) void rememberReceiptPayee(db, receipt, id).catch(() => undefined).finally(onSaved);
                else onSaved();
              }}
              onCancel={onClose}
            />
          ) : !spending.length ? (
            <p className="muted">{t("Nema otvorenog računa za troškove.")}</p>
          ) : null}
        </div>
        {photoUrl && (
          <aside className="expense-photo">
            {/* A photo the web view cannot show (HEIC) may still be read: no broken image then. */}
            <img src={photoUrl} alt={t("Fotografija računa")} onError={() => setPhotoUrl(null)} />
          </aside>
        )}
      </div>
    </Modal>
  );
}
