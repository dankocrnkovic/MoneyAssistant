import { useEffect, useState } from "react";
import { getSetting, listInboxBills, type Db, type InboxBill } from "@money/db";
import { t, tc, tError, tn, textLocale } from "../i18n/index.ts";
import { FIRST_SCAN_DAYS, LAST_SCAN_KEY, scanGmailBills, type ScanSummary } from "../bills/scan.ts";
import { ConfirmDialog } from "./Modal.tsx";
import {
  editLabel, gmailAvailable, gmailConnect, gmailDisconnect, gmailLabels, gmailStatus, loadGmailSettings,
  saveGmailSettings, type GmailStatus,
} from "../gmail.ts";
import "./GmailSettings.css";

/**
 * Settings card for bills from Gmail (docs/05-pametni-racuni.md): sign-in with the user's own
 * Google OAuth client, and the Gmail labels whose mails hold bills (added, renamed, removed).
 * Labels are kept per computer, like the other settings. With the open database it also scans
 * now (bills/scan.ts) and lists what was found.
 */
export function GmailSettings({ db, dbPath }: { db?: Db; dbPath?: string } = {}) {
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
    if (gmailAvailable) void gmailStatus().then(setStatus, (e) => setError(tError(e)));
  }, []);

  const connected = !!status?.connected;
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
    <div className="card">
      <h2>{t("Računi iz Gmaila")}</h2>
      {error && <div className="form-error">{error}</div>}
      {!gmailAvailable ? (
        <p className="muted small-note">{t("Gmail je dostupan samo u desktop aplikaciji.")}</p>
      ) : (
        <>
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

          <div className="settings-row">
            <span className="settings-label">{t("Oznake s računima")}</span>
            <div className="gmail-labels-box">
            <div className="gmail-labels">
              {labels.length === 0 && <span className="muted">{t("Još nema oznaka.")}</span>}
              {labels.map((label, i) => editing?.index === i ? (
                <span key={label} className="form-inline gmail-label-edit">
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
                <span key={label} className={"gmail-label" + (unknown(label) ? " unknown" : "")}
                  title={unknown(label) ? t("Ove oznake nema u Gmailu.") : undefined}>
                  <span className="gmail-label-name">{label}</span>
                  <button className="gmail-label-btn" title={t("Uredi")} aria-label={t("Uredi")}
                    onClick={() => setEditing({ index: i, text: label })}>✎</button>
                  <button className="gmail-label-btn danger" title={t("Ukloni")} aria-label={t("Ukloni")} onClick={() => remove(i)}>×</button>
                </span>
              ))}
            </div>
            <div className="form-inline gmail-new">
              <input className="cell" value={draft} list="gmail-label-list" placeholder={t("npr. Režije")}
                onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
              <button className="btn" onClick={add}>{t("Dodaj oznaku")}</button>
            </div>
            </div>
          </div>
          {db && dbPath && connected && <BillScan db={db} dbPath={dbPath} labels={labels} />}
          <datalist id="gmail-label-list">
            {gmail?.map((g) => <option key={g} value={g} />)}
          </datalist>
          <p className="muted small-note">
            {t("Aplikacija samo čita mailove s ovim oznakama i njihove PDF račune; ništa ne šalje i ne mijenja u Gmailu. Upute za Google projekt i oznake su u README.md, odjeljak „Računi iz Gmaila”.")}{" "}
            {t("Ako je uključena sinkronizacija, PDF-ovi računa kopiraju se i u tvoju mapu za sinkronizaciju.")}
          </p>
        </>
      )}
      {confirmDisconnect && (
        <ConfirmDialog
          title={t("Odspoji Gmail")}
          message={t("Prijava se briše s ovog računala i opoziva kod Googlea. Već preuzeti računi ostaju.")}
          confirmLabel={t("Odspoji")}
          onCancel={() => setConfirmDisconnect(false)}
          onConfirm={() => void disconnect()}
        />
      )}
    </div>
  );
}

