//! Bill files on every device. A file is in bills/ next
//! to the database and, with sync on, in files/ of the sync folder, with the same bytes in both.
//! With a protected database they are sealed with a random key kept in it (table file_key, synced
//! with the rest), so the password can change without touching every file.
//!
//! Which files exist, what to send and when is decided in apps/money/src/files.ts; the web view
//! gets names and paths from here, never a key.

use crate::bills::{self, bill_file, db_folder, ScannedPdf, BILLS_DIR};
use crate::crypt::{self, Key};
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::path::{Path, PathBuf};
use tauri::State;
use tauri_plugin_sql::{DbInstances, DbPool};

/// What a sealed bill file is bound to. Its own identity is its content hash, checked when it
/// comes from the cloud; the path may differ between devices.
const CONTEXT: &str = "bill";

/// Also in src/files.ts.
const NO_KEY: &str = "Ključ ove datoteke još nije stigao s drugog uređaja.";

/// The keys of the open database's files.
#[derive(Default)]
pub struct FileKeys {
    /// All of them, the newest first.
    all: Vec<Key>,
    /// New files are sealed with the first of these (the newest); older files may stay under the
    /// others. Empty while the database has no password.
    valid: Vec<Key>,
}

impl FileKeys {
    async fn load(pool: &SqlitePool) -> Result<Self, String> {
        let rows: Vec<(String, bool)> = match sqlx::query_as("SELECT key, retired FROM file_key ORDER BY created DESC, id").fetch_all(pool).await {
            Ok(rows) => rows,
            // A database from before this table (it is made on opening).
            Err(sqlx::Error::Database(e)) if e.message().contains("no such table") => vec![],
            Err(e) => return Err(e.to_string()),
        };
        let valid = rows.iter().filter(|(_, retired)| !retired).filter_map(|(k, _)| crypt::key_from_hex(k)).collect();
        Ok(FileKeys { all: rows.iter().filter_map(|(k, _)| crypt::key_from_hex(k)).collect(), valid })
    }

    pub async fn of(instances: &DbInstances, db_path: &str) -> Result<Self, String> {
        Self::load(&pool(instances, db_path).await?).await
    }

    /// The contents of a saved file, sealed or not.
    pub fn read(&self, file: &Path) -> Result<Vec<u8>, String> {
        self.unseal(std::fs::read(file).map_err(|e| e.to_string())?)
    }

    /// Whether the key of a saved file is here. It is not when the file belongs to another database
    /// in the same folder: they share bills/.
    fn knows(&self, file: &Path) -> bool {
        head(file).is_ok_and(|h| crypt::sealed_with(&h).is_none_or(|id| self.all.iter().any(|k| crypt::key_id(k) == id)))
    }

    /// Where a new file goes: `rel`, or beside it ("a-2.pdf") when a file this database cannot read
    /// has that name.
    pub fn place(&self, root: &Path, rel: &str) -> String {
        let (stem, ext) = rel.rsplit_once('.').unwrap_or((rel, ""));
        let free = |r: &String| !root.join(r).is_file() || self.knows(&root.join(r));
        std::iter::once(rel.to_string()).chain((2..).map(|n| format!("{stem}-{n}.{ext}"))).find(free).expect("some name is free")
    }

    fn unseal(&self, bytes: Vec<u8>) -> Result<Vec<u8>, String> {
        let Some(id) = crypt::sealed_with(&bytes) else { return Ok(bytes) };
        let key = self.all.iter().find(|k| crypt::key_id(k) == id).ok_or(NO_KEY)?;
        crypt::open(key, CONTEXT, &bytes)
    }

    fn seal(&self, plain: Vec<u8>) -> Result<Vec<u8>, String> {
        match self.valid.first() {
            Some(key) => crypt::seal(key, CONTEXT, &plain),
            None => Ok(plain),
        }
    }

