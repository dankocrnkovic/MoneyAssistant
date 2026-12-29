//! Import from a Microsoft Money file (.mny), step 1 of 2.
//!
//! `mny_export` runs the Java exporter (tools/mny-export, Jackcess: the only reliable reader of
//! Money's encrypted MSISAM format) and loads its JSONL output into a temporary SQLite file of
//! raw Money tables plus the readable views from views.sql. `raw_select` lets the web view read
//! that file; the conversion into the app's schema (packages/import-mny) then runs there, the
//! same code as the command-line import. `raw_close` removes the temporary files.

use base64::Engine;
use serde_json::{Map, Value as JsonValue};
use sqlx::sqlite::{SqliteConnectOptions, SqlitePool, SqlitePoolOptions};
use sqlx::{Column, Row, TypeInfo, ValueRef};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Manager};

const VIEWS_SQL: &str = include_str!("../../../../tools/mny-export/views.sql");

/// Jet column type → SQLite type, as in tools/mny-export/load_sqlite.py.
fn sqlite_type(jet: &str) -> &'static str {
    match jet {
        "BOOLEAN" | "BYTE" | "INT" | "LONG" | "BIG_INT" => "INTEGER",
        "MONEY" | "NUMERIC" => "NUMERIC",
        "FLOAT" | "DOUBLE" => "REAL",
        "SHORT_DATE_TIME" | "EXT_DATE_TIME" | "TEXT" | "MEMO" | "GUID" => "TEXT",
        "BINARY" | "OLE" => "BLOB",
        _ => "",
    }
}

/// A table or column name from the Money file as an SQL name. Whatever the file calls it, it
/// stays one name: the file comes from outside and is not trusted.
fn ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// The exporter's file of one table, `<name>.jsonl` in its output folder. A name that would lead
/// out of that folder is refused.
fn table_file(json_dir: &Path, table: &str) -> Result<PathBuf, String> {
    let plain = !table.is_empty()
        && table != "."
        && table != ".."
        && !table.chars().any(|c| c.is_control() || matches!(c, '/' | '\\' | ':'));
    if !plain {
        return Err(format!("Datoteka sadrži tablicu neispravnog naziva: {table:?}"));
    }
    Ok(json_dir.join(format!("{table}.jsonl")))
}

struct JavaSetup {
    java: PathBuf,
    classpath: String,
}

/// Finds Java and the exporter: bundled with the app (resources/mny-export), or the repository's
/// tools folder when running from the source tree.
fn find_java(app: &AppHandle) -> Result<JavaSetup, String> {
    find_java_in(app.path().resource_dir().ok().map(|p| plain_path(&p)))
}

/// Windows "verbatim" paths (\\?\C:\…, which Tauri gives for the resource folder) work for
/// files but not on a Java classpath, so they are turned back into ordinary paths.
fn plain_path(p: &Path) -> PathBuf {
    let s = p.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p.to_path_buf()
    }
}

fn find_java_in(resource_dir: Option<PathBuf>) -> Result<JavaSetup, String> {
    let exe = if cfg!(windows) { "java.exe" } else { "java" };
    let sep = if cfg!(windows) { ";" } else { ":" };
    let mut candidates: Vec<(PathBuf, PathBuf, PathBuf)> = Vec::new(); // (java, lib dir, classes dir)
    if let Some(res) = resource_dir {
        let base = res.join("mny-export");
        candidates.push((base.join("runtime").join("bin").join(exe), base.join("lib"), base.join("classes")));
    }
    let tools = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("..").join("..").join("tools");
    candidates.push((tools.join("jdk").join("bin").join(exe), tools.join("lib"), tools.join("mny-export").join("classes")));
    let dist = tools.join("mny-export").join("dist");
    candidates.push((dist.join("runtime").join("bin").join(exe), dist.join("lib"), dist.join("classes")));

    for (java, lib, classes) in candidates {
        if !java.exists() || !classes.join("MnyExport.class").exists() {
            continue;
        }
        let jars: Vec<String> = std::fs::read_dir(&lib)
            .map_err(|e| e.to_string())?
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "jar"))
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        if jars.is_empty() {
            continue;
        }
        let mut cp = jars.join(sep);
        cp.push_str(sep);
        cp.push_str(&classes.to_string_lossy());
        return Ok(JavaSetup { java, classpath: cp });
    }
    Err("MNY_TOOLS_MISSING".into())
}

