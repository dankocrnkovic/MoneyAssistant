import { useEffect, useState } from "react";
import { clearSyncConflicts, getSyncStatus, listDevices, type Db, type ReplicaInfo, type SyncStatus } from "@money/db";
import { t, tError, textLocale } from "../i18n/index.ts";
import { onAndroid, pickFolder, pickNewDbFile, protectionOf } from "../db.ts";
import { acceptRemoval, keepHere, takeFolderPassword } from "../protection.ts";
import { AskPassword } from "./PasswordDialogs.tsx";
import {
  databaseFromSnapshot, defaultSyncFolder, isOneDrive, makeSyncFolder, isSyncing, isSyncingFiles, joinOneDrive, lastFilesRun, lastSyncRun, oneDriveAccount, oneDriveSignIn, oneDriveSignOut,
  onSyncStatus, setSyncFolder, storeFor, syncFolder, syncNow, type SyncRun,
} from "../sync.ts";

interface Props {
  db: Db;
  dbPath: string;
  onSwitchDb: (path: string) => void;
  /** The folder was set or removed: the app starts or stops syncing. */
  onChanged: () => void;
}

/**
 * Settings card: the sync folder of this database, its status, and joining from another computer.
 * On Android the folder is Apps/Money Assistant in OneDrive, reached after signing in to Microsoft;
 * the phone joins with a new database made from the folder's newest snapshot.
 */
