import { useState, type ReactNode } from "react";
import type { Db } from "@money/db";
import { getLang, LANGUAGES, setLang, t, tError, textLocale } from "../i18n/index.ts";
import { dbLabel, inTauri, onIos, onMobile, pickDbFile, pickFolder, pickNewDbFile } from "../db.ts";
import { Modal } from "../components/Modal.tsx";
import { MnyImport } from "../components/MnyImport.tsx";
import { MailSettings } from "../components/MailSettings.tsx";
import { UpdateSettings } from "../components/UpdateSettings.tsx";
import { ProtectionSettings } from "../components/ProtectionSettings.tsx";
import { SyncSettings } from "../components/SyncSettings.tsx";
import { AiSettings } from "../components/AiSettings.tsx";
import { SettingsNav, useSections } from "../components/SettingsNav.tsx";
import { aiAvailable } from "../ai.ts";
import { syncNow } from "../sync.ts";
import { AboutSettings } from "../components/AboutSettings.tsx";
import { setPrivateMode } from "../privacy.ts";
import { setTheme, type Theme } from "../theme.ts";
import { isMac } from "../platform.ts";
import { backupDatabase, lastBackup, loadSettings, saveSettings, type BackupResult } from "../settings.ts";

interface Props {
  db: Db;
  dbPath: string;
  /** Opens another database file (created when it does not exist yet). */
  onSwitchDb: (path: string) => void;
  /** The sync folder was set or removed. */
  onSyncChanged: () => void;
}

interface Section {
  id: string;
  /** Its name in the section menu. */
  label: string;
  content: ReactNode;
}

