import { useEffect, useState } from "react";
import { t, tError } from "../i18n/index.ts";
import {
  loadOutlookSettings, outlookAccount, outlookCancelConnect, outlookConnect, outlookDisconnect, outlookFolders, saveOutlookSettings,
  type ChosenFolder, type OutlookFolder,
} from "../outlook.ts";
import { ConfirmDialog } from "./Modal.tsx";

/**
 * Outlook.com in the settings card for bills from mail (MailSettings.tsx): sign-in with a personal
 * Microsoft account, and the mail folders that hold bills, picked from the mailbox. `onReady`:
 * whether there is something to scan.
 */
export function OutlookSettings({ onReady }: { onReady: (ready: boolean) => void }) {
  /** The account (undefined while it is being read). */
  const [account, setAccount] = useState<string | null | undefined>(undefined);
  const [folders, setFolders] = useState(() => loadOutlookSettings().folders);
  /** All folders of the mailbox, once loaded (only while connected). */
  const [mailbox, setMailbox] = useState<OutlookFolder[] | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  /** Raised to read the mailbox again. */
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    void outlookAccount().then(setAccount, (e) => {
      setAccount(null);
      setError(tError(e));
    });
  }, []);

  const ready = !!account && folders.length > 0;
  useEffect(() => onReady(ready), [onReady, ready]);

  /** Changes what is saved now: a scan may have marked folders as read in the meantime. */
  const change = (edit: (folders: ChosenFolder[]) => ChosenFolder[]) => {
    const s = loadOutlookSettings();
    setFolders(saveOutlookSettings({ ...s, folders: edit(s.folders) }).folders);
  };

  useEffect(() => {
    setMailbox(null);
    if (!account) return;
    let live = true;
    outlookFolders().then((all) => {
      if (!live) return;
      setMailbox(all);
      // A folder renamed in Outlook.com is the same folder.
      change((chosen) => chosen.map((f) => ({ ...f, name: all.find((x) => x.id === f.id)?.name ?? f.name })));
    }, (e) => live && setError(tError(e)));
    return () => {
      live = false;
    };
  }, [account, attempt]);

  const connect = async () => {
    setConnecting(true);
    setError(null);
    try {
      setAccount(await outlookConnect());
      setAttempt((n) => n + 1);
    } catch (e) {
      setError(tError(e));
      setAccount(await outlookAccount().catch(() => null));
    } finally {
      setFolders(loadOutlookSettings().folders);
      setConnecting(false);
    }
  };
  const disconnect = async () => {
    setConfirmDisconnect(false);
    setError(null);
    try {
      await outlookDisconnect();
      setAccount(null);
    } catch (e) {
      setError(tError(e));
    }
  };

  const unknown = (f: ChosenFolder) => mailbox !== null && !mailbox.some((x) => x.id === f.id);
  const others = mailbox?.filter((x) => !folders.some((f) => f.id === x.id)) ?? [];

  return (
    <>
      {error && <div className="form-error">{error}</div>}
      <div className="settings-row">
        <span className="settings-label">Outlook.com</span>
        <div className="mail-account">
          <div className="form-inline">
            {connecting ? (
              <>
                <span className="muted">{t("Dovrši prijavu u pregledniku…")}</span>
                <button className="btn" onClick={() => void outlookCancelConnect()}>{t("Odustani")}</button>
              </>
            ) : account === undefined ? <span className="muted">{t("Provjeravam…")}</span> : account ? (
              <>
                <span>{t("Povezan: {email}", { email: account })}</span>
                <button className="btn" onClick={() => setConfirmDisconnect(true)}>{t("Odspoji Outlook.com")}</button>
                <button className="link" onClick={() => void connect()}>{t("Ponovno poveži")}</button>
              </>
            ) : (
              <>
                <span className="muted">{t("Nije povezan")}</span>
                <button className="btn primary" onClick={() => void connect()}>{t("Poveži Outlook.com…")}</button>
                <span className="muted">outlook.com, hotmail.com, live.com</span>
              </>
            )}
          </div>
          {/* What the user agrees to, before the sign-in: Microsoft's own page only names the permission. */}
          {account === null && (
            <p className="muted small-note">
              {t("Povezivanjem dopuštaš aplikaciji da u mapama koje odabereš čita mailove s privicima i iz njih sprema PDF račune. Microsoft pritom traži dopuštenje za čitanje cijele pošte. Radi samo s osobnim računima, ne s poslovnim i školskim.")}
            </p>
          )}
        </div>
      </div>
      {account && (
        <div className="settings-row">
          <span className="settings-label">{t("Mape s računima")}</span>
          <div className="mail-labels-box">
            <div className="mail-labels">
              {folders.length === 0 && <span className="muted">{t("Još nema mapa.")}</span>}
              {folders.map((f) => (
                <span key={f.id} className={"mail-label" + (unknown(f) ? " unknown" : "")}
                  title={unknown(f) ? t("Ove mape više nema u Outlook.com pošti.") : undefined}>
                  <span className="mail-label-name">{f.name}</span>
                  <button className="mail-label-btn danger" title={t("Ukloni")} aria-label={t("Ukloni")}
                    onClick={() => change((all) => all.filter((x) => x.id !== f.id))}>×</button>
                </span>
              ))}
            </div>
            <div className="form-inline mail-new">
              {mailbox ? (
                <select className="cell" value="" disabled={!others.length} aria-label={t("Dodaj mapu…")}
                  onChange={(e) => {
                    const folder = others.find((f) => f.id === e.target.value);
                    if (folder) change((all) => [...all, { id: folder.id, name: folder.name }]);
                  }}>
                  <option value="">{t("Dodaj mapu…")}</option>
                  {others.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                </select>
              ) : error ? (
                <button className="btn" onClick={() => {
                  setError(null);
                  setAttempt((n) => n + 1);
                }}>{t("Pokušaj ponovno")}</button>
              ) : <span className="muted">{t("Učitavam mape…")}</span>}
            </div>
          </div>
        </div>
      )}
      {confirmDisconnect && (
        <ConfirmDialog
          title={t("Odspoji Outlook.com")}
          message={t("Prijava se briše s ovog računala. Već preuzeti računi ostaju. Dopuštenje kod Microsofta možeš ukloniti na stranici account.live.com/consent/Manage.")}
          confirmLabel={t("Odspoji")}
          onCancel={() => setConfirmDisconnect(false)}
          onConfirm={() => void disconnect()}
        />
      )}
    </>
  );
}