    /// Saves a file in its present form, whole or not at all.
    pub fn write(&self, file: &Path, plain: Vec<u8>) -> Result<(), String> {
        write_whole(file, &self.seal(plain)?)
    }

    /// Whether a file that starts with `head` is in a form it may stay in.
    fn is_current(&self, head: &[u8]) -> bool {
        match crypt::sealed_with(head) {
            Some(id) => self.valid.iter().any(|k| crypt::key_id(k) == id),
            None => self.valid.is_empty(),
        }
    }

    /// Names of a file in the cloud: those it may have now (the first is for a new one), and
    /// those left from a retired key or from the time without a password.
    fn cloud_names(&self, sha256: &str) -> (Vec<String>, Vec<String>) {
        let named = |keys: &[Key]| keys.iter().map(|k| crypt::mac(k, sha256.as_bytes())).collect::<Vec<_>>();
        let (mut names, mut old) = (named(&self.valid), named(&self.all));
        if names.is_empty() { &mut names } else { &mut old }.push(sha256.to_string());
        old.retain(|n| !names.contains(n));
        (names, old)
    }
}

fn write_whole(file: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut tmp = file.as_os_str().to_os_string();
    tmp.push(".tmp");
    std::fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, file).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        e.to_string()
    })
}

async fn pool(instances: &DbInstances, db_path: &str) -> Result<SqlitePool, String> {
    #[allow(irrefutable_let_patterns)]
    match instances.0.read().await.get(&format!("sqlite:{db_path}")) {
        Some(DbPool::Sqlite(pool)) => Ok(pool.clone()),
        _ => Err("Baza nije otvorena.".into()),
    }
}

/// A new key for new files. With `retire` the files under the older keys are sealed again too.
pub async fn add_key(pool: &SqlitePool, retire: bool) -> Result<(), String> {
    let key = crypt::random_key()?;
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    if retire {
        sqlx::query("UPDATE file_key SET retired = 1 WHERE retired = 0").execute(&mut *tx).await.map_err(|e| e.to_string())?;
    }
    sqlx::query("INSERT INTO file_key (id, key, created) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))")
        .bind(crypt::key_id(&key))
        .bind(crypt::hex(key.as_slice()))
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    tx.commit().await.map_err(|e| e.to_string())
}

/// Brings the keys in line with the database: a protected one has a key for new files, a readable
/// one has none.
async fn settle_keys(pool: &SqlitePool, protected: bool) -> Result<FileKeys, String> {
    let keys = FileKeys::load(pool).await?;
    match (protected, keys.valid.first()) {
        (true, None) => add_key(pool, false).await?,
        (false, Some(_)) => {
            sqlx::query("UPDATE file_key SET retired = 1 WHERE retired = 0").execute(pool).await.map_err(|e| e.to_string())?;
        }
        _ => return Ok(keys),
    }
    FileKeys::load(pool).await
}

/// Every file below `dir`.
fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = entry.path();
        match entry.file_type() {
            Ok(t) if t.is_dir() => walk(&path, out),
            Ok(t) if t.is_file() && path.extension().is_none_or(|e| e != "tmp" && e != "part") => out.push(path),
            _ => {}
        }
    }
}

fn head(file: &Path) -> std::io::Result<Vec<u8>> {
    use std::io::Read;
    let mut head = Vec::new();
    std::fs::File::open(file)?.take(64).read_to_end(&mut head)?;
    Ok(head)
}

/// Brings every file in bills/ into its present form: sealed after a password was set, readable
/// after it was removed. Returns how many could not be converted (their key has not come yet).
fn convert(keys: &FileKeys, root: &Path) -> usize {
    let mut files = Vec::new();
    walk(&root.join(BILLS_DIR), &mut files);
    files
        .iter()
        .filter(|f| match head(f) {
            Ok(h) if keys.is_current(&h) => false,
            Ok(_) => keys.read(f).and_then(|plain| keys.write(f, plain)).is_err(),
            Err(_) => true,
        })
        .count()
}

