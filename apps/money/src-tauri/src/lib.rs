mod backup;
mod batch;
mod gmail;
mod links;
mod mny;
mod ocr;
mod prefs;
mod quotes;
mod sync;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::new().build())
        .plugin(tauri_plugin_dialog::init());
    // Updates from GitHub Releases: checked and installed from Settings (desktop only).
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());
    builder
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
            ocr::bill_ocr,
            ocr::receipt_ocr,
            prefs::prefs_load,
            prefs::prefs_save,
            links::open_project_page,
            sync::sync_list,
            sync::sync_read_text,
            sync::sync_write_text,
            sync::sync_remove,
            sync::sync_put_file,
            sync::sync_get_file,
            sync::sync_temp_path,
            sync::sync_device_name,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
