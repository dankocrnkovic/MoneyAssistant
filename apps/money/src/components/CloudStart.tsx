import { useCallback, useEffect, useState } from "react";
import { getSyncMeta, type Db } from "@money/db";
import { t, tError } from "../i18n/index.ts";
import { onMobile } from "../db.ts";
import { cancelCloudSignIn, cloudAccount, cloudFolderProtected, cloudFolderState, cloudSignIn, cloudSignOut, CLOUDS, renewCloudSignIn, type Cloud } from "../sync.ts";

/** While the browser shows the provider's page; Android has its own page over the app. */
export function SigningIn({ cloud }: { cloud: Cloud }) {
  return (
    <div className="form-inline">
      <span className="muted">{onMobile ? t("Prijavljujem…") : t("Dovrši prijavu u pregledniku…")}</span>
      {!onMobile && <button className="btn" onClick={() => void cancelCloudSignIn(cloud)}>{t("Odustani")}</button>}
    </div>
  );
}

/**
 * One cloud a database that does not sync yet can start with: sign in, see what the folder there
 * holds, then send this database there or make a new one from it.
 */
export function CloudStart({ cloud, db, other, onAccount, joining, onUse, onJoin }: {
  cloud: Cloud; db: Db;
  /** The cloud this device is already signed in to: only one is used at a time. */
  other: Cloud | null;
  onAccount: (cloud: Cloud, account: string | null) => void;
  /** A database is just being downloaded. */
  joining: boolean;
  onUse: () => void;
  onJoin: () => void;
}) {
  const { name } = CLOUDS[cloud];
  /** The account (undefined while it is being read). */
  const [account, setAccount] = useState<string | null | undefined>(undefined);
  /** What the folder holds (null while it is being looked up, or it failed). */
  const [folder, setFolder] = useState<"empty" | "same" | "other" | null>(null);
  /** Whether that folder is protected with a password (null while unknown). */
  const [sealed, setSealed] = useState<boolean | null>(null);
  /** This database already synced somewhere. */
  const [syncedBefore, setSyncedBefore] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void cloudAccount(cloud).then(setAccount, () => setAccount(null));
    void getSyncMeta(db).then((m) => setSyncedBefore(!!m.groupId), () => undefined);
  }, [cloud, db]);
  useEffect(() => {
    if (account !== undefined) onAccount(cloud, account);
  }, [cloud, account, onAccount]);

  const lookUp = useCallback(() => {
    setError(null);
    setSealed(null);
    void cloudFolderProtected(cloud).then(setSealed, () => setSealed(null));
    return cloudFolderState(db, cloud).then(setFolder, (e) => setError(tError(e)));
  }, [db, cloud]);
  useEffect(() => {
    setFolder(null);
    if (account) void lookUp();
  }, [account, lookUp]);

  const signIn = async (action: () => Promise<string>) => {
    setError(null);
    setSigningIn(true);
    try {
      setAccount(await action());
      if (account) void lookUp(); // possibly the same one again
    } catch (e) {
      setError(tError(e));
      setAccount(await cloudAccount(cloud).catch(() => null));
    } finally {
      setSigningIn(false);
    }
  };
  const signOut = () => {
    setError(null);
    cloudSignOut(cloud).then(() => setAccount(null), (e) => setError(tError(e)));
  };

  const found = !account || error ? null
    : !folder ? <span className="muted">{t("Provjeravam što je na računu…")}</span>
    : folder === "same" ? t("Ova je baza već na ovom računu.")
    : folder === "other" ? t("Na ovom je računu baza s drugog uređaja. Preuzmi je kao novu bazu; ova ostaje kakva jest.")
    : onMobile ? t("Na ovom računu još nema baze. Uključi sinkronizaciju prvo na računalu, istim računom.")
    : syncedBefore ? t("Na ovom računu još nema baze. Ova se već sinkronizirala na drugom mjestu: ako je uključiš ovdje, na ostalim uređajima treba preuzeti novu bazu odavde.")
    : t("Na ovom računu još nema baze. Uključi sinkronizaciju da se pošalje ova.");

  return (
    <div className="settings-row top">
      <span className="settings-label">{name}</span>
      <div className="cloud-start">
        {account && <div>{account}</div>}
        {error && <div className="amt neg">{error}</div>}
        {found && <div>{found}</div>}
        {/* Before a database is taken from the folder: a protected one that shows as readable was changed by someone. */}
        {account && !error && folder === "other" && sealed !== null && (
          <div className="muted">
            {sealed ? t("Baza na računu zaštićena je lozinkom; tražit će se pri preuzimanju.")
              : t("Baza na računu nije zaštićena lozinkom. Ako si je zaštitio lozinkom, nemoj je preuzimati: netko je mijenjao mapu.")}
          </div>
        )}
        {signingIn ? <SigningIn cloud={cloud} /> : (
          <div className="form-inline">
            {account === undefined && <span className="muted">…</span>}
            {account === null && (
              <button className="btn" disabled={!!other} onClick={() => void signIn(() => cloudSignIn(cloud))}>{t("Prijavi se u {cloud}", { cloud: name })}</button>
            )}
            {account === null && other && <span className="muted">{t("Koristi se samo jedan oblak. Za ovaj se prvo odjavi iz {cloud}a.", { cloud: CLOUDS[other].name })}</span>}
            {account && error && (
              <>
                <button className="btn" onClick={() => void lookUp()}>{t("Pokušaj ponovno")}</button>
                <button className="btn" onClick={() => void signIn(() => renewCloudSignIn(cloud, null))}>{t("Ponovno se prijavi")}</button>
              </>
            )}
            {account && !error && (folder === "same" || (folder === "empty" && !onMobile)) && (
              <button className="btn primary" disabled={joining} onClick={onUse}>{t("Uključi sinkronizaciju")}</button>
            )}
            {account && !error && (folder === "same" || folder === "other") && (
              <button className={folder === "other" ? "btn primary" : "btn"} disabled={joining} onClick={onJoin}>
                {joining ? t("Preuzimam…") : t("Nova baza iz {cloud}a", { cloud: name })}
              </button>
            )}
            {account && <button className="btn" disabled={joining} onClick={signOut}>{t("Odjavi se")}</button>}
          </div>
        )}
      </div>
    </div>
  );
}