/// See `convert`; run after opening the database and after the password changed.
#[tauri::command]
pub async fn bills_convert(instances: State<'_, DbInstances>, db_path: String) -> Result<usize, String> {
    let root = db_folder(&db_path)?;
    let keys = settle_keys(&pool(&instances, &db_path).await?, crate::vault::is_encrypted(&db_path)?).await?;
    tauri::async_runtime::spawn_blocking(move || convert(&keys, &root)).await.map_err(|e| e.to_string())
}

#[derive(Deserialize)]
pub struct FileRef {
    path: String,
    sha256: String,
}

#[derive(Serialize)]
pub struct FileState {
    path: String,
    /// The file is on this device.
    local: bool,
    /// The one that is there cannot be read (see `FileKeys::knows`): neither to send nor to replace.
    foreign: bool,
    /// Its full path on this device, whether it is there or not.
    full: String,
    /// Its possible names in files/ of the sync folder; a new file there gets the first.
    names: Vec<String>,
    /// Names it must not keep there.
    old: Vec<String>,
}

#[tauri::command]
pub async fn files_state(instances: State<'_, DbInstances>, db_path: String, refs: Vec<FileRef>) -> Result<Vec<FileState>, String> {
    let keys = FileKeys::of(&instances, &db_path).await?;
    Ok(refs
        .into_iter()
        .filter_map(|r| {
            // Paths come from other devices too: only plain ones below bills/.
            let full = bill_file(&db_path, &r.path).ok()?;
            let (names, old) = keys.cloud_names(&r.sha256);
            let there = full.is_file();
            let foreign = there && !keys.knows(&full);
            Some(FileState { local: there && !foreign, foreign, full: full.to_string_lossy().into_owned(), names, old, path: r.path })
        })
        .collect())
}

/// Takes a file downloaded to `<its path>.part`: checks that it is the one the database means and
/// saves it in its present form.
#[tauri::command]
pub async fn file_accept(instances: State<'_, DbInstances>, db_path: String, path: String, sha256: String) -> Result<(), String> {
    let keys = FileKeys::of(&instances, &db_path).await?;
    let file = bill_file(&db_path, &path)?;
    accept(&keys, &file, &sha256)
}

fn accept(keys: &FileKeys, file: &Path, sha256: &str) -> Result<(), String> {
    let mut part = file.as_os_str().to_os_string();
    part.push(".part");
    let plain = keys.read(Path::new(&part));
    let _ = std::fs::remove_file(&part);
    let plain = plain?;
    if crypt::sha256_hex(&plain) != sha256 {
        return Err("Preuzeta datoteka računa nije ispravna.".into());
    }
    keys.write(file, plain)
}

/// Saves the reduced photo of a receipt (JPEG, base64: Android's IPC sends no raw bytes) in
/// bills/, once per content.
#[tauri::command]
pub async fn receipt_save(instances: State<'_, DbInstances>, db_path: String, data: String) -> Result<ScannedPdf, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(data.trim()).map_err(|_| "Slika se ne može otvoriti.".to_string())?;
    if !bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Err("Nije ispravna slika.".into());
    }
    let keys = FileKeys::of(&instances, &db_path).await?;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
    let (sha256, size) = (crypt::sha256_hex(&bytes), bytes.len() as u64);
    let root = db_folder(&db_path)?;
    let path = keys.place(&root, &format!("{BILLS_DIR}/{}/{RECEIPT}{}.jpg", bills::year_of(now), &sha256[..12]));
    let file_name = path.rsplit('/').next().unwrap_or_default().to_string();
    let full = root.join(&path);
    if !full.is_file() {
        keys.write(&full, bytes)?;
    }
    Ok(ScannedPdf { file_name, path, sha256, size })
}

const RECEIPT: &str = "receipt-";