fn json_to_bind<'q>(
    q: sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments>,
    v: &JsonValue,
) -> sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments> {
    match v {
        JsonValue::Null => q.bind(None::<i64>),
        JsonValue::Bool(b) => q.bind(i64::from(*b)),
        JsonValue::Number(n) => match n.as_i64() {
            Some(i) => q.bind(i),
            None => q.bind(n.as_f64().unwrap_or_default()),
        },
        JsonValue::String(s) => q.bind(s.clone()),
        JsonValue::Object(o) => match o.get("$b64").and_then(|b| b.as_str()) {
            Some(b) => q.bind(base64::engine::general_purpose::STANDARD.decode(b).unwrap_or_default()),
            None => q.bind(v.to_string()),
        },
        JsonValue::Array(_) => q.bind(v.to_string()),
    }
}

async fn open_pool(path: &Path) -> Result<SqlitePool, String> {
    SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(SqliteConnectOptions::new().filename(path).create_if_missing(true))
        .await
        .map_err(|e| e.to_string())
}

fn pools() -> &'static Mutex<HashMap<String, SqlitePool>> {
    static POOLS: OnceLock<Mutex<HashMap<String, SqlitePool>>> = OnceLock::new();
    POOLS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Exports `mny_path` and returns the path of the temporary SQLite file with the raw tables.
/// Errors: "MNY_TOOLS_MISSING", "MNY_PASSWORD" (wrong or missing password), or the exporter's text.
#[tauri::command]
pub async fn mny_export(app: AppHandle, mny_path: String, password: Option<String>) -> Result<String, String> {
    let setup = find_java(&app)?;
    let (db_path, pool) = export_to_raw(setup, mny_path, password).await?;
    let key = db_path.to_string_lossy().into_owned();
    pools().lock().map_err(|e| e.to_string())?.insert(key.clone(), pool);
    Ok(key)
}

