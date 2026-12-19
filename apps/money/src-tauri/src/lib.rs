mod backup;
mod batch;
mod gmail;
mod mny;
mod quotes;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            batch::db_batch, quotes::http_get, backup::prune_backups,
            mny::mny_export,
            mny::raw_select,
            mny::raw_close,
            gmail::gmail_connect,
            gmail::gmail_status,
            gmail::gmail_labels,
            gmail::gmail_disconnect,
            gmail::gmail_scan,
            gmail::bill_pdf,
            gmail::bill_open,
            gmail::bill_import,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
