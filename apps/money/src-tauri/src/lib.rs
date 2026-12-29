// The account of the sync folder's cloud on a computer: sign-in in the browser, tokens.
#[cfg(any(desktop, target_os = "ios"))]
#[cfg_attr(target_os = "ios", allow(dead_code))]
mod account;
// Receipt photos read by an AI provider with the user's own key.
mod ai;
// Updates of the Android app from GitHub Releases (the Tauri updater is desktop only).
#[cfg(any(target_os = "android", test))]
mod apk_update;
mod backup;
mod batch;
mod bills;
mod crash;
// Password protection of the database, sync and bills.
mod crypt;
mod files;
// The sync folder in Google Drive.
mod gdrive;
#[cfg(target_os = "ios")]
mod ios;
#[cfg(any(target_os = "macos", test))]
mod keychain;
// Bills from Gmail, with a sign-in of its own (Google Play services on Android).
mod gmail;
// What tells the two Google sign-ins apart.
mod google_scopes;
// Microsoft Graph, for OneDrive and Outlook.com.
mod graph;
// Sign-in to Google for Google Drive (Google Play services on Android).
#[cfg(any(desktop, target_os = "ios"))]
mod google;
#[cfg(desktop)]
mod links;
// Bills from mail: what Gmail and Outlook.com have in common.
mod mail;
// Desktop only: the .mny import (Java + mdbtools) and opening pages in the system browser (links).
#[cfg(desktop)]
mod mny;
// Sign-in to Microsoft for OneDrive (MSAL on Android) and Outlook.com.
#[cfg(any(desktop, target_os = "ios"))]
mod microsoft;
// Sign-in in the system browser, for all of these.
#[cfg(any(desktop, target_os = "ios"))]
#[cfg_attr(target_os = "ios", allow(dead_code))]
mod oauth;
mod ocr;
// The sync folder in OneDrive through Microsoft Graph.
mod onedrive;
// Bills from Outlook.com mail through Microsoft Graph (desktop only).
#[cfg(desktop)]
mod outlook;
mod prefs;
mod quotes;
mod secrets;
mod sync;
mod theme;
mod vault;
// Sign-in on iPhone and iPad: Apple's sheet over the app.
#[cfg(target_os = "ios")]
mod web_sign_in;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    crash::close_on_panic();
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::new().build())
        .plugin(tauri_plugin_dialog::init());
    // Updates from GitHub Releases: checked and installed from Settings (desktop only).
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());
    #[cfg(target_os = "android")]
    let builder = builder.plugin(apk_update::init()).plugin(onedrive::init()).plugin(gdrive::init()).plugin(gmail::init()).plugin(ocr::mlkit::init()).plugin(secrets::init()).plugin(theme::init());
    #[cfg(target_os = "ios")]
    let builder = builder.plugin(ios::init());
    builder
        .invoke_handler(tauri::generate_handler![
            vault::db_open, vault::db_unlock, vault::db_check_password, vault::db_protect, vault::db_unprotect,
            vault::db_snapshot, vault::db_from_snapshot, vault::sync_unlock, vault::new_password,
            files::bills_convert, files::files_state, files::file_accept, files::receipt_save, files::receipts_prune,
            batch::db_batch, quotes::http_get, backup::prune_backups, backup::backup_exists,
            #[cfg(desktop)]
            mny::mny_export,
            #[cfg(desktop)]
            mny::raw_select,
            #[cfg(desktop)]
            mny::raw_close,
            gmail::gmail_connect,
            gmail::gmail_status,
            gmail::gmail_cancel_connect,
            gmail::gmail_labels,
            gmail::gmail_disconnect,
            gmail::gmail_scan,
            #[cfg(desktop)]
            outlook::outlook_accounts,
            #[cfg(desktop)]
            outlook::outlook_connect,
            #[cfg(desktop)]
            outlook::outlook_cancel_connect,
            #[cfg(desktop)]
            outlook::outlook_disconnect,
            #[cfg(desktop)]
            outlook::outlook_folders,
            #[cfg(desktop)]
            outlook::outlook_scan,
            mail::mail_discard,
            bills::bill_pdf,
            #[cfg(desktop)]
            bills::bill_open,
            bills::bill_import,
            bills::bill_import_data,
            ocr::bill_ocr,
            ocr::receipt_ocr,
            prefs::prefs_load,
            prefs::prefs_save,
            theme::app_theme,
            #[cfg(desktop)]
            links::open_project_page,
            ai::ai_providers,
            ai::ai_key_save,
            ai::ai_key_delete,
            ai::ai_key_sync,
            ai::ai_key_check,
            ai::ai_models,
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
            #[cfg(target_os = "android")]
            apk_update::apk_update_check,
            #[cfg(target_os = "android")]
            apk_update::apk_update_install,
            #[cfg(target_os = "android")]
            ocr::receipt_ocr_data,
            onedrive::onedrive_list,
            onedrive::onedrive_read_text,
            onedrive::onedrive_write_text,
            onedrive::onedrive_remove,
            onedrive::onedrive_put_file,
            onedrive::onedrive_get_file,
            onedrive::onedrive_account,
            onedrive::onedrive_sign_in,
            onedrive::onedrive_cancel_sign_in,
            onedrive::onedrive_sign_out,
            gdrive::gdrive_list,
            gdrive::gdrive_read_text,
            gdrive::gdrive_write_text,
            gdrive::gdrive_remove,
            gdrive::gdrive_put_file,
            gdrive::gdrive_get_file,
            gdrive::gdrive_available,
            gdrive::gdrive_account,
            gdrive::gdrive_sign_in,
            gdrive::gdrive_cancel_sign_in,
            gdrive::gdrive_sign_out,
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_, event| {
            // Readable copies of sealed bills opened in another program: also those a crash left.
            if matches!(event, tauri::RunEvent::Ready | tauri::RunEvent::Exit) {
                files::clear_views();
            }
            // The readable tables of an import from Money that did not finish: at the start those
            // of an earlier run, at the end also this run's. The import is only in the desktop app.
            #[cfg(desktop)]
            match event {
                tauri::RunEvent::Ready => mny::clear_leftovers(false),
                tauri::RunEvent::Exit => mny::clear_leftovers(true),
                _ => {}
            }
        });
}
