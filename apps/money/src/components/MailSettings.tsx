import { useEffect, useState } from "react";
import { lastMailScan, listInboxBills, type Db } from "@money/db";
import { aboutRun, FIRST_SCAN_DAYS, scanAllMail, type MailRun } from "../bills/scan.ts";
import { onMobile } from "../db.ts";
import { gmailCancelConnect, gmailConnect, gmailStatus, loadGmailLabels } from "../gmail.ts";
import { t, tError, tn, textLocale } from "../i18n/index.ts";
import { mailAvailable, outlookAvailable, type MailAccount } from "../mail.ts";
import { loadOutlookFolders, outlookAccounts, outlookCancelConnect, outlookConnect } from "../outlook.ts";
import { openPage } from "./AboutSettings.tsx";
import { GmailSettings } from "./GmailSettings.tsx";
import { Icon } from "./Icon.tsx";
import { signingIn } from "./MailAccountBlock.tsx";
import { OutlookSettings } from "./OutlookSettings.tsx";
import { RowMenu } from "./RowMenu.tsx";
import "./MailSettings.css";

type Provider = "gmail" | "outlook";

/**
 * Settings card for bills from mail: a scan of all mailboxes in the header, then a block for each
 * connected Gmail and Outlook.com account with its labels or folders.
 */
export function MailSettings({ db, dbPath }: { db: Db; dbPath: string }) {
  return (
    <div className="card">
      {mailAvailable ? <Mailboxes db={db} dbPath={dbPath} /> : (
        <>
          <h2>{t("Računi iz pošte")}</h2>
          <p className="muted small-note">{t("Pošta je dostupna samo u aplikaciji.")}</p>
        </>
      )}
    </div>
  );
}