async fn export_to_raw(setup: JavaSetup, mny_path: String, password: Option<String>) -> Result<(PathBuf, SqlitePool), String> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or_default();
    let work = std::env::temp_dir().join(format!("money-import-{stamp}"));
    let json_dir = work.join("raw");
    std::fs::create_dir_all(&json_dir).map_err(|e| e.to_string())?;

    // 1. Java exporter → JSONL (blocking, off the async runtime).
    let (java, cp, mny, out) = (setup.java, setup.classpath, mny_path.clone(), json_dir.clone());
    let output = tauri::async_runtime::spawn_blocking(move || {
        let mut cmd = Command::new(java);
        cmd.args(["-cp", &cp, "MnyExport", &mny, &out.to_string_lossy()]);
        if let Some(p) = password.filter(|p| !p.is_empty()) {
            cmd.env("MNY_PASSWORD", p);
        } else {
            cmd.env_remove("MNY_PASSWORD");
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        cmd.output()
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    if !output.status.success() {
        let _ = std::fs::remove_dir_all(&work);
        let text = format!("{}\n{}", String::from_utf8_lossy(&output.stderr), String::from_utf8_lossy(&output.stdout));
        if text.to_lowercase().contains("password") {
            return Err("MNY_PASSWORD".into());
        }
        let last = text.lines().map(str::trim).filter(|l| !l.is_empty()).take(3).collect::<Vec<_>>().join(" ");
        return Err(last);
    }

    // 2. JSONL → SQLite (raw tables, column list, views).
    let db_path = work.join("money_raw.sqlite");
    let loaded = async {
        let pool = open_pool(&db_path).await?;
        match fill_raw(&pool, &json_dir).await {
            Ok(()) => Ok(pool),
            Err(e) => {
                pool.close().await;
                Err(e)
            }
        }
    }
    .await;
    match loaded {
        Ok(pool) => {
            let _ = std::fs::remove_dir_all(&json_dir);
            Ok((db_path, pool))
        }
        Err(e) => {
            // The exported tables are readable: none of them stays behind when this fails.
            let _ = std::fs::remove_dir_all(&work);
            Err(e)
        }
    }
}

/// Loads the exporter's output in `json_dir` into the raw database: the tables, the list of
/// their columns and the views.
async fn fill_raw(pool: &SqlitePool, json_dir: &Path) -> Result<(), String> {
    let schema: Map<String, JsonValue> = serde_json::from_str(
        &std::fs::read_to_string(json_dir.join("schema.json")).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    let mut columns_rows: Vec<(String, String, String, i64)> = Vec::new();
    for (table, cols) in &schema {
        let cols = cols.as_array().cloned().unwrap_or_default();
        let names: Vec<String> = cols.iter().map(|c| c["name"].as_str().unwrap_or_default().to_string()).collect();
        let ddl = cols
            .iter()
            .map(|c| format!("{} {}", ident(c["name"].as_str().unwrap_or_default()), sqlite_type(c["type"].as_str().unwrap_or_default())))
            .collect::<Vec<_>>()
            .join(", ");
        let file = table_file(json_dir, table)?;
        sqlx::query(sqlx::AssertSqlSafe(format!("CREATE TABLE {} ({ddl})", ident(table))))
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
        for c in &cols {
            columns_rows.push((
                table.clone(),
                c["name"].as_str().unwrap_or_default().to_string(),
                c["type"].as_str().unwrap_or_default().to_string(),
                c["len"].as_i64().unwrap_or_default(),
            ));
        }
        let insert = format!(
            "INSERT INTO {} VALUES ({})",
            ident(table),
            names.iter().map(|_| "?").collect::<Vec<_>>().join(", ")
        );
        let file = std::fs::File::open(file).map_err(|e| e.to_string())?;
        for line in BufReader::new(file).lines() {
            let line = line.map_err(|e| e.to_string())?;
            if line.trim().is_empty() {
                continue;
            }
            let row: Map<String, JsonValue> = serde_json::from_str(&line).map_err(|e| e.to_string())?;
            let mut q = sqlx::query(sqlx::AssertSqlSafe(insert.clone()));
            for n in &names {
                q = json_to_bind(q, row.get(n).unwrap_or(&JsonValue::Null));
            }
            q.execute(&mut *tx).await.map_err(|e| e.to_string())?;
        }
    }
    sqlx::query("CREATE TABLE _columns (tbl TEXT, col TEXT, jet_type TEXT, len INTEGER)")
        .execute(&mut *tx)
        .await
        .map_err(|e| e.to_string())?;
    for (t, c, ty, len) in columns_rows {
        sqlx::query("INSERT INTO _columns VALUES (?, ?, ?, ?)")
            .bind(t).bind(c).bind(ty).bind(len)
            .execute(&mut *tx)
            .await
            .map_err(|e| e.to_string())?;
    }
    for stmt in VIEWS_SQL.split(";\n").map(str::trim) {
        let has_sql = stmt.lines().any(|l| !l.trim().is_empty() && !l.trim_start().starts_with("--"));
        if has_sql {
            sqlx::query(sqlx::AssertSqlSafe(stmt.to_string()))
                .execute(&mut *tx)
                .await
                .map_err(|e| format!("views.sql: {e}"))?;
        }
    }
    tx.commit().await.map_err(|e| e.to_string())
}

/// Reads from a raw file made by `mny_export`. Values keep their SQLite type; BLOBs come back as null.
#[tauri::command]
pub async fn raw_select(path: String, sql: String, params: Vec<JsonValue>) -> Result<Vec<Map<String, JsonValue>>, String> {
    let pool = pools().lock().map_err(|e| e.to_string())?.get(&path).cloned().ok_or("raw database is not open")?;
    let mut q = sqlx::query(sqlx::AssertSqlSafe(sql));
    for p in &params {
        q = json_to_bind(q, p);
    }
    let rows = q.fetch_all(&pool).await.map_err(|e| e.to_string())?;
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let mut m = Map::new();
        for (i, col) in row.columns().iter().enumerate() {
            let raw = row.try_get_raw(i).map_err(|e| e.to_string())?;
            let v = if raw.is_null() {
                JsonValue::Null
            } else {
                match raw.type_info().name() {
                    "INTEGER" => JsonValue::from(row.try_get::<i64, _>(i).map_err(|e| e.to_string())?),
                    "REAL" => JsonValue::from(row.try_get::<f64, _>(i).map_err(|e| e.to_string())?),
                    "TEXT" => JsonValue::from(row.try_get::<String, _>(i).map_err(|e| e.to_string())?),
                    _ => JsonValue::Null,
                }
            };
            m.insert(col.name().to_string(), v);
        }
        out.push(m);
    }
    Ok(out)
}

/// How long an import's folder is left alone: one that still runs in another window is younger.
const LEFTOVER_AFTER_MS: u128 = 60 * 60 * 1000;

/// Whether `name` is the temporary folder of an import that started more than an hour before `now_ms`.
fn is_leftover(name: &str, now_ms: u128) -> bool {
    name.strip_prefix("money-import-")
        .and_then(|stamp| stamp.parse::<u128>().ok())
        .is_some_and(|stamp| now_ms.saturating_sub(stamp) > LEFTOVER_AFTER_MS)
}

/// Removes what an interrupted import left in the temporary folder: the raw tables of a Money
/// file are readable, whether or not the app's own database has a password. `own`: also the
/// imports of this run that are still open (the app is closing).
pub fn clear_leftovers(own: bool) {
    if own {
        let open: Vec<(String, SqlitePool)> = pools().lock().map(|mut p| p.drain().collect()).unwrap_or_default();
        for (path, pool) in open {
            tauri::async_runtime::block_on(pool.close());
            if let Some(dir) = Path::new(&path).parent()
                && dir.file_name().is_some_and(|n| n.to_string_lossy().starts_with("money-import-"))
            {
                let _ = std::fs::remove_dir_all(dir);
            }
        }
    }
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or_default();
    for entry in std::fs::read_dir(std::env::temp_dir()).into_iter().flatten().flatten() {
        if entry.file_name().to_str().is_some_and(|name| is_leftover(name, now)) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// Closes and deletes a raw file made by `mny_export`.
#[tauri::command]
pub async fn raw_close(path: String) -> Result<(), String> {
    let pool = pools().lock().map_err(|e| e.to_string())?.remove(&path);
    if let Some(pool) = pool {
        pool.close().await;
    }
    if let Some(dir) = Path::new(&path).parent() {
        if dir.file_name().is_some_and(|n| n.to_string_lossy().starts_with("money-import-")) {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Exports the repository's Money2023.mny (when present) and keeps the raw file in
    /// target/mny-test-raw.sqlite, for `pnpm run import-mny <that file> <out.db>` to check.
    #[test]
    fn plain_paths() {
        assert_eq!(plain_path(Path::new(r"\\?\C:\Users\x\Money")), PathBuf::from(r"C:\Users\x\Money"));
        assert_eq!(plain_path(Path::new(r"\\?\UNC\server\share\m")), PathBuf::from(r"\\server\share\m"));
        assert_eq!(plain_path(Path::new(r"C:\plain")), PathBuf::from(r"C:\plain"));
    }

    #[test]
    fn only_old_import_folders_are_leftovers() {
        let now = 1_800_000_000_000;
        assert!(is_leftover("money-import-1799990000000", now));
        // Started a minute ago: perhaps still running in another window.
        assert!(!is_leftover(&format!("money-import-{}", now - 60_000), now));
        assert!(!is_leftover(&format!("money-import-{}", now + 5_000), now));
        // Not an import's folder, whatever its age.
        for name in ["money-import-test-1234", "money-import-", "money-assistant-view", "money-import-12x", "other"] {
            assert!(!is_leftover(name, now), "{name}");
        }
    }

    #[test]
    fn names_from_the_file_stay_names() {
        let dir = Path::new("out");
        assert_eq!(table_file(dir, "TRN").unwrap(), dir.join("TRN.jsonl"));
        assert_eq!(table_file(dir, "Tax Rate Custom Pool").unwrap(), dir.join("Tax Rate Custom Pool.jsonl"));
        for name in ["", ".", "..", "../x", "..\\x", "a/b", "a\\b", "C:x", "a\nb"] {
            assert!(table_file(dir, name).is_err(), "{name:?}");
        }

        // A name that tries to end the statement and start another one makes one odd table.
        let table = "T\" (a); CREATE TABLE other (a); --";
        let column = "c\" INTEGER); CREATE TABLE other (a); --";
        let names: Vec<String> = tauri::async_runtime::block_on(async {
            let pool = SqlitePoolOptions::new().max_connections(1).connect("sqlite::memory:").await.unwrap();
            sqlx::query(sqlx::AssertSqlSafe(format!("CREATE TABLE {} ({} INTEGER)", ident(table), ident(column)))).execute(&pool).await.unwrap();
            sqlx::query(sqlx::AssertSqlSafe(format!("INSERT INTO {} VALUES (?)", ident(table)))).bind(1).execute(&pool).await.unwrap();
            sqlx::query_scalar("SELECT name FROM sqlite_master UNION ALL SELECT name FROM pragma_table_info(?)").bind(table).fetch_all(&pool).await.unwrap()
        });
        assert_eq!(names, [table, column]);
    }

    #[test]
    fn exports_the_sample_file() {
        let mny = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../Money2023.mny");
        let Ok(setup) = find_java_in(None) else { return };
        if !mny.exists() {
            return;
        }
        let (path, pool) = tauri::async_runtime::block_on(export_to_raw(setup, mny.to_string_lossy().into_owned(), None))
            .expect("export");
        let n: i64 = tauri::async_runtime::block_on(sqlx::query_scalar("SELECT count(*) FROM TRN").fetch_one(&pool)).unwrap();
        assert!(n > 1000, "TRN rows: {n}");
        let views: i64 = tauri::async_runtime::block_on(
            sqlx::query_scalar("SELECT count(*) FROM sqlite_master WHERE type = 'view'").fetch_one(&pool),
        )
        .unwrap();
        assert!(views >= 8, "views: {views}");
        tauri::async_runtime::block_on(pool.close());
        let keep = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target").join("mny-test-raw.sqlite");
        std::fs::copy(&path, &keep).unwrap();
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }
}
