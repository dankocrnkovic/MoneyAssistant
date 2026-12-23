import { useCallback, useEffect, useState } from "react";
import { clearSyncConflicts, getSyncStatus, listDevices, type Db, type ReplicaInfo, type SyncStatus } from "@money/db";
import { t, tError, textLocale } from "../i18n/index.ts";
import { onAndroid, pickFolder, pickNewDbFile, protectionOf } from "../db.ts";
import { acceptRemoval, keepHere, takeFolderPassword } from "../protection.ts";
import { AskPassword } from "./PasswordDialogs.tsx";
import {
  cancelOneDriveSignIn, connectOneDriveDirectly, databaseFromOneDrive, databaseFromSnapshot, isOneDrive, isSyncing, isSyncingFiles, lastFilesRun,
  lastSyncRun, needsSignIn, ONEDRIVE, oneDriveAccount, oneDriveFolderOnDisk, oneDriveSignIn, oneDriveSignOut, oneDriveState, onSyncStatus,
  renewOneDriveSignIn, setSyncFolder, storeFor, syncFolder, syncNow, type SyncRun,
} from "../sync.ts";

interface Props {
  db: Db;
  dbPath: string;
  onSwitchDb: (path: string) => void;
  /** The folder was set or removed: the app starts or stops syncing. */
  onChanged: () => void;
}

const samePath = (a: string, b: string) => {
  const plain = (p: string) => p.replace(/[\\/]+/g, "/").replace(/\/$/, "").toLowerCase();
  return plain(a) === plain(b);
};