/** Settings of this installation: language, theme, which database is open, backups on close. */
export function Settings({ db, dbPath, onSwitchDb, onSyncChanged }: Props) {
  const [settings, setSettings] = useState(loadSettings);
  const [dirText, setDirText] = useState(settings.backupDir ?? "");
  const [keepText, setKeepText] = useState(String(settings.backupKeep));
  const [backup, setBackup] = useState<BackupResult | null>(lastBackup);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const update = (patch: Parameters<typeof saveSettings>[0]) => setSettings(saveSettings(patch));
  const timeFmt = new Intl.DateTimeFormat(textLocale(), { dateStyle: "medium", timeStyle: "short" });
  const recent = settings.recentDbs.filter((p) => p !== dbPath);

  const chooseDb = async (create: boolean) => {
    setError(null);
    try {
      const path = create ? await pickNewDbFile() : await pickDbFile();
      if (path) onSwitchDb(path);
    } catch (e) {
      setError(tError(e));
    }
  };

  const chooseFolder = async () => {
    const dir = await pickFolder();
    if (dir) {
      setDirText(dir);
      update({ backupDir: dir });
    }
  };

  const backupNow = async () => {
    if (!settings.backupDir) return setError(t("Odaberi mapu za kopije."));
    setBusy(true);
    setError(null);
    try {
      setBackup(await backupDatabase(db, dbPath, settings.backupDir, settings.backupKeep));
    } finally {
      setBusy(false);
    }
  };

  const all: (Section | false)[] = [
    {
      id: "language", label: t("Jezik"), content: (
        <div className="card">
          <h2>{t("Jezik sučelja")}</h2>
          <div className="settings-row">
            <div className="seg">
              {LANGUAGES.map((l) => (
                <button key={l.id} className={getLang() === l.id ? "on" : ""} onClick={() => setLang(l.id)}>{l.label}</button>
              ))}
            </div>
          </div>
          <p className="muted small-note">
            {t("Iznosi i datumi i dalje se pišu u obliku 1.234,56 i 19.12.2026., bez obzira na jezik.")}
          </p>
        </div>
      ),
    },
    {
      id: "appearance", label: t("Izgled"), content: (
        <div className="card">
          <h2>{t("Tema")}</h2>
          <div className="settings-row">
            <div className="seg">
              {([["system", t("Prema sustavu")], ["light", t("Svijetla")], ["dark", t("Tamna")]] as [Theme, string][]).map(([id, label]) => (
                <button key={id} className={settings.theme === id ? "on" : ""} aria-pressed={settings.theme === id}
                  onClick={() => { setTheme(id); setSettings(loadSettings()); }}>{label}</button>
              ))}
            </div>
          </div>
        </div>
      ),
    },
    {
      id: "privacy", label: t("Privatnost"), content: (
        <div className="card">
          <h2>{t("Privatnost")}</h2>
          <div className="settings-row">
            <span className="settings-label" />
            <label className="check settings-check">
              <input type="checkbox" checked={settings.privateMode}
                onChange={(e) => { setPrivateMode(e.target.checked); setSettings(loadSettings()); }} />
              {t("Privatni način: zamuti stanja računa, prihode i portfelj")}
            </label>
          </div>
          <p className="muted small-note">
            {t("Za demonstracije i snimke zaslona. Rashodi ostaju vidljivi. Vrijedi samo na ovom računalu.")}
          </p>
        </div>
      ),
    },
    {
      id: "database", label: t("Baza podataka"), content: (
        <div className="card">
          <h2>{t("Baza podataka")}</h2>
          <div className="settings-row">
            <span className="settings-label">{t("Otvorena baza")}</span>
            <code className="path-box" title={dbPath}>{dbLabel(dbPath)}</code>
          </div>
          {inTauri ? (
            <>
              {/* Android: one database in the app's folder; no file picker paths. */}
              {!onMobile && <div className="settings-row">
                <span className="settings-label" />
                <div className="form-inline">
                  <button className="btn" onClick={() => void chooseDb(false)}>{t("Otvori drugu bazu…")}</button>
                  <button className="btn" onClick={() => void chooseDb(true)}>{t("Nova prazna baza…")}</button>
                  <button className="btn" onClick={() => setImporting(true)}>{t("Uvoz iz Microsoft Money…")}</button>
                </div>
              </div>}
              {recent.length > 0 && (
                <div className="settings-row top">
                  <span className="settings-label">{t("Nedavno otvarane")}</span>
                  <div className="recent-list">
                    {recent.map((p) => (
                      <button key={p} className="link recent-db" title={p} onClick={() => onSwitchDb(p)}>{dbLabel(p)}</button>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            <p className="muted small-note">{t("U pregledniku (razvojni način) baza se zadaje pri pokretanju razvojnog poslužitelja.")}</p>
          )}
        </div>
      ),
    },
    inTauri && { id: "password", label: t("Zaštita lozinkom"), content: <ProtectionSettings db={db} dbPath={dbPath} /> },
    // Directly with a cloud; a computer can use a folder on disk instead.
    inTauri && { id: "sync", label: t("Sinkronizacija"), content: <SyncSettings db={db} dbPath={dbPath} onSwitchDb={onSwitchDb} onChanged={onSyncChanged} /> },
    !onMobile && {
      id: "backup", label: t("Sigurnosna kopija"), content: (
        <div className="card">
          <h2>{t("Sigurnosna kopija")}</h2>
          <div className="settings-row">
            <span className="settings-label" />
            <label className="check settings-check">
              <input type="checkbox" checked={settings.backupOnClose} onChange={(e) => update({ backupOnClose: e.target.checked })} />
              {t("Napravi kopiju baze pri zatvaranju aplikacije")}
            </label>
          </div>
          <div className="settings-row">
            <label className="settings-label" htmlFor="backup-dir">{t("Mapa za kopije")}</label>
            <div className="form-inline grow">
              <input id="backup-dir" className="cell path-input" value={dirText} placeholder={isMac ? t("npr. ~/Documents/Money Backup ili mapa na OneDriveu") : t("npr. D:\\Backup\\Money ili mapa na OneDriveu")}
                onChange={(e) => setDirText(e.target.value)}
                onBlur={() => update({ backupDir: dirText.trim() || null })} />
              {inTauri && <button className="btn" onClick={() => void chooseFolder()}>{t("Odaberi mapu…")}</button>}
            </div>
          </div>
          <div className="settings-row">
            <label className="settings-label" htmlFor="backup-keep">{t("Čuvaj")}</label>
            <div className="form-inline">
              <input id="backup-keep" className="cell num narrow" value={keepText} inputMode="numeric"
                onChange={(e) => setKeepText(e.target.value.replace(/\D/g, ""))}
                onBlur={() => {
                  const n = Math.min(Math.max(Number(keepText) || 1, 1), 999);
                  setKeepText(String(n));
                  update({ backupKeep: n });
                }} />
              <span className="muted">{t("zadnjih kopija (starije se brišu)")}</span>
            </div>
          </div>
          <div className="settings-row">
            <span className="settings-label" />
            <div className="form-inline">
              <button className="btn" onClick={() => void backupNow()} disabled={busy || !settings.backupDir}>
                {busy ? t("Spremam…") : t("Napravi kopiju sada")}
              </button>
              {backup && (backup.error
                ? <span className="amt neg">{t("Kopija nije uspjela: {error}", { error: backup.error })}</span>
                : <span className="muted">{t("Zadnja kopija: {time}", { time: timeFmt.format(new Date(backup.at)) })}
                  {backup.path && <code className="path-inline" title={backup.path}> {backup.path.split(/[\\/]/).pop()}</code>}</span>)}
            </div>
          </div>
          <p className="muted small-note">
            {t("Pri zatvaranju se kopija radi samo ako je bilo izmjena od zadnje; inače se ni stare ne brišu.")}{" "}
            {t("Kopija je cijela baza u jednoj datoteci (naziv-datum-vrijeme.db). Otvara se kao i svaka baza: Otvori drugu bazu…")}{" "}
            {t("Ako baza ima lozinku, imaju je i kopije. Spremljeni računi (mapa bills uz bazu) nisu u kopiji.")}
          </p>
        </div>
      ),
    },
    // Desktop only: sign-in to Gmail and Outlook.com.
    !onMobile && { id: "mail", label: t("Računi iz pošte"), content: <MailSettings db={db} dbPath={dbPath} /> },
    aiAvailable && { id: "ai", label: t("AI obrada računa"), content: <AiSettings dbPath={dbPath} onKeyChanged={() => void syncNow(db, dbPath)} /> },
    // iPhone and iPad: an app cannot update itself there.
    !onIos && {
      id: "updates", label: t("Ažuriranja"), content: (
        <UpdateSettings db={db} dbPath={dbPath} checkOnStart={settings.checkUpdates}
          onCheckOnStart={(on) => update({ checkUpdates: on })} />
      ),
    },
    { id: "about", label: t("O aplikaciji"), content: <AboutSettings /> },
  ];
  const sections = all.filter((s): s is Section => !!s);
  const nav = useSections(sections.map((s) => s.id));

  return (
    <section className="view settings-view">
      <header className="view-header">
        <div>
          <h1>{t("Postavke")}</h1>
          <div className="sub">{t("Vrijede za ovo računalo, ne spremaju se u bazu.")}</div>
        </div>
      </header>
      <div className="settings-body">
        <SettingsNav sections={sections} current={nav.current} onGo={nav.go} />
        <div className="scroll settings" ref={nav.listRef}>
          {error && <div className="form-error">{error}</div>}
          {sections.map((s) => <div key={s.id} className="settings-section" data-section={s.id}>{s.content}</div>)}
        </div>
      </div>
      {importing && (
        <Modal title={t("Uvoz iz Microsoft Money (.mny)")} onClose={() => setImporting(false)} width={620}>
          <MnyImport onOpen={(p) => { setImporting(false); onSwitchDb(p); }} onCancel={() => setImporting(false)} />
        </Modal>
      )}
    </section>
  );
}
