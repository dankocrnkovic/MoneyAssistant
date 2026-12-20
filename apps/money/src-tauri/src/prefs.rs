//! A copy of the app's own settings (which database is open, backups, Gmail labels, language) in
//! a file in the app's config folder (%APPDATA%\hr.money.app\prefs.json). The web view keeps them
//! in its local storage, which WebView2 may start over empty (a damaged or locked store), and then
//! the app would ask for the database again: src/prefs.ts puts them back from this file.

use tauri::Manager;

fn prefs_file(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("prefs.json"))
}

/// The saved settings (a JSON object), or None before the first save.
#[tauri::command]
pub fn prefs_load(app: tauri::AppHandle) -> Result<Option<String>, String> {
    match std::fs::read_to_string(prefs_file(&app)?) {
        Ok(json) => Ok(Some(json)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Saves the settings (a JSON object) whole: written next to the file, then moved over it, so an
/// interrupted save leaves the previous copy.
#[tauri::command]
pub fn prefs_save(app: tauri::AppHandle, json: String) -> Result<(), String> {
    if !serde_json::from_str::<serde_json::Value>(&json).map_err(|e| e.to_string())?.is_object() {
        return Err("Settings must be a JSON object.".into());
    }
    let file = prefs_file(&app)?;
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = file.with_extension("json.tmp");
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &file).map_err(|e| e.to_string())
}