/**
 * Settings card: sync of this database, its status, and joining from another device. The folder is
 * Apps/Money Assistant in OneDrive, reached after signing in to Microsoft, so there is nothing to
 * choose; another device joins with a new database made from the folder's newest snapshot. A
 * computer can use a folder on disk instead (under Advanced).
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
  const [asking, setAsking] = useState<{ join: ((password: string) => Promise<string | null>) | null } | null>(null);
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  /** Waiting for Microsoft's page (on a computer in the browser, where it can be closed). */
  const [signingIn, setSigningIn] = useState(false);
  /** Desktop: Apps/Money Assistant in the OneDrive program's folder, when it is set up. */
  const [onDisk, setOnDisk] = useState<string | null>(null);
  /** The Microsoft account (undefined while it is being read). */
  const [account, setAccount] = useState<string | null | undefined>(undefined);
  /** What that account's OneDrive holds (null while it is being looked up, or it failed). */
  const [cloud, setCloud] = useState<"empty" | "same" | "other" | null>(null);
  const timeFmt = new Intl.DateTimeFormat(textLocale(), { dateStyle: "medium", timeStyle: "short" });

  useEffect(() => onSyncStatus((r, b) => {
    setRun(r);
    setBusy(b);
    setFiles(lastFilesRun(dbPath));
    setFilesBusy(isSyncingFiles(dbPath));
  }), [dbPath]);

  useEffect(() => {
    void oneDriveAccount().then(setAccount, () => setAccount(null));
    if (!onAndroid) void oneDriveFolderOnDisk().then(setOnDisk, () => setOnDisk(null));
  }, []);

  const lookUp = useCallback(() => {
    setError(null);
    return oneDriveState(db).then(setCloud, (e) => setError(tError(e)));
  }, [db]);
  useEffect(() => {
    setCloud(null);
    if (account && !dir) void lookUp();
  }, [account, dir, lookUp]);

  useEffect(() => {
    if (busy) return;
    void getSyncStatus(db).then(setStatus, () => setStatus(null));
    if (!dir || !status?.replicaId) return;
    void listDevices(storeFor(dir), status.replicaId, protectionOf(dbPath)?.syncKey).then(setDevices, () => setDevices([]));
    // status.replicaId: the replica changes when this database becomes a new copy.
  }, [db, dir, busy, status?.replicaId]);

  const use = (folder: string) => {
    setSyncFolder(dbPath, folder);
    setDir(folder);
    onChanged();
  };

  /** Turns sync on in a folder on disk that the user picks. */
  const pickSyncFolder = async () => {
    setError(null);
    const picked = await pickFolder();
    if (picked) use(picked);
  };

  const turnOff = () => {
    setSyncFolder(dbPath, null);
    setDir(null);
    onChanged();
  };

  /** A new database from the one in OneDrive, or in a folder on disk that the user picks. */
  const join = async (oneDrive: boolean) => {
    setError(null);
    let make: (password?: string) => Promise<string | null> = databaseFromOneDrive;
    if (!oneDrive) {
      const folder = await pickFolder();
      if (!folder) return;
      const target = await pickNewDbFile();
      if (!target) return;
      make = (password) => databaseFromSnapshot(folder, target, password);
    }
    setJoining(true);
    try {
      const path = await make();
      if (path) onSwitchDb(path);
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

  /** Runs a sign-in, then `done`. */
  const signInWith = async (action: () => Promise<string>, done?: () => void) => {
    setError(null);
    setSigningIn(true);
    try {
      setAccount(await action());
      done?.();
    } catch (e) {
      setError(tError(e));
      setAccount(await oneDriveAccount().catch(() => null));
    } finally {
      setSigningIn(false);
    }
  };

  const signOut = async () => {
    setError(null);
    try {
      await oneDriveSignOut();
      setAccount(null);
      if (dir && isOneDrive(dir)) turnOff();
    } catch (e) {
      setError(tError(e));
    }
  };

  const behind = run?.behind ?? false;
  const mustSignIn = !busy && needsSignIn(run);
  const lastDevice = (d: ReplicaInfo) => t("{name}, zadnje javljanje {time}", { name: d.name, time: timeFmt.format(new Date(d.updated)) });

  /** While the browser shows Microsoft's page; Android has its own page over the app. */
  const waiting = (
    <div className="form-inline">
      <span className="muted">{onAndroid ? t("Prijavljujem…") : t("Dovrši prijavu u pregledniku…")}</span>
      {!onAndroid && <button className="btn" onClick={() => void cancelOneDriveSignIn()}>{t("Odustani")}</button>}
    </div>
  );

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
          {(mustSignIn || (signingIn && isOneDrive(dir))) && (
            <div className="settings-row">
              <span className="settings-label" />
              {signingIn ? waiting : (
                <button className="btn primary" onClick={() => void signInWith(() => renewOneDriveSignIn(account ?? null), () => void syncNow(db, dbPath))}>
                  {t("Ponovno se prijavi")}
                </button>
              )}
            </div>
          )}
          {!isOneDrive(dir) && onDisk && samePath(dir, onDisk) && (
            <div className="sync-password">
              <p>{t("Ova se mapa može sinkronizirati i izravno, uz prijavu u Microsoft. Tada program OneDrive na ovom računalu više nije potreban, a promjene ne čekaju na njega.")}</p>
              {signingIn ? waiting : (
                <button className="btn primary" disabled={busy} onClick={() => void signInWith(() => connectOneDriveDirectly(db, dbPath, dir), () => use(ONEDRIVE))}>
                  {t("Poveži izravno s OneDriveom")}
                </button>
              )}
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
                : <span className="muted">{t("Još nijedan.")}</span>}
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
              {isOneDrive(dir) && account && <button className="btn" onClick={() => void signOut()}>{t("Odjavi se iz OneDrivea")}</button>}
              {(behind || run?.code === "other-group") && (
                <button className="btn" disabled={joining} onClick={() => void join(isOneDrive(dir))}>
                  {joining ? t("Preuzimam…") : isOneDrive(dir) ? t("Nova baza iz OneDrivea") : t("Nova baza iz mape…")}
                </button>
              )}
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="settings-row">
            <span className="settings-label">{t("OneDrive")}</span>
            <span>{account === undefined ? "…" : account ?? <span className="muted">{t("Nisi prijavljen.")}</span>}</span>
          </div>
          {account && !cloud && !error && (
            <div className="settings-row"><span className="settings-label" /><span className="muted">{t("Provjeravam što je u OneDriveu…")}</span></div>
          )}
          {account && cloud && (
            <div className="settings-row">
              <span className="settings-label" />
              <span>
                {cloud === "empty"
                  ? onAndroid ? t("U ovom OneDriveu još nema baze. Uključi sinkronizaciju prvo na računalu, istim računom.") : t("U ovom OneDriveu još nema baze. Uključi sinkronizaciju da se pošalje ova.")
                  : cloud === "same" ? t("Ova je baza već u OneDriveu.")
                  : t("U OneDriveu je baza s drugog uređaja. Preuzmi je kao novu bazu; ova ostaje kakva jest.")}
              </span>
            </div>
          )}
          <div className="settings-row">
            <span className="settings-label" />
            {signingIn ? waiting : (
              <div className="form-inline">
                {account === null && <button className="btn primary" onClick={() => void signInWith(() => oneDriveSignIn())}>{t("Prijavi se u OneDrive")}</button>}
                {account && !cloud && error && <button className="btn" onClick={() => void lookUp()}>{t("Pokušaj ponovno")}</button>}
                {account && !cloud && error && (
                  <button className="btn" onClick={() => void signInWith(() => renewOneDriveSignIn(null), () => void lookUp())}>{t("Ponovno se prijavi")}</button>
                )}
                {account && (cloud === "same" || (cloud === "empty" && !onAndroid)) && (
                  <button className="btn primary" disabled={joining} onClick={() => use(ONEDRIVE)}>{t("Uključi sinkronizaciju")}</button>
                )}
                {account && (cloud === "same" || cloud === "other") && (
                  <button className={cloud === "other" ? "btn primary" : "btn"} disabled={joining} onClick={() => void join(true)}>
                    {joining ? t("Preuzimam…") : t("Nova baza iz OneDrivea")}
                  </button>
                )}
                {account && <button className="btn" disabled={joining} onClick={() => void signOut()}>{t("Odjavi se iz OneDrivea")}</button>}
              </div>
            )}
          </div>
          {!onAndroid && (
            <details className="sync-advanced">
              <summary>{t("Napredno: bez prijave, kroz mapu na disku")}</summary>
              <p className="muted small-note">
                {t("Za mapu koju sinkronizira neki drugi program (Dropbox, Google Drive, NAS). Mobitel takvu mapu ne može koristiti. Bazu ne drži u toj mapi.")}
              </p>
              <div className="form-inline">
                <button className="btn" onClick={() => void pickSyncFolder()}>{t("Uključi: odaberi mapu…")}</button>
                <button className="btn" disabled={joining} onClick={() => void join(false)}>{joining ? t("Preuzimam…") : t("Nova baza iz mape…")}</button>
              </div>
            </details>
          )}
        </>
      )}
      <p className="muted small-note">
        {dir && !isOneDrive(dir)
          ? t("Svaki uređaj ima svoju bazu, a kroz ovu mapu putuju samo promjene. Bazu ne drži u njoj.")
          : t("Svaki uređaj ima svoju bazu, a kroz mapu Apps/Money Assistant u tvom OneDriveu putuju samo promjene. Na svakom se uređaju prijavi istim Microsoftovim računom. Podaci idu samo u tvoj OneDrive.")}{" "}
        {t("Tim putem idu i spremljeni računi (PDF-ovi i fotografije), pa se otvaraju na svim uređajima.")}
      </p>
      {asking && (
        <AskPassword title={t("Lozinka baze")} onClose={() => setAsking(null)} confirmLabel={asking.join ? t("Preuzmi bazu") : t("Potvrdi")}
          busyLabel={asking.join ? t("Preuzimam…") : t("Šifriram…")}
          message={asking.join ? t("Baza u ovoj mapi zaštićena je lozinkom. Upiši lozinku postavljenu na drugom uređaju.")
            : t("Upiši lozinku postavljenu na drugom uređaju.")}
          onSubmit={async (p) => {
            if (asking.join) {
              const path = await asking.join(p);
              if (path) onSwitchDb(path);
            } else await takeFolderPassword(db, dbPath, p);
            setAsking(null);
          }} />
      )}
    </div>
  );
}