function Mailboxes({ db, dbPath }: { db: Db; dbPath: string }) {
  /** The connected accounts, once read. */
  const [gmail, setGmail] = useState<MailAccount[] | null>(null);
  const [outlook, setOutlook] = useState<MailAccount[] | null>(null);
  const [hasClient, setHasClient] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** The account being added, before the browser opens: what the user agrees to. */
  const [adding, setAdding] = useState<Provider | null>(null);
  /** The sign-in that waits for the browser; `id` null for a new account. */
  const [waiting, setWaiting] = useState<{ provider: Provider; id: string | null } | null>(null);
  const [more, setMore] = useState(false);
  /** Raised when labels, folders or accounts change. */
  const [, setVersion] = useState(0);
  const changed = () => setVersion((v) => v + 1);

  const readGmail = () => gmailStatus().then((s) => {
    setGmail(s.accounts);
    setHasClient(s.hasClient);
  }, (e) => {
    setGmail((now) => now ?? []);
    setError(tError(e));
  });
  const readOutlook = () => outlookAccounts().then(setOutlook, (e) => {
    setOutlook((now) => now ?? []);
    setError(tError(e));
  });
  useEffect(() => {
    void readGmail();
    void readOutlook();
  }, []);

  const connect = async (provider: Provider, id: string | null, client?: { id: string; secret: string }) => {
    setAdding(null);
    setError(null);
    setWaiting({ provider, id });
    try {
      await (provider === "gmail" ? gmailConnect(id, client) : outlookConnect(id));
    } catch (e) {
      // Cancelled here (src-tauri/src/oauth.rs): nothing to tell.
      if (String(e) !== "Prijava je prekinuta.") setError(tError(e));
    } finally {
      await (provider === "gmail" ? readGmail() : readOutlook());
      setWaiting(null);
    }
  };
  const cancel = () => void (waiting?.provider === "gmail" ? gmailCancelConnect() : outlookCancelConnect());
  const add = (provider: Provider) => {
    setError(null);
    setAdding(provider);
  };

  const loaded = gmail !== null && outlook !== null;
  const none = loaded && !gmail.length && !outlook.length;
  const ready = !!gmail?.some((a) => loadGmailLabels(a).length) || !!outlook?.some((a) => loadOutlookFolders(a).length);
  const addClass = "btn" + (none && !adding && !waiting ? " primary" : "");
  const goOn = onMobile ? t("Nastavi") : t("Nastavi u pregledniku");
  const block = (provider: Provider, account: MailAccount) => ({
    account, busy: waiting !== null, waiting: waiting?.provider === provider && waiting.id === account.id,
    onReconnect: () => void connect(provider, account.id), onCancel: cancel, onChange: changed,
    onDisconnected: () => void (provider === "gmail" ? readGmail() : readOutlook()),
  });

  return (
    <div className="mail-settings">
      <BillScan db={db} dbPath={dbPath} ready={ready}>
        {loaded && (outlookAvailable ? (
          <RowMenu label={t("Dodaj poštu")} className={addClass} disabled={waiting !== null}
            items={[{ label: "Gmail", onClick: () => add("gmail") }, { label: "Outlook.com", onClick: () => add("outlook") }]} />
        ) : <button className={addClass} disabled={waiting !== null} onClick={() => add("gmail")}>{t("Dodaj Gmail")}</button>)}
      </BillScan>
      {error && <div className="form-error">{error}</div>}
      {!loaded && <div className="muted">{t("Provjeravam…")}</div>}
      {none && !adding && !waiting && (
        <div className="muted">{t("Poveži poštu na koju ti stižu PDF računi. Aplikacija će ih sama pronaći u oznakama ili mapama koje odabereš.")}</div>
      )}

      {adding === "outlook" && (
        <div className="mail-block">
          <div className="mail-block-title">Outlook.com</div>
          {/* What the user agrees to, before the sign-in: Microsoft's own page only names the permission. */}
          <div className="muted">
            {t("Povezivanjem dopuštaš aplikaciji da u mapama koje odabereš čita mailove s privicima i iz njih sprema PDF račune. Microsoft pritom traži dopuštenje za čitanje cijele pošte. Radi samo s osobnim računima, ne s poslovnim i školskim.")}
          </div>
          <div className="form-inline">
            <button className="btn primary" onClick={() => void connect("outlook", null)}>{t("Nastavi u pregledniku")}</button>
            <button className="btn" onClick={() => setAdding(null)}>{t("Odustani")}</button>
          </div>
        </div>
      )}
      {adding === "gmail" && (
        <div className="mail-block">
          <div className="mail-block-title">Gmail</div>
          {/* Google asks for this right before its own page: what is read, why, and who gets it. */}
          <div className="muted">
            {t("Povezivanjem dopuštaš aplikaciji da u oznakama koje odabereš pronađe mailove s PDF privicima i pročita im pošiljatelja, naslov, datum i PDF-ove. Iz njih čita podatke za plaćanje i sprema račune na ovaj uređaj. Čita i nazive tvojih oznaka. Google pritom traži dopuštenje za čitanje cijele pošte.")}
          </div>
          <div className="muted">
            {t("Podaci iz pošte ne šalju se nikome. Ako je uključena sinkronizacija, računi se kopiraju i u tvoju mapu u oblaku.")}{" "}
            <button className="link" onClick={() => void openPage("privacy").catch((e) => setError(tError(e)))}>{t("Pravila privatnosti")} ↗</button>
          </div>
          {hasClient ? (
            <div className="form-inline">
              <button className="btn primary" onClick={() => void connect("gmail", null)}>{goOn}</button>
              <button className="btn" onClick={() => setAdding(null)}>{t("Odustani")}</button>
            </div>
          ) : <GmailClient onConnect={(client) => void connect("gmail", null, client)} onCancel={() => setAdding(null)} />}
        </div>
      )}
      {waiting && waiting.id === null && (
        <div className="mail-block">
          <div className="mail-block-head">
            <Icon name="bills" />
            <div className="mail-block-name">
              <div>{waiting.provider === "gmail" ? "Gmail" : "Outlook.com"}</div>
              <div className="muted">{signingIn()}</div>
            </div>
            {!onMobile && <button className="btn" onClick={cancel}>{t("Odustani")}</button>}
          </div>
        </div>
      )}

      {/* By address too: after a disconnect another account can take the same place. */}
      {gmail?.map((a) => <GmailSettings key={`${a.id} ${a.email}`} {...block("gmail", a)} />)}
      {outlook?.map((a) => <OutlookSettings key={`${a.id} ${a.email}`} {...block("outlook", a)} />)}

      <div className="muted small-note">
        {t("Aplikacija samo čita odabrane oznake i mape; ništa ne šalje i ne mijenja.")}{" "}
        <button className="link" aria-expanded={more} onClick={() => setMore(!more)}>{more ? t("Manje") : t("Više")}</button>
        {more && (
          <p>
            {t("PDF-ovi koji nisu računi brišu se s uređaja čim se pročitaju. Ako je uključena sinkronizacija, PDF-ovi računa kopiraju se i u tvoju mapu za sinkronizaciju. Pregled i plaćanje su na ekranu Pristigli računi. Upute korak po korak su na GitHubu: README.md, odjeljak „Guides”.")}
          </p>
        )}
      </div>
    </div>
  );
}

