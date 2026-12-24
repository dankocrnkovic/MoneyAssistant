import { useEffect, useState } from "react";
import { t, tError } from "../i18n/index.ts";
import { ConfirmDialog } from "./Modal.tsx";
import {
  editLabel, gmailConnect, gmailDisconnect, gmailLabels, gmailStatus, loadGmailSettings, saveGmailSettings, type GmailStatus,
} from "../gmail.ts";

/**
 * Gmail in the settings card for bills from mail (MailSettings.tsx): sign-in with the app's or the
 * user's own Google OAuth client, and the Gmail labels whose mails hold bills (added, renamed,
 * removed). Labels are kept per computer, like the other settings. `onReady`: whether there is
 * something to scan.
 */
export function GmailSettings({ onReady }: { onReady: (ready: boolean) => void }) {
  const [status, setStatus] = useState<GmailStatus | null>(null);
  const [labels, setLabels] = useState(() => loadGmailSettings().labels);
  /** The user's labels in Gmail, once loaded (only while connected). */
  const [gmail, setGmail] = useState<string[] | null>(null);
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [changeClient, setChangeClient] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  useEffect(() => {
    void gmailStatus().then(setStatus, (e) => setError(tError(e)));
  }, []);

  const connected = !!status?.connected;
  const ready = connected && labels.length > 0;
  useEffect(() => onReady(ready), [onReady, ready]);
  useEffect(() => {
    setGmail(null);
    if (!connected) return;
    let live = true;
    gmailLabels().then((l) => live && setGmail(l), (e) => live && setError(tError(e)));
    return () => {
      live = false;
    };
  }, [connected]);

  const apply = (result: string[] | { error: string }): boolean => {
    if (!Array.isArray(result)) {
      setError(t(result.error));
      return false;
    }
    setError(null);
    setLabels(saveGmailSettings({ labels: result }).labels);
    return true;
  };
  const add = () => {
    if (apply(editLabel(labels, draft))) setDraft("");
  };
  const rename = () => {
    if (editing && apply(editLabel(labels, editing.text, editing.index))) setEditing(null);
  };
  const remove = (index: number) => apply(labels.filter((_, i) => i !== index));

  /** A client is known (stored, or built into the app): signing in needs no input. */
  const hasClient = !!status?.clientId || !!status?.builtInClient;
  const needClient = !hasClient || changeClient;
  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await gmailConnect(needClient ? clientId : "", needClient ? secret : ""));
      setClientId("");
      setSecret("");
      setChangeClient(false);
    } catch (e) {
      setError(tError(e));
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    setConfirmDisconnect(false);
    setBusy(true);
    setError(null);
    try {
      await gmailDisconnect();
      setStatus(await gmailStatus());
    } catch (e) {
      setError(tError(e));
    } finally {
      setBusy(false);
    }
  };

  const unknown = (label: string) => gmail !== null && !gmail.some((g) => g.toLowerCase() === label.toLowerCase());

  return (
    <>
      {error && <div className="form-error">{error}</div>}
      <div className="settings-row">
        <span className="settings-label">{t("Gmail")}</span>
        <div className="form-inline">
          {status === null
            ? <span className="muted">{t("Provjeravam…")}</span>
            : connected
              ? <span>{t("Povezan: {email}", { email: status.email ?? "?" })}</span>
              : <span className="muted">{t("Nije povezan")}</span>}
          {/* Connected: disconnect, and signing in again or with another project as links. */}
          {connected && !needClient && (
            <>
              <button className="btn" disabled={busy} onClick={() => setConfirmDisconnect(true)}>{t("Odspoji Gmail")}</button>
              <button className="link" disabled={busy} onClick={() => void connect()}>
                {busy ? t("Čekam prijavu u pregledniku…") : t("Ponovno poveži")}
              </button>
              {hasClient && <button className="link" onClick={() => setChangeClient(true)}>{t("Drugi Google projekt…")}</button>}
            </>
          )}
          {status && !connected && !needClient && (
            <>
              <button className="btn primary" disabled={busy} onClick={() => void connect()}>
                {busy ? t("Čekam prijavu u pregledniku…") : t("Poveži Gmail…")}
              </button>
              {hasClient && <button className="link" onClick={() => setChangeClient(true)}>{t("Drugi Google projekt…")}</button>}
            </>
          )}
        </div>
      </div>

      {status && needClient && (
        <>
          <div className="settings-row">
            <label className="settings-label" htmlFor="gmail-client-id">{t("Client ID")}</label>
            <input id="gmail-client-id" className="cell path-input" value={clientId} autoComplete="off" spellCheck={false}
              placeholder="…apps.googleusercontent.com" onChange={(e) => setClientId(e.target.value)} />
          </div>
          <div className="settings-row">
            <label className="settings-label" htmlFor="gmail-client-secret">{t("Client secret")}</label>
            <input id="gmail-client-secret" className="cell path-input" type="password" value={secret} autoComplete="off"
              onChange={(e) => setSecret(e.target.value)} />
          </div>
        </>
      )}
      {status && needClient && (
        <div className="settings-row">
          <span className="settings-label" />
          <div className="form-inline">
            <button className="btn primary" disabled={busy || !clientId.trim() || !secret.trim()} onClick={() => void connect()}>
              {busy ? t("Čekam prijavu u pregledniku…") : connected ? t("Ponovno poveži") : t("Poveži Gmail…")}
            </button>
            {hasClient && changeClient && <button className="link" onClick={() => setChangeClient(false)}>{t("Odustani")}</button>}
          </div>
        </div>
      )}

      {(connected || labels.length > 0) && (
        <div className="settings-row">
          <span className="settings-label">{t("Oznake s računima")}</span>
          <div className="mail-labels-box">
            <div className="mail-labels">
              {labels.length === 0 && <span className="muted">{t("Još nema oznaka.")}</span>}
              {labels.map((label, i) => editing?.index === i ? (
                <span key={label} className="form-inline mail-label-edit">
                  <input className="cell" value={editing.text} autoFocus list="gmail-label-list"
                    onChange={(e) => setEditing({ index: i, text: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") rename();
                      if (e.key === "Escape") setEditing(null);
                    }} />
                  <button className="mini primary" onClick={rename}>{t("Spremi")}</button>
                  <button className="mini" onClick={() => setEditing(null)}>{t("Odustani")}</button>
                </span>
              ) : (
                <span key={label} className={"mail-label" + (unknown(label) ? " unknown" : "")}
                  title={unknown(label) ? t("Ove oznake nema u Gmailu.") : undefined}>
                  <span className="mail-label-name">{label}</span>
                  <button className="mail-label-btn" title={t("Uredi")} aria-label={t("Uredi")}
                    onClick={() => setEditing({ index: i, text: label })}>✎</button>
                  <button className="mail-label-btn danger" title={t("Ukloni")} aria-label={t("Ukloni")} onClick={() => remove(i)}>×</button>
                </span>
              ))}
            </div>
            <div className="form-inline mail-new">
              <input className="cell" value={draft} list="gmail-label-list" placeholder={t("npr. Režije")}
                onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
              <button className="btn" onClick={add}>{t("Dodaj oznaku")}</button>
            </div>
          </div>
        </div>
      )}
      <datalist id="gmail-label-list">
        {gmail?.map((g) => <option key={g} value={g} />)}
      </datalist>
      {confirmDisconnect && (
        <ConfirmDialog
          title={t("Odspoji Gmail")}
          message={t("Prijava se briše s ovog računala i opoziva kod Googlea. Već preuzeti računi ostaju.")}
          confirmLabel={t("Odspoji")}
          onCancel={() => setConfirmDisconnect(false)}
          onConfirm={() => void disconnect()}
        />
      )}
    </>
  );
}
