//! Atomic multi-statement writes on top of tauri-plugin-sql.
//!
//! The plugin's `execute` runs each statement on an arbitrary pooled connection, so
//! BEGIN/COMMIT from JavaScript is not reliable. `db_batch` runs a list of statements in a
//! single sqlx transaction on the plugin's own pool: either all succeed or none do.

use serde::Deserialize;
use serde_json::Value as JsonValue;
use tauri::State;
use tauri_plugin_sql::{DbInstances, DbPool};

#[derive(Deserialize)]
pub struct Statement {
    sql: String,
    #[serde(default)]
    params: Vec<JsonValue>,
}

#[tauri::command]
pub async fn db_batch(
    db: String,
    statements: Vec<Statement>,
    instances: State<'_, DbInstances>,
) -> Result<(), String> {
    let instances = instances.0.read().await;
    let pool = instances
        .get(&db)
        .ok_or_else(|| format!("database {db} is not loaded"))?;
    #[allow(irrefutable_let_patterns)]
    let DbPool::Sqlite(pool) = pool else {
        return Err("db_batch supports only SQLite".into());
    };

    let mut tx = pool.begin().await.map_err(|e| e.to_string())?;
    for st in statements {
        let mut query = sqlx::query(sqlx::AssertSqlSafe(st.sql));
        for value in st.params {
            query = match value {
                JsonValue::Null => query.bind(None::<i64>),
                JsonValue::Bool(b) => query.bind(b),
                JsonValue::String(s) => query.bind(s),
                // Keep integers (cents) as INTEGER; the plugin binds every number as f64.
                JsonValue::Number(n) => match n.as_i64() {
                    Some(i) => query.bind(i),
                    None => query.bind(n.as_f64().unwrap_or_default()),
                },
                other => query.bind(other.to_string()),
            };
        }
        query.execute(&mut *tx).await.map_err(|e| e.to_string())?;
    }
    tx.commit().await.map_err(|e| e.to_string())
}
