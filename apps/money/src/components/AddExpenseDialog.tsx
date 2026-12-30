import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { formatDate, formatMoney, todayIso, type ReceiptFields } from "@money/core";
import {
  addAttachment, listCategoryOptions, listPayees, listReceiptPayees, rememberReceiptPayee, suggestReceiptExpense, type AccountSummary, type Db, type ReceiptSuggestion,
  type TransactionInput,
} from "@money/db";
import type { ReceiptPhoto } from "../bills/receipt.ts";
import type { ReceiptReading } from "../bills/aiReceipt.ts";
import { aiAvailable, aiErrorText, aiProviders, type AiProvider } from "../ai.ts";
import { currentUse, knownModels, modelName } from "../aiModels.ts";
import { inTauri, storedDbPath } from "../db.ts";
import { saveReceiptPhoto } from "../bills/files.ts";
import { loadSettings } from "../settings.ts";
import { useCategoryOptions } from "../categoryList.ts";
import { spendingAccountId } from "../spendingAccount.ts";
import { useAsync } from "../useAsync.ts";
import { t, tError } from "../i18n/index.ts";
import { Modal } from "./Modal.tsx";
import { TransactionEditor } from "./TransactionEditor.tsx";
import { Icon } from "./Icon.tsx";
import { useNarrow } from "../narrow.ts";
import "./AddExpenseDialog.css";

/** A phone or tablet: a photo is taken with the camera or picked from the gallery. */
const hasCamera = /Android|iPhone|iPad/i.test(navigator.userAgent);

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
  if (photo.slip) return [...slipNotes(fields), ...suggestionNotes(s)];
  if (!photo.qr && !photo.text.trim()) {
    warn(t("Na fotografiji nije pronađen ni QR kod ni tekst. Upiši podatke ručno."));
    return notes;
  }
  if (!photo.ocr) info(t("Tekst računa nije pročitan jer ovdje nema OCR-a; podaci su samo s QR koda."));
  if (photo.ocrFailed) warn(t("Čitanje teksta računa nije uspjelo; podaci su samo s QR koda."));
  if (fields.total === null) warn(t("Iznos nije prepoznat."));
  if (fields.date === null) warn(t("Datum nije prepoznat; upisan je današnji."));
  if (fields.conflicts.includes("total")) warn(t("Iznos na QR kodu i u tekstu se razlikuju; upisan je iznos s QR koda."));
  if (fields.conflicts.includes("date")) warn(t("Datum na QR kodu i u tekstu se razlikuju; upisan je datum s QR koda."));
  return [...notes, ...suggestionNotes(s)];
}

/** For a payment slip: the barcode has everything but the date. */
function slipNotes(fields: ReceiptFields): Note[] {
  const notes: Note[] = [{ text: t("Podaci su s barkoda uplatnice, a datum je današnji."), warn: false }];
  if (fields.total === null) notes.push({ text: t("Iznos nije prepoznat."), warn: true });
  return notes;
}

/** The same for a receipt the AI read. */
function aiNotesFor({ fields, ai }: ReceiptReading, name: string, s: ReceiptSuggestion): Note[] {
  const notes: Note[] = [];
  const warn = (text: string) => notes.push({ text, warn: true });
  notes.push({ text: t("Račun je pročitao {name}. Provjeri podatke prije spremanja.", { name }), warn: false });
  if (fields.slip) notes.push(...slipNotes(fields));
  else {
    if (fields.total === null) warn(t("Iznos nije prepoznat."));
    if (fields.date === null) warn(t("Datum nije prepoznat; upisan je današnji."));
  }
  if (fields.conflicts.includes("total")) warn(t("Iznos na QR kodu i u tekstu se razlikuju; upisan je iznos s QR koda."));
  if (fields.conflicts.includes("date")) warn(t("Datum na QR kodu i u tekstu se razlikuju; upisan je datum s QR koda."));
  if (!ai) return notes;
  if (ai.localTotal !== null) {
    warn(t("AI i čitanje na uređaju ne slažu se oko iznosa: {ai} i {local}. Upisan je prvi.", {
      ai: formatMoney(ai.receipt.total ?? 0), local: formatMoney(ai.localTotal) }));
  }
  if (ai.localDate !== null) {
    warn(t("AI i čitanje na uređaju ne slažu se oko datuma: {ai} i {local}. Upisan je prvi.", {
      ai: formatDate(ai.receipt.date ?? ""), local: formatDate(ai.localDate) }));
  }
  const { lines, difference, unreliable } = ai.lines;
  const diff = formatMoney(Math.abs(difference));
  if (unreliable) {
    warn(t("Stavke se ne zbrajaju u iznos računa (razlika {diff}), pa nema splita; upisana je samo najveća kategorija.", { diff }));
  } else if (lines.length > 1 && Math.abs(difference) > ROUNDING) {
    warn(t("Stavke se razlikuju od iznosa računa za {diff}; razlika je u najvećoj liniji splita.", { diff }));
  } else if (lines.length && Math.abs(difference) > ROUNDING) {
    warn(t("Stavke se razlikuju od iznosa računa za {diff}; provjeri iznos.", { diff }));
  }
  if (lines.some((l) => !l.categoryId)) warn(t("Neke stavke nemaju kategoriju; otvori split i odaberi je prije spremanja."));
  return [...notes, ...suggestionNotes(s)];
}

