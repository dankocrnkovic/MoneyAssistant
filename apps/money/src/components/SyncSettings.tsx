import { useCallback, useEffect, useState } from "react";
import { clearSyncConflicts, getSyncStatus, listDevices, removeDevice, type Db, type ReplicaInfo, type SyncStatus } from "@money/db";
import { t, tc, tError, textLocale } from "../i18n/index.ts";
import { onMobile, pickFolder, pickNewDbFile, protectionOf } from "../db.ts";
import { acceptRemoval, keepHere, restoreFolder, takeFolderPassword } from "../protection.ts";
import { AskPassword } from "./PasswordDialogs.tsx";
import { CloudStart, SigningIn } from "./CloudStart.tsx";
import { ConfirmDialog, rich } from "./Modal.tsx";
import {
  availableClouds, cloudAccount, cloudOf, CLOUDS, cloudSignOut, connectOneDriveDirectly, databaseFromCloud, databaseFromSnapshot, isSyncing,
  isSyncingFiles, lastFilesRun, lastSyncRun, needsSignIn, oneDriveFolderOnDisk, onSyncStatus, renewCloudSignIn, setSyncFolder, storeFor,
  syncFolder, syncNow, type Cloud, type SyncRun,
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
 * Settings card: sync of this database, its status, and joining from another device. The user
 * chooses a cloud and signs in (CloudStart.tsx); the folder there is always the same. Another
 * device joins with a new database made from the folder's newest snapshot. A computer can use a
 * folder on disk instead (under Advanced).
 */
export function SyncSettings({ db, dbPath, onSwitchDb, onChanged }: Props) {
  const [dir, setDir] = useState(() => syncFolder(dbPath));
  const [run, setRun] = useState<SyncRun | null>(() => lastSyncRun(dbPath));
  const [busy, setBusy] = useState(() => isSyncing(dbPath));
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [devices, setDevices] = useState<ReplicaInfo[]>([]);
  /** Waiting for a yes to take this device off the list. */
  const [removing, setRemoving] = useState<ReplicaInfo | null>(null);
  /** Bill files, sent and fetched after the database. */
  const [files, setFiles] = useState(() => lastFilesRun(dbPath));
  const [filesBusy, setFilesBusy] = useState(() => isSyncingFiles(dbPath));
  /** Waiting for a password: of the folder this database syncs with, or to join (then what to do with it). */
  const [asking, setAsking] = useState<{ join: ((password: string) => Promise<string | null>) | null } | null>(null);
  const [changing, setChanging] = useState(false);
  /** The folder is no longer protected, and the user chose what happens here: waiting for the password. */
  const [afterRemoval, setAfterRemoval] = useState<"keep" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  /** Waiting for the provider's page (on a computer in the browser, where it can be closed). */
  const [signingIn, setSigningIn] = useState(false);
  /** Desktop: Apps/Money Assistant in the OneDrive program's folder, when it is set up. */
  const [onDisk, setOnDisk] = useState<string | null>(null);
  /** The clouds to choose from, and the account of the one in use. */
  const [clouds, setClouds] = useState<Cloud[]>([]);
  const cloud = cloudOf(dir);
  /** The one it could move to. */
  const otherCloud = cloud && clouds.find((c) => c !== cloud);
  const [account, setAccount] = useState<string | null>(null);
  /** Sync is off: the clouds this device is signed in to. */
  const [signedIn, setSignedIn] = useState<Cloud[]>([]);
  const onAccount = useCallback((c: Cloud, name: string | null) => setSignedIn((all) => [...all.filter((x) => x !== c), ...(name ? [c] : [])]), []);
  const timeFmt = new Intl.DateTimeFormat(textLocale(), { dateStyle: "medium", timeStyle: "short" });

  useEffect(() => onSyncStatus((r, b) => {
    setRun(r);
    setBusy(b);
    setFiles(lastFilesRun(dbPath));
    setFilesBusy(isSyncingFiles(dbPath));
  }), [dbPath]);

  useEffect(() => {
    void availableClouds().then(setClouds);
    if (!onMobile) void oneDriveFolderOnDisk().then(setOnDisk, () => setOnDisk(null));
  }, []);
  useEffect(() => {
    setAccount(null);
    if (cloud) void cloudAccount(cloud).then(setAccount, () => setAccount(null));
  }, [cloud]);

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

  const removeFromList = async (d: ReplicaInfo) => {
    setRemoving(null);
    setError(null);
    if (!dir) return;
    try {
      await removeDevice(storeFor(dir), d.replica, protectionOf(dbPath)?.syncKey);
      setDevices((all) => all.filter((x) => x.replica !== d.replica));
    } catch (e) {
      setError(tError(e));
    }
  };

  const turnOff = () => {
    setSyncFolder(dbPath, null);
    setDir(null);
    onChanged();
  };

  /** A new database from the one in a cloud, or in a folder on disk that the user picks. */
  const join = async (from: Cloud | null) => {
    setError(null);
    let make = (password?: string): Promise<string | null> => databaseFromCloud(from!, password);
    if (!from) {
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

  /** The folder says it is readable, with no proof that the password was removed: it is protected again. */
  const restore = async () => {
    setError(null);
    setChanging(true);
    try {
      await restoreFolder(db, dbPath);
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
      if (cloud) setAccount(await cloudAccount(cloud).catch(() => null));
    } finally {
      setSigningIn(false);
    }
  };

  const signOut = async () => {
    setError(null);
    try {
      if (cloud) await cloudSignOut(cloud);
      turnOff();
    } catch (e) {
      setError(tError(e));
    }
  };

  const behind = run?.behind ?? false;
  const mustSignIn = !busy && needsSignIn(run);
  const lastDevice = (d: ReplicaInfo) => t("{name}, zadnje javljanje {time}", { name: d.name, time: timeFmt.format(new Date(d.updated)) });

  return (
    <div className="card">
      <h2>{t("Sinkronizacija s drugim uređajima")}</h2>
      {error && <div className="form-error">{error}</div>}
      {dir ? (
        <>
          <div className="settings-row">
            <span className="settings-label">{t("Mapa")}</span>
            {cloud
              ? <span>{dir.replace(`${cloud}:`, `${CLOUDS[cloud].name}: `)}{account ? <span className="muted"> · {account}</span> : null}</span>
              : <code className="path-box" title={dir}>{dir}</code>}
          </div>
          <div className="settings-row">
            <span className="settings-label">{t("Stanje")}</span>
            <span>
              {busy ? t("Sinkroniziram…")
                : run?.code === "password-needed" || run?.code === "password-removed" || run?.code === "folder-unprotected" ? <span className="amt neg">{t("Zaustavljeno")}</span>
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
              <span className="settings-label">{tc("gmail", "Računi")}</span>
              <span>
                {filesBusy ? t("Šaljem i preuzimam datoteke računa…")
                  : files!.failed > 0 ? <span className="amt neg">{t("Nije preneseno datoteka: {n}. Pokušat će se ponovno.", { n: files!.failed })}</span>
                  : files!.missing > 0 ? t("Na drugim uređajima čeka slanje datoteka: {n}", { n: files!.missing })
                  : t("Sve datoteke računa su u mapi")}
              </span>
            </div>
          )}
          {cloud && (mustSignIn || signingIn) && (
            <div className="settings-row">
              <span className="settings-label" />
              {signingIn ? <SigningIn cloud={cloud} /> : (
                <button className="btn primary" onClick={() => void signInWith(() => renewCloudSignIn(cloud, account), () => void syncNow(db, dbPath))}>
                  {t("Ponovno se prijavi")}
                </button>
              )}
            </div>
          )}
          {!cloud && onDisk && samePath(dir, onDisk) && (
            <div className="sync-password">
              <p>{t("Ova se mapa može sinkronizirati i izravno, uz prijavu u Microsoft. Tada program OneDrive na ovom računalu više nije potreban, a promjene ne čekaju na njega.")}</p>
              {signingIn ? <SigningIn cloud="onedrive" /> : (
                <button className="btn primary" disabled={busy} onClick={() => void signInWith(() => connectOneDriveDirectly(db, dbPath, dir), () => use(CLOUDS.onedrive.dir))}>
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
                <button className="btn primary" onClick={() => setAfterRemoval("keep")}>{t("Zadrži lozinku")}</button>
                <button className="btn" onClick={() => setAfterRemoval("remove")}>{t("Ukloni i ovdje")}</button>
              </div>
            </div>
          )}
          {!busy && run?.code === "folder-unprotected" && (
            <div className="sync-password">
              <p>{t("Mapa za sinkronizaciju više nije označena kao šifrirana, a nijedan uređaj s lozinkom nije potvrdio da ju je uklonio. To se događa kad je lozinka uklonjena na uređaju s verzijom aplikacije do 0.9.0, ili kad je netko mijenjao mapu. Ništa nije ni primljeno ni poslano.")}</p>
              <p>{t("Ako lozinku nisi uklonio ti, zadrži je: mapa se opet označava kao šifrirana, a čitljive datoteke u njoj se ne čitaju.")}</p>
              <div className="form-inline">
                <button className="btn primary" disabled={changing} onClick={() => void restore()}>{t("Zadrži lozinku")}</button>
                <button className="btn" disabled={changing} onClick={() => setAfterRemoval("remove")}>{t("Ukloni i ovdje")}</button>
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
                ? devices.map((d) => (
                  <span key={d.replica}>
                    {lastDevice(d)}{" "}
                    <button className="link" disabled={busy} onClick={() => setRemoving(d)}>{t("Ukloni s popisa")}</button>
                  </span>
                ))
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
              {cloud && account && <button className="btn" onClick={() => void signOut()}>{t("Odjavi se")}</button>}
              {(behind || run?.code === "other-group") && (
                <button className="btn" disabled={joining} onClick={() => void join(cloud)}>
                  {joining ? t("Preuzimam…") : cloud ? t("Nova baza iz {cloud}a", { cloud: CLOUDS[cloud].name }) : t("Nova baza iz mape…")}
                </button>
              )}
            </div>
          </div>
        </>
      ) : (
        <>
          {clouds.map((c) => (
            <CloudStart key={c} cloud={c} db={db} other={signedIn.find((x) => x !== c) ?? null} onAccount={onAccount} joining={joining}
              onUse={() => use(CLOUDS[c].dir)} onJoin={() => void join(c)} />
          ))}
          {!onMobile && (
            <details className="sync-advanced">
              <summary>{t("Napredno: bez prijave, kroz mapu na disku")}</summary>
              <p className="muted small-note">
                {t("Za mapu koju sinkronizira neki drugi program (npr. Dropbox ili NAS). Mobitel takvu mapu ne može koristiti. Bazu ne drži u toj mapi.")}
              </p>
              <div className="form-inline">
                <button className="btn" onClick={() => void pickSyncFolder()}>{t("Uključi: odaberi mapu…")}</button>
                <button className="btn" disabled={joining} onClick={() => void join(null)}>{joining ? t("Preuzimam…") : t("Nova baza iz mape…")}</button>
              </div>
            </details>
          )}
        </>
      )}
      <p className="muted small-note">
        {dir && !cloud
          ? t("Svaki uređaj ima svoju bazu, a kroz ovu mapu putuju samo promjene. Bazu ne drži u njoj.")
          : t("Svaki uređaj ima svoju bazu, a kroz tvoj oblak putuju samo promjene. Na svim uređajima koristi isti oblak i isti račun. Podaci ne idu nikamo drugdje.")}{" "}
        {t("Tim putem idu i spremljeni računi (PDF-ovi i fotografije), pa se otvaraju na svim uređajima.")}
      </p>
      {otherCloud && (
        <p className="muted small-note">
          {t("Dostupan je i {cloud}, ali koristi se samo jedan oblak. Za prelazak prvo sinkroniziraj sve uređaje. Zatim se na računalu odjavi, prijavi u {cloud} i uključi sinkronizaciju. Nakon toga se na mobitelu i ostalim uređajima odjavi, prijavi u {cloud} i preuzmi novu bazu.", { cloud: CLOUDS[otherCloud].name })}
        </p>
      )}
      {removing && (
        <ConfirmDialog title={t("Ukloni uređaj s popisa")} confirmLabel={t("Ukloni s popisa")}
          onConfirm={() => void removeFromList(removing)} onCancel={() => setRemoving(null)}
          message={<>
            <p>
              {rich(t("Uređaj {name} (zadnje javljanje {time}) nestat će s popisa na svim uređajima. Njegove izmjene i tvoji podaci ostaju. Ako se opet sinkronizira, vratit će se na popis."),
                { name: <strong>{removing.name}</strong>, time: timeFmt.format(new Date(removing.updated)) })}
            </p>
            {cloud && <p>{t("Time mu se ne oduzima pristup. Ako je uređaj izgubljen, ukloni aplikaciju u svom Microsoft ili Google računu.")}</p>}
          </>} />
      )}
      {afterRemoval === "remove" && (
        <AskPassword title={t("Uklanjanje lozinke")} onClose={() => setAfterRemoval(null)} confirmLabel={t("Ukloni lozinku")} busyLabel={t("Uklanjam zaštitu…")}
          message={t("Baza, nove kopije i spremljeni računi na ovom uređaju opet će biti čitljivi, a u mapu za sinkronizaciju ići će nešifrirani. Za potvrdu upiši lozinku.")}
          onSubmit={async (p) => {
            await acceptRemoval(db, dbPath, p);
            setAfterRemoval(null);
          }} />
      )}
      {afterRemoval === "keep" && (
        <AskPassword title={t("Zadržavanje lozinke")} onClose={() => setAfterRemoval(null)} confirmLabel={t("Zadrži lozinku")} busyLabel={t("Šifriram…")}
          message={t("Mapa će opet biti šifrirana, novim ključem iz iste lozinke. Ostali uređaji jednom će tražiti lozinku. Za potvrdu je upiši.")}
          onSubmit={async (p) => {
            await keepHere(db, dbPath, p);
            setAfterRemoval(null);
          }} />
      )}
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
