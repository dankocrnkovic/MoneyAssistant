//! The encrypted database: opening it, setting, changing and
//! removing the password. The key is worked out from the password once and kept in the system's
//! secret store (src/secrets.rs) under the file's salt, so on this device the app opens by itself
//! and a copy of the file anywhere else asks for the password. The web view never sees a key.
//!
//! Every database is opened here instead of by the SQL plugin, and handed to the plugin's own
//! list of pools: its `select` and `execute`, and `db_batch`, work the same with or without a
//! password.

use crate::crypt::{self, Key, Salt};
use crate::{files, secrets};
use serde::{Deserialize, Serialize};
use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection, SqliteJournalMode, SqlitePoolOptions};
use sqlx::{AssertSqlSafe, ConnectOptions, Connection, Executor, Row, SqlitePool};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};
use tauri_plugin_sql::{DbInstances, DbPool};
use zeroize::Zeroizing;

const WRONG_PASSWORD: &str = "Lozinka nije točna.";
const MIN_PASSWORD: usize = 12;

/// The key of a database file together with the salt in that file's first bytes.
#[derive(Clone)]
pub struct FileKey {
    key: Key,
    salt: Salt,
}

impl FileKey {
    fn from_password(password: &str, salt: Salt) -> Self {
        FileKey { key: crypt::db_key(password, &salt), salt }
    }

    fn random() -> Result<Self, String> {
        Ok(FileKey { key: crypt::random_key()?, salt: crypt::random()? })
    }

    /// SQLCipher's form of a key already worked out, with the salt: attached copies (VACUUM INTO)
    /// then get the same salt and open with the same password.
    fn spec(&self) -> Zeroizing<String> {
        Zeroizing::new(format!("x'{}{}'", crypt::hex(self.key.as_slice()), crypt::hex(&self.salt)))
    }

    fn parse(spec: &str) -> Option<Self> {
        let body = spec.strip_prefix("x'")?.strip_suffix('\'')?;
        Some(FileKey { key: crypt::key_from_hex(body.get(..64)?)?, salt: crypt::unhex(body.get(64..)?)? })
    }
}

/// How a file on disk looks from outside.
#[derive(Debug, PartialEq)]
enum FileKind {
    /// Missing or empty: SQLite makes a new database.
    New,
    Plain,
    /// Not a readable SQLite file: its first bytes are the salt.
    Encrypted(Salt),
}

fn file_kind(path: &Path) -> Result<FileKind, String> {
    use std::io::Read;
    let file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(FileKind::New),
        Err(e) => return Err(e.to_string()),
    };
    let mut head = Vec::new();
    file.take(16).read_to_end(&mut head).map_err(|e| e.to_string())?;
    Ok(match <Salt>::try_from(head.as_slice()) {
        Ok(h) if &h == b"SQLite format 3\0" => FileKind::Plain,
        Ok(salt) => FileKind::Encrypted(salt),
        Err(_) if head.is_empty() => FileKind::New,
        Err(_) => FileKind::Plain, // too short to be a database: SQLite says so itself
    })
}

fn options(path: &Path, key: Option<&FileKey>) -> SqliteConnectOptions {
    let mut o = SqliteConnectOptions::new().filename(path);
    if let Some(k) = key {
        // SQLCipher 5 will not read this format unless told to, so it is always spelled out.
        o = o.pragma("key", format!("\"{}\"", k.spec().as_str())).pragma("cipher_compatibility", "4");
    }
    o.disable_statement_logging()
}

/// Whether the key opens the file.
async fn opens(path: &Path, key: Option<&FileKey>) -> bool {
    let Ok(mut conn) = options(path, key).connect().await else { return false };
    let ok = sqlx::query("SELECT count(*) FROM sqlite_master").fetch_one(&mut conn).await.is_ok();
    let _ = conn.close().await;
    ok
}

// ---------- Rewriting a database file: with another key, without one, or a copy ----------