/// Deletes receipt photos on this device that no expense has any more (`keep`: the paths in use),
/// once they are a month old. Bills from mail and those added by hand stay. Nothing goes when
/// another database is in the same folder: the photo may be its own.
#[tauri::command]
pub fn receipts_prune(db_path: String, keep: Vec<String>) -> Result<usize, String> {
    if shares_folder(&db_path)? {
        return Ok(0);
    }
    prune(&db_folder(&db_path)?, &keep, std::time::Duration::from_secs(30 * 24 * 3600))
}

/// Whether there is another database next to this one, not counting the copies made before upgrades.
fn shares_folder(db_path: &str) -> Result<bool, String> {
    let own = Path::new(db_path).file_name();
    Ok(std::fs::read_dir(db_folder(db_path)?).map_err(|e| e.to_string())?.flatten().any(|e| {
        let name = e.file_name();
        let text = name.to_string_lossy().to_lowercase();
        Some(name.as_os_str()) != own && text.ends_with(".db") && !text.contains(".backup-")
    }))
}

fn prune(root: &Path, keep: &[String], age: std::time::Duration) -> Result<usize, String> {
    let keep: Vec<PathBuf> = keep.iter().map(|k| root.join(k)).collect();
    let mut files = Vec::new();
    walk(&root.join(BILLS_DIR), &mut files);
    let mut n = 0;
    for f in files {
        let receipt = f.file_name().is_some_and(|name| name.to_string_lossy().starts_with(RECEIPT));
        let old = f.metadata().and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|e| e >= age));
        if receipt && old && !keep.contains(&f) && std::fs::remove_file(&f).is_ok() {
            n += 1;
        }
    }
    Ok(n)
}

/// A readable copy for another program (the PDF viewer, the system's OCR), deleted with this value
/// unless kept.
pub struct TempCopy(pub PathBuf);

impl TempCopy {
    pub fn new(dir: &Path, name: &str, bytes: &[u8]) -> Result<Self, String> {
        let dir = dir.join(crypt::hex(&crypt::random::<8>()?));
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let copy = TempCopy(dir.join(name));
        std::fs::write(&copy.0, bytes).map_err(|e| e.to_string())?;
        Ok(copy)
    }
}

impl Drop for TempCopy {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
        if let Some(dir) = self.0.parent() {
            let _ = std::fs::remove_dir(dir);
        }
    }
}

/// Where copies opened in another program are; emptied when the app starts and closes.
pub fn view_dir() -> PathBuf {
    std::env::temp_dir().join("money-assistant-view")
}

