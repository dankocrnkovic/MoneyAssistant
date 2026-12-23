import { invoke } from "@tauri-apps/api/core";
import { checkFolderGroup, folderProtection, keepPassword, type Db } from "@money/db";
import { protectDb, unprotectDb } from "./db.ts";
import { convertBills } from "./files.ts";
import { storeFor, syncFolder, syncNow, withoutSync } from "./sync.ts";

/**
 * The password of the database (docs/09-zastita-lozinkom.md): one for the file, its backups, the
 * sync folder and the bill files. It is typed when it is set, changed or removed, and once on
 * each new device; the app then opens with the key from the system's secret store.
 */
export const MIN_PASSWORD = 12;

const WRONG = "Lozinka nije točna.";

export const newPassword = () => invoke<string>("new_password");
export const checkPassword = (path: string, password: string) => invoke<boolean>("db_check_password", { path, password });

/** Unlocks an encrypted sync folder for this device; throws when the password is wrong. */
export async function unlockFolder(dir: string, password: string): Promise<{ syncKey: string; syncSalt: string } | null> {
  const p = await folderProtection(storeFor(dir));
  if (p && !(await invoke<boolean>("sync_unlock", { password, salt: p.syncSalt, id: p.syncKey }))) throw new Error(WRONG);
  return p;
}

/** Runs a change of the database file with sync stopped, then brings the bill files along and syncs. */
async function change(db: Db, dbPath: string, run: () => Promise<void>): Promise<void> {
  await withoutSync(dbPath, async () => {
    await run();
    // A file whose key is still on its way is converted after a later sync.
    await convertBills(dbPath).catch((e) => console.warn("Bill files not converted", e));
  });
  void syncNow(db, dbPath);
}

/** Sets the first password, or a new one in place of `current`. */
export async function setPassword(
  db: Db, dbPath: string, password: string, { current, resealFiles = false }: { current?: string; resealFiles?: boolean } = {},
): Promise<void> {
  if (current !== undefined && !(await checkPassword(dbPath, current))) throw new Error(WRONG);
  // The others' changes first; without a connection it goes on all the same.
  await syncNow(db, dbPath);
  await change(db, dbPath, () => protectDb(dbPath, password, null, resealFiles));
}

export async function removePassword(db: Db, dbPath: string, current: string): Promise<void> {
  if (!(await checkPassword(dbPath, current))) throw new Error(WRONG);
  await syncNow(db, dbPath);
  await change(db, dbPath, () => unprotectDb(dbPath));
}

/** Another device set or changed the password: this one takes it over. */
export async function takeFolderPassword(db: Db, dbPath: string, password: string): Promise<void> {
  const dir = syncFolder(dbPath);
  const p = dir ? await unlockFolder(dir, password) : null;
  if (!dir || !p) {
    await syncNow(db, dbPath); // changed again meanwhile: the new state shows what to do
    return;
  }
  await checkFolderGroup(db, storeFor(dir));
  await change(db, dbPath, () => protectDb(dbPath, password, p.syncSalt, false));
}

/** Another device removed the password: here too. */
export const acceptRemoval = (db: Db, dbPath: string): Promise<void> => change(db, dbPath, () => unprotectDb(dbPath));

/** Another device removed the password, this one keeps it: the folder is encrypted again. */
export async function keepHere(db: Db, dbPath: string): Promise<void> {
  await keepPassword(db);
  await syncNow(db, dbPath);
}
