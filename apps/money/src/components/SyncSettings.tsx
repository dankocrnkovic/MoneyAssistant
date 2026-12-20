import { useEffect, useState } from "react";
import { clearSyncConflicts, getSyncStatus, type Db, type SyncStatus } from "@money/db";
import { t, tError, textLocale } from "../i18n/index.ts";
import { onAndroid, pickFolder, pickNewDbFile } from "../db.ts";
import {
  databaseFromSnapshot, defaultSyncFolder, isOneDrive, makeSyncFolder, isSyncing, joinOneDrive, lastSyncRun, oneDriveAccount, oneDriveSignIn, oneDriveSignOut,
  onSyncStatus, setSyncFolder, storeFor, syncFolder, syncNow, type SyncRun,
} from "../sync.ts";

interface Props {
  db: Db;
  dbPath: string;
  onSwitchDb: (path: string) => void;
  /** The folder was set or removed: the app starts or stops syncing. */
  onChanged: () => void;
}

interface Device { replica: string; name: string; updated: string }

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
  const [devices, setDevices] = useState<Device[]>([]);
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
  }), []);

  useEffect(() => {
    if (onAndroid) void oneDriveAccount().then(setAccount, () => setAccount(null));
    else void defaultSyncFolder().then(setOneDriveDir, () => setOneDriveDir(null));
  }, []);

  useEffect(() => {
    if (busy) return;
    void getSyncStatus(db).then(setStatus, () => setStatus(null));
    if (!dir || !status?.replicaId) return;
    const store = storeFor(dir);
    void (async () => {
      const found: Device[] = [];
      for (const r of await store.list("replicas")) {
        if (r === status.replicaId) continue;
        const text = await store.readText(`replicas/${r}/info.json`);
        if (text) found.push(JSON.parse(text) as Device);
      }
      setDevices(found.sort((a, b) => b.updated.localeCompare(a.updated)));
    })().catch(() => setDevices([]));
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
    if (onAndroid) {
      setJoining(true);
      try {
        onSwitchDb(await joinOneDrive());
      } catch (e) {
        setError(tError(e));
      } finally {
        setJoining(false);
      }
      return;
    }
    const folder = from ?? (await pickFolder());
    if (!folder) return;
    const target = await pickNewDbFile();
    if (!target) return;
    setJoining(true);
    try {
      onSwitchDb(await databaseFromSnapshot(folder, target));
    } catch (e) {
      setError(tError(e));
    } finally {
      setJoining(false);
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
  const lastDevice = (d: Device) => t("{name}, zadnje javljanje {time}", { name: d.name, time: timeFmt.format(new Date(d.updated)) });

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
                : run?.error ? <span className="amt neg">{tError(run.error)}</span>
                : run ? t("Sinkronizirano {time}", { time: timeFmt.format(new Date(run.at)) })
                : t("Još nije sinkronizirano")}
              {status && status.pending > 0 && !busy && (
                <span className="muted"> · {t("promjena za slanje: {n}", { n: status.pending })}</span>
              )}
            </span>
          </div>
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
              {(behind || run?.otherGroup) && (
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
          : t("Svaki uređaj ima svoju bazu, a kroz mapu Apps\\Money Assistant u tvom OneDriveu putuju samo promjene; istu mapu koristi i mobitel. Bazu ne drži u toj mapi. Drugo računalo počinje s Nova baza iz OneDrivea… Podaci idu samo u tvoj OneDrive.")}
      </p>
    </div>
  );
}