pub fn clear_views() {
    let _ = std::fs::remove_dir_all(view_dir());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(valid: &[&Key], all: &[&Key]) -> FileKeys {
        let own = |keys: &[&Key]| keys.iter().map(|k| (*k).clone()).collect();
        FileKeys { all: own(all), valid: own(valid) }
    }

    #[test]
    fn files_follow_the_password() {
        let root = std::env::temp_dir().join(format!("money-files-test-{}", std::process::id()));
        let file = root.join("bills/2026/a.pdf");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, b"%PDF tajna").unwrap();
        let (one, two) = (crypt::random_key().unwrap(), crypt::random_key().unwrap());
        let sha = crypt::sha256_hex(b"%PDF tajna");

        let none = keys(&[], &[]);
        assert_eq!(convert(&none, &root), 0);
        assert_eq!(std::fs::read(&file).unwrap(), b"%PDF tajna");
        assert_eq!(none.cloud_names(&sha), (vec![sha.clone()], vec![]));

        let set = keys(&[&one], &[&one]);
        assert_eq!(convert(&set, &root), 0);
        let sealed = std::fs::read(&file).unwrap();
        assert!(!sealed.windows(5).any(|w| w == b"tajna"));
        assert_eq!(set.read(&file).unwrap(), b"%PDF tajna");
        assert_eq!(convert(&set, &root), 0);
        assert_eq!(std::fs::read(&file).unwrap(), sealed, "already in its form");
        assert!(none.read(&file).is_err());
        assert_eq!(convert(&none, &root), 1);

        // Another password: new files under the new key, the old one stays as it is.
        let changed = keys(&[&two, &one], &[&two, &one]);
        assert_eq!(convert(&changed, &root), 0);
        assert_eq!(std::fs::read(&file).unwrap(), sealed);
        let (names, old) = changed.cloud_names(&sha);
        assert_eq!((names.len(), names[1].as_str(), old), (2, set.cloud_names(&sha).0[0].as_str(), vec![sha.clone()]));

        // Another password for the old files too.
        let retired = keys(&[&two], &[&two, &one]);
        assert_eq!(convert(&retired, &root), 0);
        assert_eq!(crypt::sealed_with(&std::fs::read(&file).unwrap()), Some(crypt::key_id(&two)));
        assert_eq!(retired.cloud_names(&sha), (vec![names[0].clone()], vec![names[1].clone(), sha.clone()]));

        // Removed.
        assert_eq!(convert(&keys(&[], &[&two, &one]), &root), 0);
        assert_eq!(std::fs::read(&file).unwrap(), b"%PDF tajna");

        // From the cloud: only the right file is taken.
        let part = root.join("bills/2026/a.pdf.part");
        std::fs::remove_file(&file).unwrap();
        std::fs::write(&part, crypt::seal(&one, CONTEXT, b"%PDF druga").unwrap()).unwrap();
        assert!(accept(&changed, &file, &sha).is_err());
        assert!(!file.exists() && !part.exists());
        std::fs::write(&part, &sealed).unwrap();
        accept(&changed, &file, &sha).unwrap();
        assert_eq!(crypt::sealed_with(&std::fs::read(&file).unwrap()), Some(crypt::key_id(&two)));

        // Photos no expense has any more go; bills stay.
        let (gone, used) = (root.join("bills/2026/receipt-1.jpg"), root.join("bills/2026/receipt-2.jpg"));
        std::fs::write(&gone, b"x").unwrap();
        std::fs::write(&used, b"x").unwrap();
        let keep = ["bills/2026/receipt-2.jpg".to_string()];
        assert_eq!(prune(&root, &keep, std::time::Duration::from_secs(3600)).unwrap(), 0);
        assert_eq!(prune(&root, &keep, std::time::Duration::ZERO).unwrap(), 1);
        assert!(!gone.exists() && used.exists() && file.exists());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn two_databases_in_one_folder() {
        let root = std::env::temp_dir().join(format!("money-shared-test-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let (one, two) = (crypt::random_key().unwrap(), crypt::random_key().unwrap());
        let (a, b, plain) = (keys(&[&one], &[&one]), keys(&[&two], &[&two]), keys(&[], &[]));
        let rel = "bills/2026/receipt-1.jpg";

        // The same photo in each: every one keeps its own copy.
        for (db, path) in [(&a, rel), (&b, "bills/2026/receipt-1-2.jpg"), (&plain, "bills/2026/receipt-1-3.jpg")] {
            assert_eq!(db.place(&root, rel), path);
            db.write(&root.join(path), b"photo".to_vec()).unwrap();
            assert_eq!(db.place(&root, rel), path, "found again");
            assert_eq!(db.read(&root.join(path)).unwrap(), b"photo");
        }
        assert!(!b.knows(&root.join(rel)) && !plain.knows(&root.join(rel)) && a.knows(&root.join(rel)));

        let db = root.join("a.db");
        std::fs::write(&db, b"").unwrap();
        std::fs::write(root.join("a.backup-20261223.db"), b"").unwrap();
        assert!(!shares_folder(&db.to_string_lossy()).unwrap());
        std::fs::write(root.join("b.db"), b"").unwrap();
        assert!(shares_folder(&db.to_string_lossy()).unwrap());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn copies_go_away() {
        let path = {
            let c = TempCopy::new(&std::env::temp_dir(), "a.pdf", b"x").unwrap();
            assert!(c.0.is_file());
            c.0.clone()
        };
        assert!(!path.parent().unwrap().exists());
    }
}