/** The user's own Google OAuth client, asked for only in builds without one (docs/development.md, Google setup). */
function GmailClient({ onConnect, onCancel }: { onConnect: (client: { id: string; secret: string }) => void; onCancel: () => void }) {
  const [id, setId] = useState("");
  const [secret, setSecret] = useState("");
  return (
    <>
      <div className="settings-row">
        <label className="settings-label" htmlFor="gmail-client-id">{t("Client ID")}</label>
        <input id="gmail-client-id" className="cell path-input" value={id} autoComplete="off" spellCheck={false} autoFocus
          placeholder="…apps.googleusercontent.com" onChange={(e) => setId(e.target.value)} />
      </div>
      <div className="settings-row">
        <label className="settings-label" htmlFor="gmail-client-secret">{t("Client secret")}</label>
        <input id="gmail-client-secret" className="cell path-input" type="password" value={secret} autoComplete="off"
          onChange={(e) => setSecret(e.target.value)} />
      </div>
      <div className="form-inline">
        <button className="btn primary" disabled={!id.trim() || !secret.trim()} onClick={() => onConnect({ id, secret })}>
          {t("Nastavi u pregledniku")}
        </button>
        <button className="btn" onClick={onCancel}>{t("Odustani")}</button>
      </div>
    </>
  );
}

/**
 * The header with the scan of all mailboxes and its result; `ready`: there is something to scan.
 * The bills themselves are listed, linked and paid on the "Pristigli računi" screen (views/Bills.tsx).
 */
function BillScan({ db, dbPath, ready, children }: { db: Db; dbPath: string; ready: boolean; children: React.ReactNode }) {
  const [last, setLast] = useState<string | null>(null);
  const [stored, setStored] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runs, setRuns] = useState<MailRun[]>([]);
  const [version, setVersion] = useState(0);
  const timeFmt = new Intl.DateTimeFormat(textLocale(), { dateStyle: "medium", timeStyle: "short" });

  useEffect(() => {
    let live = true;
    void (async () => {
      const [lastScan, bills] = await Promise.all([lastMailScan(db), listInboxBills(db)]);
      if (!live) return;
      setLast(lastScan);
      setStored(bills.length);
    })().catch((e) => live && setError(tError(e)));
    return () => {
      live = false;
    };
  }, [db, version]);

  const run = async (days?: number) => {
    setBusy(true);
    setError(null);
    try {
      setRuns(await scanAllMail(db, dbPath, { days }));
    } catch (e) {
      setError(tError(e));
    } finally {
      setBusy(false);
      setVersion((v) => v + 1);
    }
  };

  const done = runs.flatMap((r) => (r.summary ? [r.summary] : []));
  const sum = (count: (s: (typeof done)[number]) => number) => done.reduce((n, s) => n + count(s), 0);
  const [found, linked, paid, notBills] = [
    sum((s) => s.bills.length), sum((s) => s.bills.filter((b) => b.status === "linked").length + s.linked), sum((s) => s.paid), sum((s) => s.notBills),
  ];
  const state = [
    stored > 0 && tn(stored, "spremljen račun", "spremljena računa", "spremljenih računa"),
    last && t("zadnja provjera {time}", { time: timeFmt.format(new Date(last)) }),
  ].filter(Boolean).join(" · ");
  return (
    <>
      <div className="mail-head">
        <div className="mail-head-title">
          <h2>{t("Računi iz pošte")}</h2>
          {state && <div className="muted">{state}</div>}
        </div>
        {children}
        {ready && (
          <>
            <button className="btn primary" disabled={busy} onClick={() => void run()}>{busy ? t("Čitam račune…") : t("Provjeri sada")}</button>
            {last && <RowMenu items={[{ label: t("Pregledaj ponovno zadnjih 6 mjeseci"), onClick: () => void run(FIRST_SCAN_DAYS), disabled: busy }]} />}
          </>
        )}
      </div>
      {(error || runs.length > 0) && (
        <div className="mail-scan">
          {error && <div className="form-error">{error}</div>}
          {runs.map((r) => r.error !== undefined && <div key={r.source.id} className="form-error">{aboutRun(runs, r, tError(r.error))}</div>)}
          {done.length > 0 && (
            <div>
              {found
                ? t("Novih računa: {n} (povezano sa stavkama: {linked})", { n: found, linked })
                : t("Nema novih računa.")}
              {paid > 0 && ` ${t("Već plaćeno: {n}.", { n: paid })}`}
              {" "}
              <span className="muted">
                {tn(sum((s) => s.messages), "pregledan mail", "pregledana maila", "pregledanih mailova")}
                {notBills > 0 && ` · ${tn(notBills, "PDF bez uplatnice", "PDF-a bez uplatnice", "PDF-ova bez uplatnice")}`}
              </span>
            </div>
          )}
          {runs.map((r) => !!r.summary?.missingFolders.length && (
            <div key={r.source.id} className="amt neg">{aboutRun(runs, r, r.source.missing(r.summary.missingFolders.join(", ")))}</div>
          ))}
          {done.some((s) => s.truncated) && <div className="muted">{t("Ima još mailova; pokreni provjeru ponovno.")}</div>}
          {done.flatMap((s) => s.failed).map((f, i) => (
            <div key={i} className="amt neg">{t("Ne mogu pročitati {file}: {error}", { file: f.file, error: tError(f.error) })}</div>
          ))}
        </div>
      )}
    </>
  );
}