/** Cents the items may differ from the total without a note. */
const ROUNDING = 2;
/** The provider and the model that is asked. */
const aiName = (p: AiProvider | undefined, model: string) => (p ? `${p.name} (${modelName(p.id, model, knownModels(p.id))})` : "AI");

/** What the user should know about the suggested payee and category, and a possible duplicate. */
function suggestionNotes(s: ReceiptSuggestion): Note[] {
  const notes: Note[] = [];
  const info = (text: string) => notes.push({ text, warn: false });
  const warn = (text: string) => notes.push({ text, warn: true });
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
 * A new transaction (expense, income or transfer), typed in or read from a photo of a receipt: the
 * QR code and the text fill the transaction editor, the user corrects them and saves.
 */
export function AddExpenseDialog({ db, accounts, defaultAccountId, onClose, onSaved, onImportStatement }: {
  db: Db;
  accounts: AccountSummary[];
  /** Account chosen at first (the register's own). */
  defaultAccountId?: string;
  onClose: () => void;
  onSaved: () => void;
  /** Offers to import a bank statement into the chosen account instead. */
  onImportStatement?: (accountId: string) => void;
}) {
  const open = accounts.filter((a) => !a.closed);
  const title = t("Nova transakcija");
  const [accountId, setAccountId] = useState(() => spendingAccountId(accounts, defaultAccountId));
  const { data: payees } = useAsync(() => listPayees(db), [db]);
  const categories = useCategoryOptions(db);
  const [draft, setDraft] = useState<TransactionInput | null>(null);
  // The receipt the draft came from: its seller is remembered with the payee chosen on save.
  const [receipt, setReceipt] = useState<ReceiptFields | null>(null);
  // A new draft remounts the editor, which reads its initial values once.
  const [nonce, setNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<Note[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  // The photo as it is kept with the transaction: reduced, without the camera's data (place, time).
  const [kept, setKept] = useState<Promise<string | null> | null>(null);
  // The transaction is saved but its photo is not: said once, before closing.
  const [photoError, setPhotoError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const cameraRef = useRef<HTMLInputElement>(null);
  // Off unless the user turned it on in Settings.
  const [settings] = useState(loadSettings);
  const aiOn = aiAvailable && settings.aiReceipts;
  const { data: ai } = useAsync(async () => {
    if (!aiOn) return null;
    const use = await currentUse(db, settings.aiProvider);
    return { use, name: aiName((await aiProviders()).find((p) => p.id === settings.aiProvider), use.model) };
  }, [aiOn, db]);
  // Set while an answer is awaited: goes on without it.
  const skipAi = useRef<(() => void) | null>(null);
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
      const { askAi, readReceiptWithAi, reducedPhoto } = await import("../bills/aiReceipt.ts");
      const small = reducedPhoto(bytes).catch(() => null);
      setKept(small);
      const ask = async () =>
        askAi(settings.aiProvider, ai?.use ?? await currentUse(db, settings.aiProvider), bytes, await listCategoryOptions(db), await listReceiptPayees(db));
      let skipped = false;
      const skip = new Promise<null>((resolve) => {
        skipAi.current = () => {
          skipped = true;
          resolve(null);
        };
      });
      const reading = await readReceiptWithAi(bytes, aiOn ? ask : null, undefined, skip);
      const { photo, fields, ai: read } = reading;
      const s = await suggestReceiptExpense(db, fields, {
        accountId, today: todayIso(), ai: read && { payeeId: read.receipt.payeeId, lines: read.lines.lines, note: read.receipt.note },
      });
      setDraft(s.input);
      setReceipt(fields);
      setAccountId(s.input.accountId);
      setNonce((n) => n + 1);
      const noPhoto = inTauri && (await small) === null;
      setNotes([
        ...(noPhoto ? [{ text: t("Ova vrsta slike ne može se spremiti uz transakciju. Spremi je kao JPG pa je ponovno otvori."), warn: true }] : []),
        ...(reading.aiError ? [{ text: t("AI nije pročitao račun, pa se koristi čitanje na uređaju. {reason}", { reason: aiErrorText(reading.aiError) }), warn: true }] : []),
        ...(skipped && !read ? [{ text: t("Nastavljeno bez AI. Fotografija mu je možda već poslana."), warn: false }] : []),
        ...(read || !photo ? aiNotesFor(reading, ai?.name ?? "AI", s) : notesFor(photo, fields, s)),
      ]);
    } catch (err) {
      setError(tError(err));
    } finally {
      skipAi.current = null;
      setBusy(false);
    }
  };

  /** After the transaction is saved: its photo is kept, and its seller remembered with the payee. */
  const finish = async (id: string | undefined) => {
    if (id && receipt) await rememberReceiptPayee(db, receipt, id).catch(() => undefined);
    const photo = await kept;
    const dbPath = storedDbPath();
    if (id && photo && inTauri && dbPath) {
      try {
        const f = await saveReceiptPhoto(dbPath, photo);
        await addAttachment(db, { txnId: id, filePath: f.path, sha256: f.sha256, name: f.fileName, size: f.size });
      } catch (e) {
        setPhotoError(tError(e));
        return;
      }
    }
    onSaved();
  };

  if (photoError) {
    return (
      <Modal title={title} onClose={onSaved} width={420} fullScreen={false}>
        <div className="modal-body">{t("Transakcija je spremljena, ali fotografija nije: {error}", { error: photoError })}</div>
        <div className="modal-actions"><button className="btn primary" autoFocus onClick={onSaved}>{t("Zatvori")}</button></div>
      </Modal>
    );
  }

  return (
    <Modal title={title} onClose={onClose} width={photoUrl ? 980 : 640}>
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
            {onImportStatement && (
              <button className="btn" onClick={() => onImportStatement(accountId)} disabled={busy}>
                <Icon name="statement" size={16} /> {t("Uvezi izvod…")}
              </button>
            )}
            <span className="muted">{busy ? t("Čitam račun…") : t("Fotografija računa ili uplatnice popunit će obrazac i ostati uz transakciju.")}</span>
            {/* `capture` opens the camera at once; without it Android offers the gallery and files. */}
            <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => void onFile(e)} />
            <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => void onFile(e)} />
          </div>
          {aiOn && (
            <p className="muted small-note expense-ai">
              {busy ? <>{t("Čeka se odgovor: {name}…", { name: ai?.name ?? "AI" })} <button className="link" onClick={() => skipAi.current?.()}>{t("Nastavi bez AI")}</button></>
                : t("Fotografija se šalje na obradu: {name}. Isključuje se u Postavkama.", { name: ai?.name ?? "AI" })}
            </p>
          )}
          {error && <div className="form-error">{error}</div>}
          {notes.length > 0 && (
            <ul className="expense-notes">
              {notes.map((n) => <li key={n.text} className={n.warn ? "warn" : undefined}>{n.text}</li>)}
            </ul>
          )}
          <div className="form-grid expense-account">
            <label htmlFor="expense-account">{t("Račun")}</label>
            <select id="expense-account" className="cell select" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              {open.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </div>
          {accountId && payees && categories ? (
            <TransactionEditor
              key={nonce}
              db={db}
              layout="form"
              accountId={accountId}
              accounts={accounts}
              payees={payees}
              categories={categories}
              initial={draft ? { ...draft, accountId } : null}
              defaultDate={todayIso()}
              autoFocus={!busy && !narrow}
              onSaved={(id) => void finish(id)}
              onCancel={onClose}
            />
          ) : !open.length ? (
            <p className="muted">{t("Nema otvorenog računa.")}</p>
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
