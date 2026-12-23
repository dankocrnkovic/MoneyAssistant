// Receipt photos read by an AI provider with the user's own key (docs/10-ai-api.md).
mod ai;
// Updates of the Android app from GitHub Releases (the Tauri updater is desktop only).
#[cfg(any(target_os = "android", test))]
mod apk_update;
mod backup;
mod batch;
mod bills;
// Password protection of the database, sync and bills (docs/09-zastita-lozinkom.md).
mod crypt;
mod files;
// Desktop only (docs/07-android.md): Gmail sign-in (loopback redirect, OS credential store),
// the .mny import (Java + mdbtools) and opening pages in the system browser.
#[cfg(desktop)]
mod gmail;
#[cfg(desktop)]
mod links;
#[cfg(desktop)]
mod mny;
mod ocr;
// The sync folder in OneDrive through Microsoft Graph (Android; the desktop uses the folder on disk).
#[cfg(any(target_os = "android", test))]
mod onedrive;
mod prefs;
mod quotes;
mod secrets;
mod sync;
mod vault;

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
    #[cfg(target_os = "android")]
    let builder = builder.plugin(apk_update::init()).plugin(onedrive::init()).plugin(ocr::mlkit::init()).plugin(secrets::init());
    builder
        .invoke_handler(tauri::generate_handler![
            vault::db_open, vault::db_unlock, vault::db_check_password, vault::db_protect, vault::db_unprotect,
            vault::db_snapshot, vault::db_from_snapshot, vault::sync_unlock, vault::new_password,
            files::bills_convert, files::files_state, files::file_accept, files::receipt_save, files::receipts_prune,
            batch::db_batch, quotes::http_get, backup::prune_backups,
            #[cfg(desktop)]
            mny::mny_export,
            #[cfg(desktop)]
            mny::raw_select,
            #[cfg(desktop)]
            mny::raw_close,
            #[cfg(desktop)]
            gmail::gmail_connect,
            #[cfg(desktop)]
            gmail::gmail_status,
            #[cfg(desktop)]
            gmail::gmail_labels,
            #[cfg(desktop)]
            gmail::gmail_disconnect,
            #[cfg(desktop)]
            gmail::gmail_scan,
            bills::bill_pdf,
            #[cfg(desktop)]
            bills::bill_open,
            bills::bill_import,
            ocr::bill_ocr,
            ocr::receipt_ocr,
            prefs::prefs_load,
            prefs::prefs_save,
            #[cfg(desktop)]
            links::open_project_page,
            ai::ai_providers,
            ai::ai_key_save,
            ai::ai_key_delete,
            ai::ai_key_check,
            ai::ai_ask,
            sync::sync_list,
            sync::sync_read_text,
            sync::sync_write_text,
            sync::sync_remove,
            sync::sync_put_file,
            sync::sync_get_file,
            sync::sync_temp_path,
            sync::sync_device_name,
            sync::sync_default_folder,
            sync::sync_make_folder,
            #[cfg(target_os = "android")]
            apk_update::apk_update_check,
            #[cfg(target_os = "android")]
            apk_update::apk_update_install,
            #[cfg(target_os = "android")]
            ocr::receipt_ocr_data,
            #[cfg(target_os = "android")]
            onedrive::onedrive_list,
            #[cfg(target_os = "android")]
            onedrive::onedrive_read_text,
            #[cfg(target_os = "android")]
            onedrive::onedrive_write_text,
            #[cfg(target_os = "android")]
            onedrive::onedrive_remove,
            #[cfg(target_os = "android")]
            onedrive::onedrive_put_file,
            #[cfg(target_os = "android")]
            onedrive::onedrive_get_file,
            #[cfg(target_os = "android")]
            onedrive::onedrive_account,
            #[cfg(target_os = "android")]
            onedrive::onedrive_sign_in,
            #[cfg(target_os = "android")]
            onedrive::onedrive_sign_out,
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_, event| {
            // Readable copies of sealed bills opened in another program: also those a crash left.
            if matches!(event, tauri::RunEvent::Ready | tauri::RunEvent::Exit) {
                files::clear_views();
            }
        });
}