export function SyncSettings({ db, dbPath, onSwitchDb, onChanged }: Props) {
  const [dir, setDir] = useState(() => syncFolder(dbPath));
  const [run, setRun] = useState<SyncRun | null>(() => lastSyncRun(dbPath));
  const [busy, setBusy] = useState(() => isSyncing(dbPath));
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [devices, setDevices] = useState<ReplicaInfo[]>([]);
  /** Bill files, sent and fetched after the database. */
  const [files, setFiles] = useState(() => lastFilesRun(dbPath));
  const [filesBusy, setFilesBusy] = useState(() => isSyncingFiles(dbPath));
  /** Waiting for a password: of the folder this database syncs with, or to join (then what to do with it). */
  const [asking, setAsking] = useState<{ join: ((password: string) => Promise<string>) | null } | null>(null);
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  /** Desktop: Apps/Money Assistant in this computer's OneDrive, when OneDrive is set up. */
  const [oneDriveDir, setOneDriveDir] = useState<string | null>(null);
  /** Android: the Microsoft account (undefined while it is being read). */
  const [account, setAccount] = useState<string | null | undefined>(onAndroid ? undefined : null);
  const timeFmt = new Intl.DateTimeFormat(textLocale(), { dateStyle: "medium", timeStyle: "short" });

  useEffect(() => onSyncStatus((r, b) => {
    setRun(r);
    setBusy(b);
    setFiles(lastFilesRun(dbPath));
    setFilesBusy(isSyncingFiles(dbPath));
  }), [dbPath]);

  useEffect(() => {
    if (onAndroid) void oneDriveAccount().then(setAccount, () => setAccount(null));
    else void defaultSyncFolder().then(setOneDriveDir, () => setOneDriveDir(null));
  }, []);

  useEffect(() => {
    if (busy) return;
    void getSyncStatus(db).then(setStatus, () => setStatus(null));
    if (!dir || !status?.replicaId) return;
    void listDevices(storeFor(dir), status.replicaId, protectionOf(dbPath)?.syncKey).then(setDevices, () => setDevices([]));
    // status.replicaId: the replica changes when this database becomes a new copy.
  }, [db, dir, busy, status?.replicaId]);

  /** Turns sync on in `folder`, or in a folder the user picks. */
  const turnOn = async (folder?: string) => {
    setError(null);
    const picked = folder ?? (await pickFolder());
    if (!picked) return;
    if (folder) {
      try {
        await makeSyncFolder(folder);
      } catch (e) {
        setError(tError(e));
        return;
      }
    }
    setSyncFolder(dbPath, picked);
    setDir(picked);
    onChanged();
  };

  const turnOff = () => {
    setSyncFolder(dbPath, null);
    setDir(null);
    onChanged();
  };

  const join = async (from?: string) => {
    setError(null);
    let make: (password?: string) => Promise<string> = joinOneDrive;
    if (!onAndroid) {
      const folder = from ?? (await pickFolder());
      if (!folder) return;
      const target = await pickNewDbFile();
      if (!target) return;
      make = (password) => databaseFromSnapshot(folder, target, password);
    }
    setJoining(true);
    try {
      onSwitchDb(await make());
    } catch (e) {
      if ((e as { code?: string }).code === "password-needed") setAsking({ join: make });
      else setError(tError(e));
    } finally {
      setJoining(false);
    }
  };

  /** Another device removed the password: here too, or the folder is protected again. */
  const afterRemoval = async (accept: boolean) => {
    setError(null);
    setChanging(true);
    try {
      await (accept ? acceptRemoval(db, dbPath) : keepHere(db, dbPath));
    } catch (e) {
      setError(tError(e));
    } finally {
      setChanging(false);
    }
  };

  const signIn = async () => {
    setError(null);
    try {
      setAccount(await oneDriveSignIn());
    } catch (e) {
      setError(tError(e));
    }
  };

  const signOut = async () => {
    setError(null);
    try {
      await oneDriveSignOut();
      setAccount(null);
      if (dir) turnOff();
    } catch (e) {
      setError(tError(e));
    }
  };

  const behind = (run?.imported?.behind.length ?? 0) > 0;
  const lastDevice = (d: ReplicaInfo) => t("{name}, zadnje javljanje {time}", { name: d.name, time: timeFmt.format(new Date(d.updated)) });

  return (
    <div className="card">
      <h2>{t("Sinkronizacija s drugim uređajima")}</h2>
      {error && <div className="form-error">{error}</div>}
      {dir ? (
        <>
          <div className="settings-row">
            <span className="settings-label">{t("Mapa")}</span>
            {isOneDrive(dir)
              ? <span>{t("OneDrive: Apps/Money Assistant")}{account ? <span className="muted"> · {account}</span> : null}</span>
              : <code className="path-box" title={dir}>{dir}</code>}
          </div>
          <div className="settings-row">
            <span className="settings-label">{t("Stanje")}</span>
            <span>
              {busy ? t("Sinkroniziram…")
                : run?.code === "password-needed" || run?.code === "password-removed" ? <span className="amt neg">{t("Zaustavljeno")}</span>
                : run?.error ? <span className="amt neg">{tError(run.error)}</span>
                : run ? t("Sinkronizirano {time}", { time: timeFmt.format(new Date(run.at)) })
                : t("Još nije sinkronizirano")}
              {status && status.pending > 0 && !busy && (
                <span className="muted"> · {t("promjena za slanje: {n}", { n: status.pending })}</span>
              )}
            </span>
          </div>
          {(filesBusy || files) && (
            <div className="settings-row">
              <span className="settings-label">{t("Računi")}</span>
              <span>
                {filesBusy ? t("Šaljem i preuzimam datoteke računa…")
                  : files!.failed > 0 ? <span className="amt neg">{t("Nije preneseno datoteka: {n}. Pokušat će se ponovno.", { n: files!.failed })}</span>
                  : files!.missing > 0 ? t("Na drugim uređajima čeka slanje datoteka: {n}", { n: files!.missing })
                  : t("Sve datoteke računa su u mapi")}
              </span>
            </div>
          )}
          {!busy && run?.code === "password-needed" && (
            <div className="sync-password">
              <p>{t("Na drugom uređaju postavljena je nova lozinka. Upiši je ovdje da se sinkronizacija nastavi; njome će se zaštititi i baza na ovom uređaju.")}</p>
              <button className="btn primary" onClick={() => setAsking({ join: null })}>{t("Upiši lozinku…")}</button>
            </div>
          )}
          {!busy && run?.code === "password-removed" && (
            <div className="sync-password">
              <p>{t("Na drugom uređaju uklonjena je lozinka i mapa više nije šifrirana. Ako to nije tvoja promjena, zadrži lozinku.")}</p>
              <div className="form-inline">
                <button className="btn primary" disabled={changing} onClick={() => void afterRemoval(false)}>{t("Zadrži lozinku")}</button>
                <button className="btn" disabled={changing} onClick={() => void afterRemoval(true)}>{t("Ukloni i ovdje")}</button>
              </div>
            </div>
          )}
          {behind && (
            <p className="form-error">
              {t("Ovaj uređaj dugo nije bio sinkroniziran i u mapi više nema svih promjena. Napravi novu bazu iz mape (gumb dolje); promjene s ovog uređaja već su poslane.")}
            </p>
          )}
          {run?.imported?.newerSchema && (
            <p className="form-error">{t("Drugi uređaj ima noviju verziju aplikacije. Ažuriraj aplikaciju da primiš njegove promjene.")}</p>
          )}
          <div className="settings-row top">
            <span className="settings-label">{t("Drugi uređaji")}</span>
            <div className="recent-list">
              {devices.length
                ? devices.map((d) => <span key={d.replica}>{lastDevice(d)}</span>)
                : <span className="muted">{onAndroid ? t("Još nijedan.") : t("Još nijedan. Na drugom računalu: Nova baza iz mape…")}</span>}
            </div>
          </div>
          {status && status.conflicts > 0 && (
            <div className="settings-row">
              <span className="settings-label">{t("Sukobi")}</span>
              <span>
                {t("{n} izmjena nije primijenjeno jer je ovdje postojala novija.", { n: status.conflicts })}{" "}
                <button className="link" onClick={() => void clearSyncConflicts(db).then(() => getSyncStatus(db)).then(setStatus)}>
                  {t("Očisti popis")}
                </button>
              </span>
            </div>
          )}
          <div className="settings-row">
            <span className="settings-label" />
            <div className="form-inline">
              <button className="btn" disabled={busy} onClick={() => void syncNow(db, dbPath)}>{t("Sinkroniziraj sada")}</button>
              <button className="btn" onClick={turnOff}>{t("Isključi")}</button>
              {onAndroid && account && <button className="btn" onClick={() => void signOut()}>{t("Odjavi se iz OneDrivea")}</button>}
              {(behind || run?.code === "other-group") && (
                <button className="btn" disabled={joining} onClick={() => void join()}>
                  {onAndroid ? t("Nova baza iz OneDrivea") : t("Nova baza iz mape…")}
                </button>
              )}
            </div>
          </div>
        </>
      ) : onAndroid ? (
        <>
          <div className="settings-row">
            <span className="settings-label">{t("OneDrive")}</span>
            <span>{account === undefined ? "…" : account ?? <span className="muted">{t("Nisi prijavljen.")}</span>}</span>
          </div>
          <div className="settings-row">
            <span className="settings-label" />
            <div className="form-inline">
              {!account && account !== undefined && <button className="btn" onClick={() => void signIn()}>{t("Prijavi se u OneDrive")}</button>}
              <button className="btn primary" disabled={joining} onClick={() => void join()}>
                {joining ? t("Preuzimam…") : t("Nova baza iz OneDrivea")}
              </button>
              {account && <button className="btn" onClick={() => void signOut()}>{t("Odjavi se iz OneDrivea")}</button>}
            </div>
          </div>
        </>
      ) : (
        <div className="settings-row">
          <span className="settings-label" />
          {/* The folder the phone reaches is Apps/Money Assistant in OneDrive: offered first. */}
          {oneDriveDir ? (
            <div className="form-inline">
              <button className="btn primary" title={oneDriveDir} onClick={() => void turnOn(oneDriveDir)}>{t("Uključi u OneDriveu")}</button>
              <button className="btn" disabled={joining} title={oneDriveDir} onClick={() => void join(oneDriveDir)}>
                {joining ? t("Preuzimam…") : t("Nova baza iz OneDrivea…")}
              </button>
              <button className="link" onClick={() => void turnOn()}>{t("Druga mapa…")}</button>
            </div>
          ) : (
            <div className="form-inline">
              <button className="btn" onClick={() => void turnOn()}>{t("Uključi: odaberi mapu…")}</button>
              <button className="btn" disabled={joining} onClick={() => void join()}>
                {joining ? t("Preuzimam…") : t("Nova baza iz mape…")}
              </button>
            </div>
          )}
        </div>
      )}
      <p className="muted small-note">
        {onAndroid
          ? t("Mobitel radi sa svojom kopijom baze, a kroz mapu Apps/Money Assistant u tvom OneDriveu putuju samo promjene. Na računalu uključi sinkronizaciju u toj mapi, a ovdje odaberi Nova baza iz OneDrivea: mobitel preuzme bazu s računala i dalje se sinkronizira. Podaci idu samo u tvoj OneDrive.")
          : t("Svaki uređaj ima svoju bazu, a kroz mapu Apps\\Money Assistant u tvom OneDriveu putuju samo promjene; istu mapu koristi i mobitel. Bazu ne drži u toj mapi. Drugo računalo počinje s Nova baza iz OneDrivea… Podaci idu samo u tvoj OneDrive.")}{" "}
        {t("Tim putem idu i spremljeni računi (PDF-ovi i fotografije), pa se otvaraju na svim uređajima.")}
      </p>
      {asking && (
        <AskPassword title={t("Lozinka baze")} onClose={() => setAsking(null)} confirmLabel={asking.join ? t("Preuzmi bazu") : t("Potvrdi")}
          busyLabel={asking.join ? t("Preuzimam…") : t("Šifriram…")}
          message={asking.join ? t("Baza u ovoj mapi zaštićena je lozinkom. Upiši lozinku postavljenu na drugom uređaju.")
            : t("Upiši lozinku postavljenu na drugom uređaju.")}
          onSubmit={async (p) => {
            if (asking.join) onSwitchDb(await asking.join(p));
            else await takeFolderPassword(db, dbPath, p);
            setAsking(null);
          }} />
      )}
    </div>
  );
}