fn suffixed(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

fn remove_file(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Copies the whole database into a new file `target` with the key `to` (or readable, without
/// one) in one read transaction, then opens the copy and compares it with the source.
async fn export(source: &Path, from: Option<&FileKey>, target: &Path, to: Option<&FileKey>) -> Result<(), String> {
    remove_file(target)?;
    let result = export_unchecked(source, from, target, to).await;
    if result.is_err() {
        let _ = remove_file(target);
    }
    let _ = remove_file(&suffixed(target, "-journal"));
    result
}

async fn export_unchecked(source: &Path, from: Option<&FileKey>, target: &Path, to: Option<&FileKey>) -> Result<(), String> {
    let e = |e: sqlx::Error| e.to_string();
    // Foreign keys off: the tables arrive in any order. SQLite may create a file it attaches only
    // when the connection itself may create one.
    let mut conn = options(source, from).foreign_keys(false).create_if_missing(true).connect().await.map_err(e)?;
    check(&mut conn).await?;
    let spec = to.map(FileKey::spec);
    sqlx::query("ATTACH DATABASE ? AS copy KEY ?")
        .bind(target.to_str().ok_or("Neispravan put.")?)
        .bind(spec.as_ref().map_or("", |s| s.as_str()))
        .execute(&mut conn)
        .await
        .map_err(e)?;
    conn.execute("BEGIN").await.map_err(e)?;
    let before = contents(&mut conn, "main").await?;
    sqlx::query("SELECT sqlcipher_export('copy')").fetch_all(&mut conn).await.map_err(e)?;
    // sqlcipher_export leaves this out, and without it the app would migrate from the start.
    let version: i64 = sqlx::query_scalar("PRAGMA main.user_version").fetch_one(&mut conn).await.map_err(e)?;
    conn.execute(AssertSqlSafe(format!("PRAGMA copy.user_version = {version}"))).await.map_err(e)?;
    conn.execute("COMMIT").await.map_err(e)?;
    conn.execute("DETACH DATABASE copy").await.map_err(e)?;
    conn.close().await.map_err(e)?;

    let mut copy = options(target, to).connect().await.map_err(e)?;
    check(&mut copy).await?;
    let after = contents(&mut copy, "main").await?;
    let copied: i64 = sqlx::query_scalar("PRAGMA user_version").fetch_one(&mut copy).await.map_err(e)?;
    copy.close().await.map_err(e)?;
    if after != before || copied != version {
        return Err("Kopija baze ne odgovara izvorniku.".into());
    }
    Ok(())
}

async fn check(conn: &mut SqliteConnection) -> Result<(), String> {
    let result: String = sqlx::query_scalar("PRAGMA main.integrity_check(1)").fetch_one(conn).await.map_err(|e| e.to_string())?;
    if result == "ok" { Ok(()) } else { Err(format!("Baza je oštećena: {result}")) }
}

/// Everything in the schema, with the number of rows of each table.
async fn contents(conn: &mut SqliteConnection, schema: &str) -> Result<Vec<(String, String, i64)>, String> {
    let e = |e: sqlx::Error| e.to_string();
    let rows = sqlx::query(AssertSqlSafe(format!(
        "SELECT type || ' ' || name, coalesce(sql, ''), type = 'table', name FROM {schema}.sqlite_master
          WHERE name NOT LIKE 'sqlite_stat%' ORDER BY 1"
    )))
    .fetch_all(&mut *conn)
    .await
    .map_err(e)?;
    let mut out = Vec::new();
    for row in rows {
        let (id, sql, is_table, name): (String, String, bool, String) = (row.get(0), row.get(1), row.get(2), row.get(3));
        let count = if is_table {
            let quoted = name.replace('"', "\"\"");
            sqlx::query_scalar(AssertSqlSafe(format!("SELECT count(*) FROM {schema}.\"{quoted}\""))).fetch_one(&mut *conn).await.map_err(e)?
        } else {
            0
        };
        out.push((id, sql, count));
    }
    Ok(out)
}

/// Waits until nothing has the database open. The last connection to close removes the write-ahead
/// log; sqlx may finish closing a moment after it says so, and a log that stays belongs to
/// another program.
fn closed(path: &Path) -> Result<(), String> {
    let wal = suffixed(path, "-wal");
    for _ in 0..30 {
        if !wal.exists() {
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    Err("Bazu koristi drugi program. Zatvori ga i pokušaj ponovno.".into())
}

const NEW: &str = ".convert-new";
const OLD: &str = ".convert-old";

/// Gives the database file another key (or none). The new file is made and compared next to the
/// old one and takes its place with one rename, so an interruption leaves one or the other whole.
/// The caller has closed every connection.
async fn convert(path: &Path, from: Option<&FileKey>, to: Option<&FileKey>) -> Result<(), String> {
    let (new, old) = (suffixed(path, NEW), suffixed(path, OLD));
    let journal: String = {
        let mut conn = options(path, from).connect().await.map_err(|e| e.to_string())?;
        let mode = sqlx::query_scalar("PRAGMA journal_mode").fetch_one(&mut conn).await.map_err(|e| e.to_string())?;
        // Everything out of the write-ahead log and into the file that is copied below.
        let _ = conn.execute("PRAGMA wal_checkpoint(TRUNCATE)").await;
        conn.close().await.map_err(|e| e.to_string())?;
        mode
    };
    closed(path)?;
    export(path, from, &new, to).await?;
    let swap = || -> Result<(), String> {
        closed(path)?;
        std::fs::copy(path, &old).map_err(|e| e.to_string())?;
        for f in [&new, &old] {
            std::fs::File::options().write(true).open(f).and_then(|f| f.sync_all()).map_err(|e| e.to_string())?;
        }
        // An antivirus or OneDrive may hold the file for a moment.
        let mut tries = 0;
        while let Err(e) = std::fs::rename(&new, path) {
            tries += 1;
            if tries == 20 {
                return Err(e.to_string());
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        Ok(())
    };
    if let Err(e) = swap() {
        let _ = remove_file(&new);
        let _ = remove_file(&old);
        return Err(e);
    }
    if !opens(path, to).await {
        std::fs::rename(&old, path).map_err(|e| e.to_string())?;
        return Err("Nova datoteka baze ne može se otvoriti, vraćena je prijašnja.".into());
    }
    if journal.eq_ignore_ascii_case("wal")
        && let Ok(conn) = options(path, to).journal_mode(SqliteJournalMode::Wal).connect().await
    {
        let _ = conn.close().await;
    }
    remove_file(&old)
}

/// Clears what an interrupted `convert` left. While the new file is there, the swap did not
/// happen, and the database is still the old one.
fn recover(path: &Path) -> Result<(), String> {
    let new = suffixed(path, NEW);
    if new.exists() {
        remove_file(&suffixed(path, OLD))?;
        remove_file(&new)?;
        remove_file(&suffixed(&new, "-journal"))?;
    }
    Ok(())
}

// ---------- The secret store ----------

/// What this device keeps for a protected database: its key and the sync key of the same password.
#[derive(Serialize, Deserialize)]
struct Stored {
    key: String,
    sync: String,
    sync_salt: String,
}

impl Drop for Stored {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        self.key.zeroize();
        self.sync.zeroize();
    }
}

fn secret_name(salt: &Salt) -> String {
    format!("db-{}", crypt::hex(salt))
}

fn stored(app: &AppHandle, salt: &Salt) -> Result<Option<Stored>, String> {
    Ok(secrets::get(app, &secret_name(salt))?.and_then(|json| serde_json::from_str(&json).ok()))
}

fn stored_file_key(app: &AppHandle, salt: &Salt) -> Result<Option<FileKey>, String> {
    Ok(stored(app, salt)?.and_then(|s| crypt::key_from_hex(&s.key)).map(|key| FileKey { key, salt: *salt }))
}

/// The key a sync folder is sealed with, by its id; None when this device was never given it.
pub fn sync_key(app: &AppHandle, id: &str) -> Result<Option<Key>, String> {
    if crypt::unhex::<16>(id).is_none() {
        return Err("Neispravan ključ sinkronizacije.".into());
    }
    Ok(secrets::get(app, &format!("sync-{id}"))?.and_then(|s| crypt::key_from_hex(&s)))
}

/// A file for the sync folder: sealed with the key `key` names, for the place `rel`, or as it is.
pub fn seal_text(app: &AppHandle, rel: &str, text: String, key: Option<&str>) -> Result<Vec<u8>, String> {
    match key {
        None => Ok(text.into_bytes()),
        Some(id) => crypt::seal(&sync_key(app, id)?.ok_or(NO_SYNC_KEY)?, rel, text.as_bytes()),
    }
}

/// The text of a file from the sync folder. With `key`, None for a file not sealed with that key.
pub fn unseal_text(app: &AppHandle, rel: &str, bytes: Vec<u8>, key: Option<&str>) -> Result<Option<String>, String> {
    let plain = match key {
        None => bytes,
        Some(id) if crypt::sealed_with(&bytes).as_deref() != Some(id) => return Ok(None),
        Some(id) => crypt::open(&sync_key(app, id)?.ok_or(NO_SYNC_KEY)?, rel, &bytes)?,
    };
    String::from_utf8(plain).map(Some).map_err(|e| e.to_string())
}

pub const NO_SYNC_KEY: &str = "Na ovom uređaju nema ključa mape za sinkronizaciju. Upiši lozinku ponovno.";

fn store_sync_key(app: &AppHandle, key: &Key) -> Result<String, String> {
    let id = crypt::key_id(key);
    secrets::set(app, &format!("sync-{id}"), &Zeroizing::new(crypt::hex(key.as_slice())))?;
    Ok(id)
}

/// Works out both keys of a password and keeps them. `sync_salt` is the one of the folder the
/// password came from, or None for a new one.
fn remember(app: &AppHandle, file: &FileKey, password: &str, sync_salt: Option<Salt>) -> Result<Protection, String> {
    let sync_salt = match sync_salt {
        Some(s) => s,
        None => crypt::random()?,
    };
    let sync = crypt::sync_key(password, &sync_salt)?;
    let record = Stored {
        key: crypt::hex(file.key.as_slice()),
        sync: crypt::hex(sync.as_slice()),
        sync_salt: crypt::hex(&sync_salt),
    };
    let json = Zeroizing::new(serde_json::to_string(&record).map_err(|e| e.to_string())?);
    secrets::set(app, &secret_name(&file.salt), &json)?;
    Ok(Protection { sync_key: store_sync_key(app, &sync)?, sync_salt: crypt::hex(&sync_salt) })
}

// ---------- Commands ----------

/// A protected database, as the web view knows it: ids and salts, never a key.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Protection {
    sync_key: String,
    sync_salt: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum DbState {
    Open { protection: Option<Protection> },
    /// Encrypted, and this device does not have the key: the user enters the password.
    Locked,
}

/// The SQL plugin's name for a database.
fn url(path: &str) -> String {
    format!("sqlite:{path}")
}

async fn pool(path: &Path, key: Option<&FileKey>) -> Result<SqlitePool, String> {
    if file_kind(path)? == FileKind::New {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        // A new database keeps a write-ahead log, as the SQL plugin made them.
        let conn = options(path, key).create_if_missing(true).journal_mode(SqliteJournalMode::Wal).connect().await;
        conn.map_err(|e| e.to_string())?.close().await.map_err(|e| e.to_string())?;
    }
    SqlitePoolOptions::new().connect_with(options(path, key)).await.map_err(|e| e.to_string())
}

pub fn is_encrypted(path: &str) -> Result<bool, String> {
    Ok(matches!(file_kind(Path::new(path))?, FileKind::Encrypted(_)))
}

/// The key of the file as it is now; an error when this device does not have it.
fn current_key(app: &AppHandle, path: &Path) -> Result<Option<FileKey>, String> {
    match file_kind(path)? {
        FileKind::Encrypted(salt) => Ok(Some(stored_file_key(app, &salt)?.ok_or("Baza je zaključana.")?)),
        _ => Ok(None),
    }
}

/// How the open database is protected. An encrypted one whose keys are gone from the secret store
/// is locked, never "without a password": the sync would then make its folder readable.
fn state(app: &AppHandle, path: &Path) -> Result<DbState, String> {
    let FileKind::Encrypted(salt) = file_kind(path)? else { return Ok(DbState::Open { protection: None }) };
    let Some(s) = stored(app, &salt)? else { return Ok(DbState::Locked) };
    let Some(key) = crypt::key_from_hex(&s.sync) else { return Ok(DbState::Locked) };
    Ok(DbState::Open { protection: Some(Protection { sync_key: crypt::key_id(&key), sync_salt: s.sync_salt.clone() }) })
}

/// The salt of the sync folder's key as the database last saw it: the same password then gives the
/// same key on every device that opens a copy of this file.
async fn folder_salt(path: &Path, key: &FileKey) -> Option<Salt> {
    let mut conn = options(path, Some(key)).connect().await.ok()?;
    let salt: Option<String> = sqlx::query_scalar("SELECT folder_salt FROM sync_meta").fetch_one(&mut conn).await.ok()?;
    let _ = conn.close().await;
    crypt::unhex(&salt?)
}

type Pools = HashMap<String, DbPool>;

async fn open_into(app: &AppHandle, pools: &mut Pools, path: &str) -> Result<DbState, String> {
    let file = Path::new(path);
    if !pools.contains_key(&url(path)) {
        recover(file)?;
        let key = match file_kind(file)? {
            FileKind::Encrypted(salt) => match stored_file_key(app, &salt)? {
                Some(key) if opens(file, Some(&key)).await => Some(key),
                _ => return Ok(DbState::Locked),
            },
            _ => None,
        };
        let pool = pool(file, key.as_ref()).await?;
        pools.insert(url(path), DbPool::Sqlite(pool));
        // It opened, so an interrupted conversion had finished: the copy of the old file goes.
        let _ = remove_file(&suffixed(file, OLD));
    }
    state(app, file)
}

/// Opens a database for the SQL plugin (creating a missing one), with the key this device keeps.
#[tauri::command]
pub async fn db_open(app: AppHandle, instances: State<'_, DbInstances>, path: String) -> Result<DbState, String> {
    open_into(&app, &mut *instances.0.write().await, &path).await
}

/// Opens an encrypted database with its password and remembers the key on this device.
#[tauri::command]
pub async fn db_unlock(app: AppHandle, instances: State<'_, DbInstances>, path: String, password: String) -> Result<DbState, String> {
    let password = Zeroizing::new(password);
    let mut pools = instances.0.write().await;
    let file = Path::new(&path);
    if let FileKind::Encrypted(salt) = file_kind(file)? {
        let key = FileKey::from_password(&password, salt);
        if !opens(file, Some(&key)).await {
            return Err(WRONG_PASSWORD.into());
        }
        remember(&app, &key, &password, folder_salt(file, &key).await)?;
    }
    open_into(&app, &mut pools, &path).await
}

/// Whether this is the password of the (open) database.
#[tauri::command]
pub async fn db_check_password(path: String, password: String) -> Result<bool, String> {
    let password = Zeroizing::new(password);
    let file = Path::new(&path);
    Ok(match file_kind(file)? {
        FileKind::Encrypted(salt) => opens(file, Some(&FileKey::from_password(&password, salt))).await,
        _ => true,
    })
}

/// Sets or changes the password of the open database. `sync_salt` is given when the password is
/// the one of an encrypted sync folder, so both devices work out the same sync key. A changed
/// password gives new bill files a new key; with `reseal_files` the old ones get it too.
#[tauri::command]
pub async fn db_protect(
    app: AppHandle, instances: State<'_, DbInstances>, path: String, password: String, sync_salt: Option<String>, reseal_files: bool,
) -> Result<Protection, String> {
    let password = Zeroizing::new(password);
    if password.chars().count() < MIN_PASSWORD {
        return Err("Lozinka mora imati barem 12 znakova.".into());
    }
    let sync_salt = match sync_salt {
        Some(s) => Some(crypt::unhex::<16>(&s).ok_or("Neispravan ključ sinkronizacije.")?),
        None => None,
    };
    let file = Path::new(&path);
    let mut pools = instances.0.write().await;
    // Already this password (set by hand on each device): only the sync key changes.
    if let (FileKind::Encrypted(salt), Some(_)) = (file_kind(file)?, sync_salt) {
        let key = FileKey::from_password(&password, salt);
        if opens(file, Some(&key)).await {
            return remember(&app, &key, &password, sync_salt);
        }
    }
    let from = current_key(&app, file)?;
    #[allow(irrefutable_let_patterns)]
    if let (Some(_), None, Some(DbPool::Sqlite(pool))) = (&from, sync_salt, pools.get(&url(&path))) {
        files::add_key(pool, reseal_files).await?;
    }
    let to = FileKey::from_password(&password, crypt::random()?);
    // Kept before the file changes: an interruption right after must not lock the user out.
    let protection = remember(&app, &to, &password, sync_salt)?;
    rekey(&app, &mut pools, &path, from.as_ref(), Some(&to)).await?;
    Ok(protection)
}

/// Removes the password: the database becomes readable again. Only with the password itself,
/// also when the web view has asked for it: the key alone is on this device for anyone to use.
#[tauri::command]
pub async fn db_unprotect(app: AppHandle, instances: State<'_, DbInstances>, path: String, password: String) -> Result<(), String> {
    let password = Zeroizing::new(password);
    let file = Path::new(&path);
    if let FileKind::Encrypted(salt) = file_kind(file)?
        && !opens(file, Some(&FileKey::from_password(&password, salt))).await
    {
        return Err(WRONG_PASSWORD.into());
    }
    let mut pools = instances.0.write().await;
    let from = current_key(&app, file)?;
    if from.is_none() {
        return Ok(());
    }
    rekey(&app, &mut pools, &path, from.as_ref(), None).await
}

/// Converts the file while nothing else can reach it (the caller holds the lock on the pools),
/// and opens it again whichever way that went. The key it had stays in the secret store, for
/// older backups made with it.
async fn rekey(app: &AppHandle, pools: &mut Pools, path: &str, from: Option<&FileKey>, to: Option<&FileKey>) -> Result<(), String> {
    #[allow(irrefutable_let_patterns)]
    if let Some(DbPool::Sqlite(pool)) = pools.remove(&url(path)) {
        pool.close().await;
    }
    let result = convert(Path::new(path), from, to).await;
    open_into(app, pools, path).await?;
    result
}

/// Copies the open database into `target`, for a sync snapshot. A protected database gives an
/// encrypted copy with a key of its own, returned here to travel inside the sealed description;
/// a readable one a plain copy (None).
#[tauri::command]
pub async fn db_snapshot(app: AppHandle, path: String, target: String) -> Result<Option<String>, String> {
    let file = Path::new(&path);
    let from = current_key(&app, file)?;
    let to = match from {
        Some(_) => Some(FileKey::random()?),
        None => None,
    };
    export(file, from.as_ref(), Path::new(&target), to.as_ref()).await?;
    Ok(to.map(|k| k.spec().to_string()))
}

/// Makes a new database `target` from a downloaded snapshot (`key` as db_snapshot gave it) and
/// removes the snapshot. With a password the new database is protected from the start.
#[tauri::command]
pub async fn db_from_snapshot(
    app: AppHandle, source: String, key: Option<String>, target: String, password: Option<String>, sync_salt: Option<String>,
) -> Result<(), String> {
    let password = password.map(Zeroizing::new);
    let key = key.map(Zeroizing::new);
    let (source, target) = (Path::new(&source), Path::new(&target));
    let result = async {
        if target.exists() {
            return Err("Datoteka već postoji.".to_string());
        }
        let from = match &key {
            Some(k) => Some(FileKey::parse(k).ok_or("Neispravan ključ snimke.")?),
            None => None,
        };
        let to = match &password {
            Some(p) => {
                let sync_salt = match &sync_salt {
                    Some(s) => Some(crypt::unhex::<16>(s).ok_or("Neispravan ključ sinkronizacije.")?),
                    None => None,
                };
                let to = FileKey::from_password(p, crypt::random()?);
                remember(&app, &to, p, sync_salt)?;
                Some(to)
            }
            None => None,
        };
        export(source, from.as_ref(), target, to.as_ref()).await
    }
    .await;
    let _ = remove_file(source);
    result
}

/// Checks the password of an encrypted sync folder against the key's id in its group.json, and
/// keeps the key on this device when it is right.
#[tauri::command]
pub async fn sync_unlock(app: AppHandle, password: String, salt: String, id: String) -> Result<bool, String> {
    let password = Zeroizing::new(password);
    let salt = crypt::unhex::<16>(&salt).ok_or("Neispravan ključ sinkronizacije.")?;
    let key = crypt::sync_key(&password, &salt)?;
    if crypt::key_id(&key) != id {
        return Ok(false);
    }
    store_sync_key(&app, &key)?;
    Ok(true)
}

#[tauri::command]
pub fn new_password() -> Result<String, String> {
    crypt::new_password()
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Dir(PathBuf);
    impl Dir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("money-vault-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Dir(dir)
        }
        fn file(&self, name: &str) -> PathBuf {
            self.0.join(name)
        }
        fn names(&self) -> Vec<String> {
            let mut v: Vec<String> = std::fs::read_dir(&self.0).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
            v.sort();
            v
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn run<T>(f: impl Future<Output = T>) -> T {
        tauri::async_runtime::block_on(f)
    }

    const SECRET: &str = "Pekara Zlatni klas";

    /// A database made like the app's (write-ahead log), with a trigger, a foreign key and a version.
    async fn sample(path: &Path, key: Option<&FileKey>) {
        let pool = pool(path, key).await.unwrap();
        for sql in [
            "CREATE TABLE payee (id TEXT PRIMARY KEY, name TEXT NOT NULL)",
            "CREATE TABLE txn (id INTEGER PRIMARY KEY AUTOINCREMENT, payee_id TEXT REFERENCES payee(id), amount INTEGER)",
            "CREATE TABLE log (n INTEGER)",
            "CREATE INDEX txn_payee ON txn(payee_id)",
            "CREATE TRIGGER txn_log AFTER INSERT ON txn BEGIN INSERT INTO log VALUES (NEW.id); END",
            "INSERT INTO payee VALUES ('p1', 'Pekara Zlatni klas')",
            "INSERT INTO txn (payee_id, amount) VALUES ('p1', -1250), ('p1', -300)",
            "PRAGMA user_version = 5",
        ] {
            pool.execute(sql).await.unwrap();
        }
        pool.close().await;
        closed(path).unwrap();
    }

    async fn read(path: &Path, key: Option<&FileKey>) -> (String, i64, i64, i64) {
        let pool = pool(path, key).await.unwrap();
        // More connections than one: each must get the key.
        let (a, b, c, d) = (pool.acquire().await.unwrap(), pool.acquire().await.unwrap(), pool.acquire().await.unwrap(), 0);
        drop((a, b, c, d));
        let name = sqlx::query_scalar("SELECT name FROM payee").fetch_one(&pool).await.unwrap();
        let sum = sqlx::query_scalar("SELECT sum(amount) FROM txn").fetch_one(&pool).await.unwrap();
        let log = sqlx::query_scalar("SELECT count(*) FROM log").fetch_one(&pool).await.unwrap();
        let version = sqlx::query_scalar("PRAGMA user_version").fetch_one(&pool).await.unwrap();
        pool.close().await;
        closed(path).unwrap();
        (name, sum, log, version)
    }

    fn has(path: &Path, text: &str) -> bool {
        std::fs::read(path).unwrap().windows(text.len()).any(|w| w == text.as_bytes())
    }

    #[test]
    fn sets_changes_and_removes_the_password() {
        let dir = Dir::new("convert");
        let db = dir.file("Moja baza č.db");
        run(async {
            sample(&db, None).await;
            let expected = (SECRET.to_string(), -1550, 2, 5);
            assert!(has(&db, SECRET));

            let one = FileKey::from_password("prva lozinka 123", crypt::random().unwrap());
            convert(&db, None, Some(&one)).await.unwrap();
            assert_eq!(file_kind(&db).unwrap(), FileKind::Encrypted(one.salt), "the salt is the file's start");
            assert!(!has(&db, SECRET) && !has(&db, "CREATE TABLE"));
            assert_eq!(read(&db, Some(&one)).await, expected);
            assert!(!opens(&db, None).await);
            assert!(!opens(&db, Some(&FileKey::from_password("druga lozinka 123", one.salt))).await);

            let two = FileKey::from_password("druga lozinka 123", crypt::random().unwrap());
            convert(&db, Some(&one), Some(&two)).await.unwrap();
            assert_eq!(read(&db, Some(&two)).await, expected);
            assert!(!opens(&db, Some(&one)).await);

            convert(&db, Some(&two), None).await.unwrap();
            assert_eq!(file_kind(&db).unwrap(), FileKind::Plain);
            assert_eq!(read(&db, None).await, expected);
        });
        assert_eq!(dir.names(), ["Moja baza č.db"], "nothing left behind");
    }

    /// SQLCipher itself, given the password as text, opens the file: any SQLCipher 4 program will.
    #[test]
    fn the_password_alone_opens_the_file() {
        let dir = Dir::new("standard");
        let db = dir.file("a.db");
        run(async {
            sample(&db, None).await;
            let key = FileKey::from_password("lozinka č 12345", crypt::random().unwrap());
            convert(&db, None, Some(&key)).await.unwrap();
            let mut conn = SqliteConnectOptions::new().filename(&db).pragma("key", "'lozinka č 12345'").connect().await.unwrap();
            let name: String = sqlx::query_scalar("SELECT name FROM payee").fetch_one(&mut conn).await.unwrap();
            assert_eq!(name, SECRET);
            let provider: String = sqlx::query_scalar("PRAGMA cipher_provider").fetch_one(&mut conn).await.unwrap();
            assert_eq!(provider, "libtomcrypt");
            conn.close().await.unwrap();
        });
    }

    /// Backups are made with VACUUM INTO: from a protected database they must be protected, and
    /// open with the same password (the same salt).
    #[test]
    fn backups_keep_the_password() {
        let dir = Dir::new("backup");
        let (db, copy) = (dir.file("a.db"), dir.file("a-20261223-101010.db"));
        run(async {
            let key = FileKey::from_password("lozinka 12345", crypt::random().unwrap());
            sample(&db, Some(&key)).await;
            let pool = pool(&db, Some(&key)).await.unwrap();
            pool.execute(AssertSqlSafe(format!("VACUUM INTO '{}'", copy.display()))).await.unwrap();
            // While the database is open and written to, its log is not readable either.
            pool.execute("INSERT INTO payee VALUES ('p2', 'Ljekarna Tajna')").await.unwrap();
            let wal = suffixed(&db, "-wal");
            assert!(wal.exists() && !has(&wal, "Ljekarna Tajna"));
            pool.close().await;
            let FileKind::Encrypted(salt) = file_kind(&copy).unwrap() else { panic!("the backup is readable") };
            assert_eq!(salt, key.salt);
            assert_eq!(read(&copy, Some(&FileKey::from_password("lozinka 12345", salt))).await.0, SECRET);
        });
    }

    #[test]
    fn snapshots_have_their_own_key() {
        let dir = Dir::new("snapshot");
        let (db, snap, new) = (dir.file("a.db"), dir.file("snap.db"), dir.file("new.db"));
        run(async {
            let key = FileKey::from_password("lozinka 12345", crypt::random().unwrap());
            sample(&db, Some(&key)).await;
            let once = FileKey::random().unwrap();
            // The app has the database open meanwhile.
            let open = pool(&db, Some(&key)).await.unwrap();
            export(&db, Some(&key), &snap, Some(&once)).await.unwrap();
            open.close().await;
            closed(&db).unwrap();
            assert!(!opens(&snap, Some(&key)).await);
            let carried = FileKey::parse(&once.spec()).unwrap();
            let other = FileKey::from_password("lozinka 12345", crypt::random().unwrap());
            export(&snap, Some(&carried), &new, Some(&other)).await.unwrap();
            assert_eq!(read(&new, Some(&other)).await, (SECRET.to_string(), -1550, 2, 5));
        });
    }

    #[test]
    fn an_interrupted_conversion_leaves_a_whole_database() {
        let dir = Dir::new("interrupted");
        let db = dir.file("a.db");
        run(async {
            sample(&db, None).await;
            // Stopped while the new file was being written: it goes, the database is untouched.
            std::fs::write(suffixed(&db, NEW), b"half").unwrap();
            std::fs::copy(&db, suffixed(&db, OLD)).unwrap();
            recover(&db).unwrap();
            assert_eq!(dir.names(), ["a.db"]);
            assert_eq!(read(&db, None).await.0, SECRET);
            // A damaged database is not converted.
            let mut bytes = std::fs::read(&db).unwrap();
            let at = bytes.len() - 4096;
            bytes[at..].fill(0x5A);
            std::fs::write(&db, &bytes).unwrap();
            let key = FileKey::random().unwrap();
            assert!(convert(&db, None, Some(&key)).await.is_err());
            closed(&db).unwrap();
            assert_eq!(std::fs::read(&db).unwrap(), bytes);
            assert_eq!(dir.names(), ["a.db"]);
        });
    }

    #[test]
    fn a_database_open_elsewhere_is_not_converted() {
        let dir = Dir::new("busy");
        let db = dir.file("a.db");
        run(async {
            sample(&db, None).await;
            let other = pool(&db, None).await.unwrap();
            other.execute("INSERT INTO payee VALUES ('p2', 'Drugi')").await.unwrap();
            assert!(convert(&db, None, Some(&FileKey::random().unwrap())).await.is_err());
            assert_eq!(file_kind(&db).unwrap(), FileKind::Plain);
            other.close().await;
            closed(&db).unwrap();
        });
        assert_eq!(dir.names(), ["a.db"]);
    }

    #[test]
    fn new_and_plain_files() {
        let dir = Dir::new("kinds");
        assert_eq!(file_kind(&dir.file("none.db")).unwrap(), FileKind::New);
        std::fs::write(dir.file("empty.db"), b"").unwrap();
        assert_eq!(file_kind(&dir.file("empty.db")).unwrap(), FileKind::New);
        run(sample(&dir.file("a.db"), None));
        assert_eq!(file_kind(&dir.file("a.db")).unwrap(), FileKind::Plain);
    }
}
