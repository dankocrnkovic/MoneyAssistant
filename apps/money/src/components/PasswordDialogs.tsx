import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { getSyncMeta, listDevices, type Db } from "@money/db";
import { inTauri, onAndroid, protectionOf } from "../db.ts";
import { MIN_PASSWORD, newPassword, removePassword, setPassword } from "../protection.ts";
import { loadSettings } from "../settings.ts";
import { cloudOf, storeFor, syncFolder } from "../sync.ts";
import { t, tError } from "../i18n/index.ts";
import { Modal } from "./Modal.tsx";

function PasswordInput({ label, value, onChange, shown, autoFocus, fresh }: {
  label: string; value: string; onChange: (v: string) => void; shown: boolean; autoFocus?: boolean;
  /** A new password: a password manager then offers to save it, not to fill in the old one. */
  fresh?: boolean;
}) {
  const id = useId();
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input id={id} className="cell password-input" type={shown ? "text" : "password"} value={value} autoFocus={autoFocus}
        autoComplete={fresh ? "new-password" : "current-password"} autoCapitalize="off" autoCorrect="off" spellCheck={false}
        onChange={(e) => onChange(e.target.value)} />
    </>
  );
}

function ShowPassword({ shown, onChange }: { shown: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="check">
      <input type="checkbox" checked={shown} onChange={(e) => onChange(e.target.checked)} /> {t("Prikaži lozinku")}
    </label>
  );
}

/** Runs a form's action with its button disabled; an error stays under the form. */
function useAction(action: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    void action().catch((err) => setError(tError(err))).finally(() => setBusy(false));
  };
  return { busy, error, submit };
}

/** One password, e.g. of an encrypted database; `onSubmit` throws when it is wrong. */
export function PasswordForm({ onSubmit, onCancel, confirmLabel, busyLabel }: {
  onSubmit: (password: string) => Promise<void>; onCancel?: () => void; confirmLabel: string; busyLabel?: string;
}) {
  const [password, setPasswordText] = useState("");
  const [shown, setShown] = useState(false);
  const { busy, error, submit } = useAction(() => onSubmit(password));
  return (
    <form className="password-form" onSubmit={submit}>
      <PasswordInput label={t("Lozinka")} value={password} onChange={setPasswordText} shown={shown} autoFocus />
      <ShowPassword shown={shown} onChange={setShown} />
      {error && <div className="form-error">{error}</div>}
      <div className="modal-actions">
        {onCancel && <button type="button" className="btn" onClick={onCancel} disabled={busy}>{t("Odustani")}</button>}
        <button className="btn primary" disabled={busy || !password}>{busy ? busyLabel ?? t("Provjeravam…") : confirmLabel}</button>
      </div>
    </form>
  );
}

export function AskPassword({ title, message, confirmLabel, busyLabel, onSubmit, onClose }: {
  title: string; message: ReactNode; confirmLabel: string; busyLabel?: string;
  onSubmit: (password: string) => Promise<void>; onClose: () => void;
}) {
  return (
    <Modal title={title} onClose={onClose} width={460} fullScreen={false}>
      <div className="modal-body">{message}</div>
      <PasswordForm onSubmit={onSubmit} onCancel={onClose} confirmLabel={confirmLabel} busyLabel={busyLabel} />
    </Modal>
  );
}

/** Other devices whose app is too old for a protected folder (up to 0.2.1). */
function useOldDevices(db: Db, dbPath: string): string[] {
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    const dir = syncFolder(dbPath);
    if (!inTauri || !dir || protectionOf(dbPath)) return;
    void (async () => {
      const devices = await listDevices(storeFor(dir), (await getSyncMeta(db)).replicaId);
      setNames(devices.filter((d) => !d.app).map((d) => d.name));
    })().catch(() => setNames([]));
  }, [db, dbPath]);
  return names;
}

