import { useEffect, useState } from "react";
import { listInboxBills, type Db, type InboxBill } from "@money/db";
import { t, tc, tError, tn, textLocale } from "../i18n/index.ts";
import { FIRST_SCAN_DAYS, lastMailScan, scanAllMail, type MailRun } from "../bills/scan.ts";
import { mailAvailable } from "../mail.ts";
import { GmailSettings } from "./GmailSettings.tsx";
import { OutlookSettings } from "./OutlookSettings.tsx";
import "./MailSettings.css";

/**
 * Settings card for bills from mail: Gmail and Outlook.com, each with its own sign-in and choice of
 * labels or folders, and a scan of all that is connected (bills/scan.ts).
 */
export function MailSettings({ db, dbPath }: { db: Db; dbPath: string }) {
  const [gmail, setGmail] = useState(false);
  const [outlook, setOutlook] = useState(false);
  return (
    <div className="card">
      <h2>{t("Računi iz pošte")}</h2>
      {!mailAvailable ? (
        <p className="muted small-note">{t("Pošta je dostupna samo u desktop aplikaciji.")}</p>
      ) : (
        <>
          <GmailSettings onReady={setGmail} />
          <OutlookSettings onReady={setOutlook} />
          {(gmail || outlook) && <BillScan db={db} dbPath={dbPath} />}
          <p className="muted small-note">
            {t("Aplikacija samo čita poštu s ovim oznakama i u ovim mapama; ništa ne šalje i ne mijenja. PDF-ovi koji nisu računi brišu se s računala čim se pročitaju. Upute korak po korak su na GitHubu: README.md, odjeljak „Guides”.")}{" "}
            {t("Ako je uključena sinkronizacija, PDF-ovi računa kopiraju se i u tvoju mapu za sinkronizaciju.")}
          </p>
        </>
      )}
    </div>
  );
}

/**
 * "Provjeri račune sada" and "Pregledaj ponovno zadnjih 6 mjeseci" with the result of the scan;
 * the bills themselves are listed, linked and paid on the "Pristigli računi" screen (views/Bills.tsx).
 */
function BillScan({ db, dbPath }: { db: Db; dbPath: string }) {
  const [last, setLast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runs, setRuns] = useState<MailRun[]>([]);
  const [bills, setBills] = useState<InboxBill[] | null>(null);
  const [version, setVersion] = useState(0);
  const timeFmt = new Intl.DateTimeFormat(textLocale(), { dateStyle: "medium", timeStyle: "short" });

  useEffect(() => {
    let live = true;
    void (async () => {
      const [lastScan, stored] = await Promise.all([lastMailScan(db), listInboxBills(db)]);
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
  return (
    <>
      <div className="settings-row">
        <span className="settings-label">{tc("gmail", "Računi")}</span>
        <div className="form-inline">
          <button className="btn" disabled={busy} onClick={() => void run()}>
            {busy ? t("Čitam račune…") : t("Provjeri račune sada")}
          </button>
          {last && <span className="muted">{t("Zadnja provjera: {time}", { time: timeFmt.format(new Date(last)) })}</span>}
          {last && (
            <button className="link" disabled={busy} onClick={() => void run(FIRST_SCAN_DAYS)}
              title={t("Npr. nakon nove oznake ili filtra u pošti. Već spremljeni mailovi se preskaču.")}>
              {t("Pregledaj ponovno zadnjih 6 mjeseci")}
            </button>
          )}
        </div>
      </div>
      <div className="settings-row top">
        <span className="settings-label" />
        <div className="mail-scan">
          {error && <div className="form-error">{error}</div>}
          {runs.map((r) => r.error !== undefined && <div key={r.source.id} className="form-error">{tError(r.error)}</div>)}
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
            <div key={r.source.id} className="amt neg">{r.source.missing(r.summary.missingFolders.join(", "))}</div>
          ))}
          {done.some((s) => s.truncated) && <div className="muted">{t("Ima još mailova; pokreni provjeru ponovno.")}</div>}
          {done.flatMap((s) => s.failed).map((f, i) => (
            <div key={i} className="amt neg">{t("Ne mogu pročitati {file}: {error}", { file: f.file, error: tError(f.error) })}</div>
          ))}
          {bills && bills.length > 0 && (
            <div className="muted">{t("Spremljenih računa: {n}. Pregled i plaćanje su na ekranu Pristigli računi.", { n: bills.length })}</div>
          )}
        </div>
      </div>
    </>
  );
}