/**
 * "Provjeri račune sada" and "Pregledaj ponovno zadnjih 6 mjeseci" with the result of the scan;
 * the bills themselves are listed, linked and paid on the "Pristigli računi" screen (views/Bills.tsx).
 */
function BillScan({ db, dbPath, labels }: { db: Db; dbPath: string; labels: string[] }) {
  const [last, setLast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ScanSummary | null>(null);
  const [bills, setBills] = useState<InboxBill[] | null>(null);
  const [version, setVersion] = useState(0);
  const timeFmt = new Intl.DateTimeFormat(textLocale(), { dateStyle: "medium", timeStyle: "short" });

  useEffect(() => {
    let live = true;
    void (async () => {
      const [lastScan, stored] = await Promise.all([getSetting(db, LAST_SCAN_KEY), listInboxBills(db)]);
      if (!live) return;
      setLast(lastScan);
      setBills(stored);
    })().catch((e) => live && setError(tError(e)));
    return () => {
      live = false;
    };
  }, [db, version]);

  const run = async (days?: number) => {
    setBusy(true);
    setError(null);
    try {
      setSummary(await scanGmailBills(db, dbPath, labels, { days }));
    } catch (e) {
      setError(tError(e));
    } finally {
      setBusy(false);
      setVersion((v) => v + 1);
    }
  };

  const linked = (summary?.bills.filter((b) => b.status === "linked").length ?? 0) + (summary?.linked ?? 0);
  return (
    <>
      <div className="settings-row">
        <span className="settings-label">{tc("gmail", "Računi")}</span>
        <div className="form-inline">
          <button className="btn" disabled={busy || !labels.length} onClick={() => void run()}>
            {busy ? t("Čitam račune…") : t("Provjeri račune sada")}
          </button>
          {last && <span className="muted">{t("Zadnja provjera: {time}", { time: timeFmt.format(new Date(last)) })}</span>}
          {last && (
            <button className="link" disabled={busy || !labels.length} onClick={() => void run(FIRST_SCAN_DAYS)}
              title={t("Npr. nakon nove oznake ili filtra u Gmailu. Već spremljeni mailovi se preskaču.")}>
              {t("Pregledaj ponovno zadnjih 6 mjeseci")}
            </button>
          )}
        </div>
      </div>
      <div className="settings-row top">
        <span className="settings-label" />
        <div className="gmail-scan">
          {error && <div className="form-error">{error}</div>}
          {summary && (
            <>
              <div>
                {summary.bills.length
                  ? t("Novih računa: {n} (povezano sa stavkama: {linked})", { n: summary.bills.length, linked })
                  : t("Nema novih računa.")}
                {summary.paid > 0 && ` ${t("Već plaćeno: {n}.", { n: summary.paid })}`}
                {" "}
                <span className="muted">
                  {tn(summary.messages, "pregledan mail", "pregledana maila", "pregledanih mailova")}
                  {summary.notBills > 0 && ` · ${tn(summary.notBills, "PDF bez uplatnice", "PDF-a bez uplatnice", "PDF-ova bez uplatnice")}`}
                </span>
              </div>
              {summary.missingLabels.length > 0 && (
                <div className="amt neg">{t("U Gmailu nema oznaka: {labels}", { labels: summary.missingLabels.join(", ") })}</div>
              )}
              {summary.truncated && <div className="muted">{t("Ima još mailova; pokreni provjeru ponovno.")}</div>}
              {summary.failed.map((f) => (
                <div key={f.file} className="amt neg">{t("Ne mogu pročitati {file}: {error}", { file: f.file, error: tError(f.error) })}</div>
              ))}
            </>
          )}
          {bills && bills.length > 0 && (
            <div className="muted">{t("Spremljenih računa: {n}. Pregled i plaćanje su na ekranu Pristigli računi.", { n: bills.length })}</div>
          )}
        </div>
      </div>
    </>
  );
}
