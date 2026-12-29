import { invoke } from "@tauri-apps/api/core";
import { checkFolderGroup, folderProtection, keepPassword, removalConfirmed, restoreProtection, SyncError, type Db } from "@money/db";
import { protectDb, protectionOf, unprotectDb } from "./db.ts";
import { convertBills } from "./files.ts";
import { storeFor, syncFolder, syncNow, withoutSync } from "./sync.ts";

/**
 * The password of the database: one for the file, its backups, the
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
  await change(db, dbPath, () => unprotectDb(dbPath, current));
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

/**
 * The folder is no longer protected (another device removed the password, or the folder only says
 * so): the password is removed here too. It is typed, like for any removal: from then on this
 * device writes readable files.
 */
export async function acceptRemoval(db: Db, dbPath: string, current: string): Promise<void> {
  if (!(await checkPassword(dbPath, current))) throw new Error(WRONG);
  await change(db, dbPath, () => unprotectDb(dbPath, current));
}

/**
 * Another device removed the password, this one keeps it: the folder is encrypted again, with a
 * new key made from the same password. The proof of the removal belongs to the old key, so nobody
 * can show it to this device again. The other devices ask for the password once.
 */
export async function keepHere(db: Db, dbPath: string, password: string): Promise<void> {
  if (!(await checkPassword(dbPath, password))) throw new Error(WRONG);
  const dir = syncFolder(dbPath);
  await change(db, dbPath, async () => {
    // Looked up before the key changes, and the folder is taken over only after: stopped in
    // between, the device still shows the same question.
    if (dir && !(await removalConfirmed(db, storeFor(dir)))) {
      throw new SyncError("folder-unprotected", "Nema potvrde da je lozinka uklonjena na drugom uređaju.");
    }
    await protectDb(dbPath, password, null, false);
    if (dir) await keepPassword(db, storeFor(dir));
  });
}

/**
 * The folder says it is readable, but no device that had the password confirmed removing it: the
 * note that it is protected is put back, and nothing readable in it is read.
 */
export async function restoreFolder(db: Db, dbPath: string): Promise<void> {
  const dir = syncFolder(dbPath);
  const protection = protectionOf(dbPath);
  if (dir && protection) await restoreProtection(db, storeFor(dir), protection);
  const run = await syncNow(db, dbPath);
  if (run?.error) throw new Error(run.error);
}
