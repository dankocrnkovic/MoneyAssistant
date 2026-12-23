import { invoke } from "@tauri-apps/api/core";
import { expiredOrphans, listFileRefs, type Db, type FileRef, type SyncStore } from "@money/db";
import { onAndroid } from "./db.ts";

/**
 * Bill files between devices: PDFs and photos from
 * bills/ next to the database travel through files/ in the sync folder. The rows that refer to
 * them come with the database sync; here only the files. The Rust side (src-tauri/src/files.rs)
 * knows the keys and gives each file its name in the folder.
 *
 * A computer fetches everything; a phone fetches a file when it is opened, and keeps it.
 */
const DIR = "files";

/** The sync folder with one more operation: copying a local file without deleting it. */
export interface FileStore extends SyncStore {
  sendFile(path: string, localPath: string): Promise<void>;
}

interface FileState {
  path: string;
  local: boolean;
  /** Another database in the same folder has a file there that this one cannot read. */
  foreign: boolean;
  full: string;
  names: string[];
  old: string[];
}

export interface FilesRun {
  sent: number;
  received: number;
  failed: number;
  /** Files no device has sent yet. */
  missing: number;
}

const filesState = (dbPath: string, refs: readonly FileRef[]) => invoke<FileState[]>("files_state", { dbPath, refs });

/** Brings this device's files into the form the database needs (encrypted or not), e.g. after a new password. */
export const convertBills = (dbPath: string) => invoke<number>("bills_convert", { dbPath });

/**
 * After changes from other devices: they may have brought a key this device's files waited for, or
 * retired the last one (the password was removed there and kept here). Returns whether this made a
 * new key, which the others need before the files.
 */
export async function convertAfterImport(db: Db, dbPath: string): Promise<boolean> {
  const keys = async () => JSON.stringify(await db.select("SELECT id FROM file_key WHERE retired = 0 ORDER BY id"));
  const before = await keys();
  await convertBills(dbPath);
  return (await keys()) !== before;
}

/** Also in src-tauri/src/files.rs. */
const NO_KEY = "Ključ ove datoteke još nije stigao s drugog uređaja.";

async function fetchFile(store: FileStore, dbPath: string, ref: FileRef, state: FileState, name: string): Promise<void> {
  await store.getFile(`${DIR}/${name}`, `${state.full}.part`);
  await invoke<void>("file_accept", { dbPath, path: ref.path, sha256: ref.sha256 });
}

/**
 * Sends and fetches files. One bad file does not stop the others. `complete`: every device's
 * changes are in the database, so files nothing refers to can be cleaned up. `stop` ends the run
 * early (the password is being changed).
 */
export async function syncFiles(
  db: Db, dbPath: string, store: FileStore, complete: boolean, stop: () => boolean = () => false, fetchAll = !onAndroid,
): Promise<FilesRun> {
  const run: FilesRun = { sent: 0, received: 0, failed: 0, missing: 0 };
  const refs = await listFileRefs(db);
  const there = new Set(await store.list(DIR));
  const states = new Map((await filesState(dbPath, refs)).map((s) => [s.path, s]));
  for (const ref of refs) {
    if (stop()) return run;
    const s = states.get(ref.path);
    if (!s) continue;
    if (s.foreign) {
      run.failed++;
      continue;
    }
    try {
      const old = s.old.filter((n) => there.has(n));
      let name = s.names.find((n) => there.has(n));
      let local = s.local;
      if (!local && fetchAll && (name ?? old[0])) {
        const from = (name ?? old[0])!;
        try {
          await fetchFile(store, dbPath, ref, s, from);
        } catch (e) {
          // With every device's keys here, a file none of them opens is of no use to anyone (another
          // database's, sent by mistake). Without it, a device that has the file sends it again.
          if (e === NO_KEY && complete && !stop()) await store.remove(`${DIR}/${from}`);
          throw e;
        }
        local = true;
        run.received++;
      }
      if (!name && local) {
        name = s.names[0];
        await store.sendFile(`${DIR}/${name}`, s.full);
        there.add(name);
        run.sent++;
      }
      // Only once the file is there in its present form.
      if (name) for (const n of old) await store.remove(`${DIR}/${n}`);
      else if (!old.length) run.missing++;
    } catch (e) {
      console.warn("Bill file not synced", ref.path, e);
      run.failed++;
    }
  }
  if (complete && !stop()) {
    const known = new Set([...states.values()].flatMap((s) => [...s.names, ...s.old]));
    const unknown = [...there].filter((n) => /^[0-9a-f]{64}$/.test(n) && !known.has(n));
    for (const n of await expiredOrphans(db, unknown)) await store.remove(`${DIR}/${n}`);
    await invoke("receipts_prune", { dbPath, keep: refs.map((r) => r.path) });
  }
  return run;
}

/** Makes sure a file is on this device before it is shown, fetching it from the sync folder if needed. */
export async function ensureFile(db: Db, dbPath: string, path: string, store: FileStore | null): Promise<void> {
  const ref = (await listFileRefs(db)).find((r) => r.path === path) ?? { path, sha256: "" };
  const [s] = await filesState(dbPath, [ref]);
  if (s?.foreign) throw new Error("Na mjestu ove datoteke je datoteka druge baze iz iste mape. Ukloni je ovdje i dodaj ponovno.");
  if (s?.local) return;
  const there = s && ref.sha256 && store ? new Set(await store.list(DIR)) : new Set<string>();
  const name = s && [...s.names, ...s.old].find((n) => there.has(n));
  if (!name) throw new Error("Ova datoteka nije na ovom uređaju. Uređaj koji je ima poslat će je kad se sinkronizira.");
  await fetchFile(store!, dbPath, ref, s, name);
}