/** Sets the first password, or changes it. */
export function SetPasswordDialog({ db, dbPath, onDone, onClose }: { db: Db; dbPath: string; onDone: () => void; onClose: () => void }) {
  const changing = protectionOf(dbPath) !== null;
  const [current, setCurrent] = useState("");
  const [password, setPasswordText] = useState("");
  const [repeat, setRepeat] = useState("");
  const [shown, setShown] = useState(false);
  const [saved, setSaved] = useState(false);
  const [reseal, setReseal] = useState(false);
  const oldDevices = useOldDevices(db, dbPath);
  const synced = syncFolder(dbPath) !== null;
  const { backupDir } = loadSettings();
  const { busy, error, submit } = useAction(async () => {
    await setPassword(db, dbPath, password, { current: changing ? current : undefined, resealFiles: reseal });
    onDone();
  });
  const short = password.length > 0 && [...password].length < MIN_PASSWORD;
  const differs = repeat.length > 0 && repeat !== password;
  const ready = saved && !short && password !== "" && repeat === password && (!changing || current !== "");

  const suggest = async () => {
    const p = await newPassword();
    setPasswordText(p);
    setRepeat(p);
    setShown(true);
    setSaved(false);
  };

  return (
    <Modal title={changing ? t("Promjena lozinke") : t("Zaštita lozinkom")} onClose={() => !busy && onClose()} width={560}>
      <form className="password-form" onSubmit={submit}>
        {!changing && (
          <p>{t("Baza, nove sigurnosne kopije, računi i datoteke za sinkronizaciju bit će šifrirani jednom lozinkom. Na ovom uređaju aplikacija se i dalje otvara bez upisa lozinke, a kopija baze drugdje bez nje se ne može otvoriti.")}</p>
        )}
        {changing && <PasswordInput label={t("Sadašnja lozinka")} value={current} onChange={setCurrent} shown={shown} autoFocus />}
        <PasswordInput label={t("Nova lozinka")} value={password} onChange={setPasswordText} shown={shown} autoFocus={!changing} fresh />
        <PasswordInput label={t("Ponovi novu lozinku")} value={repeat} onChange={setRepeat} shown={shown} fresh />
        <div className="password-tools">
          <ShowPassword shown={shown} onChange={setShown} />
          <button type="button" className="link" onClick={() => void suggest()}>{t("Predloži lozinku")}</button>
        </div>
        {short && <p className="muted">{t("Najmanje {n} znakova. Nekoliko nasumičnih riječi lakše se pamti od znakova.", { n: MIN_PASSWORD })}</p>}
        {differs && <p className="form-error">{t("Lozinke nisu jednake.")}</p>}
        {oldDevices.length > 0 && (
          <p className="form-error">
            {t("Prvo ažuriraj aplikaciju na: {devices}. Starija verzija ne zna čitati zaštićenu mapu pa će se tamo sinkronizacija zaustaviti.", { devices: oldDevices.join(", ") })}
          </p>
        )}
        {synced && (
          <p className="muted small-note">
            {t("Ostali povezani uređaji jednom će tražiti ovu lozinku.")}
            {!changing && cloudOf(syncFolder(dbPath)) !== "gdrive" && <>{" "}{t("OneDrive neko vrijeme čuva obrisane čitljive datoteke: poslije isprazni koš na onedrive.com.")}</>}
          </p>
        )}
        {!changing && (
          <p className="muted small-note">
            {backupDir && !onAndroid
              ? t("Dosadašnje kopije ostaju bez lozinke: u mapi {dir} i uz bazu (datoteke s „backup” u nazivu). Obriši ih sam ako ih ne želiš.", { dir: backupDir })
              : t("Dosadašnje kopije baze ostaju bez lozinke. Obriši ih sam ako ih ne želiš.")}
          </p>
        )}
        {changing && (
          <>
            <label className="check">
              <input type="checkbox" checked={reseal} onChange={(e) => setReseal(e.target.checked)} /> {t("Ponovno šifriraj i sve spremljene račune")}
            </label>
            <p className="muted small-note">
              {t("Potrebno je samo ako je netko drugi saznao staru lozinku i ima kopiju baze. Računi se tada ponovno šalju u mapu za sinkronizaciju. Starije sigurnosne kopije i dalje se otvaraju starom lozinkom.")}
            </p>
          </>
        )}
        <label className="check">
          <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />{" "}
          {t("Lozinka je spremljena na sigurno mjesto. Izgubljena se ne može vratiti, a bez nje nema otvaranja na novom uređaju ni iz kopije.")}
        </label>
        {error && <div className="form-error">{error}</div>}
        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>{t("Odustani")}</button>
          <button className="btn primary" disabled={busy || !ready}>{busy ? t("Šifriram…") : changing ? t("Promijeni lozinku") : t("Postavi lozinku")}</button>
        </div>
      </form>
    </Modal>
  );
}

export function RemovePasswordDialog({ db, dbPath, onDone, onClose }: { db: Db; dbPath: string; onDone: () => void; onClose: () => void }) {
  return (
    <AskPassword title={t("Uklanjanje lozinke")} onClose={onClose} confirmLabel={t("Ukloni lozinku")} busyLabel={t("Uklanjam zaštitu…")}
      message={
        <>
          <p>{t("Baza, nove kopije i spremljeni računi opet će biti čitljivi svakome tko dođe do datoteka.")}</p>
          {syncFolder(dbPath) && <p>{t("Isto vrijedi i za mapu za sinkronizaciju. Ostali uređaji pitat će želiš li lozinku ukloniti i na njima.")}</p>}
        </>
      }
      onSubmit={async (p) => {
        await removePassword(db, dbPath, p);
        onDone();
      }} />
  );
}
