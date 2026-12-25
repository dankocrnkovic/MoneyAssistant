//! The sync folder on disk, for a computer that does not reach a cloud directly (onedrive.rs,
//! gdrive.rs): a folder that another program keeps in step with a cloud or a server. The sync logic is in
//! packages/db/src/sync.ts; these commands only list, read and write its files.
//!
//! Paths are relative to the folder and checked, so nothing outside it can be touched. Files are
//! written to a temporary name first and then renamed, so a reader never sees half a file.

use std::fs;
use std::path::{Path, PathBuf};

/// `dir` joined with a relative path of plain names (letters, digits, '.', '-', '_').
fn resolve(dir: &str, rel: &str) -> Result<PathBuf, String> {
    let base = Path::new(dir);
    if !base.is_absolute() {
        return Err("Mapa za sinkronizaciju mora biti puni put.".into());
    }
    let mut out = base.to_path_buf();
    for part in rel.split('/').filter(|p| !p.is_empty()) {
        let ok = part != "." && part != ".."
            && part.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
        if !ok {
            return Err(format!("Neispravan naziv u mapi za sinkronizaciju: {part}"));
        }
        out.push(part);
    }
    Ok(out)
}

fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = target.with_extension(format!(
        "{}.tmp",
        target.extension().and_then(|e| e.to_str()).unwrap_or("")
    ));
    fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    fs::rename(&tmp, target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

#[tauri::command]
pub fn sync_list(dir: String, rel: String) -> Result<Vec<String>, String> {
    let path = resolve(&dir, &rel)?;
    let Ok(entries) = fs::read_dir(&path) else { return Ok(vec![]) };
    Ok(entries
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().into_string().ok())
        .collect())
}

/// With `key` (a key's id, src/vault.rs) the file is unsealed; None also when it was sealed with
/// another key.
#[tauri::command]
pub fn sync_read_text(app: tauri::AppHandle, dir: String, rel: String, key: Option<String>) -> Result<Option<String>, String> {
    match fs::read(resolve(&dir, &rel)?) {
        Ok(bytes) => crate::vault::unseal_text(&app, &rel, bytes, key.as_deref()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub fn sync_write_text(app: tauri::AppHandle, dir: String, rel: String, text: String, key: Option<String>) -> Result<(), String> {
    write_atomic(&resolve(&dir, &rel)?, &crate::vault::seal_text(&app, &rel, text, key.as_deref())?)
}

#[tauri::command]
pub fn sync_remove(dir: String, rel: String) -> Result<(), String> {
    match fs::remove_file(resolve(&dir, &rel)?) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Copies a local file into the folder. Without `keep` it is a temporary one (a snapshot) and is
/// deleted, also when copying fails.
#[tauri::command]
pub fn sync_put_file(dir: String, rel: String, local: String, keep: bool) -> Result<(), String> {
    let result = resolve(&dir, &rel).and_then(|target| write_atomic(&target, &fs::read(&local).map_err(|e| e.to_string())?));
    if !keep {
        let _ = fs::remove_file(&local);
    }
    result
}

/// Copies a file from the folder to a local path (a new database made from a snapshot).
#[tauri::command]
pub fn sync_get_file(dir: String, rel: String, local: String) -> Result<(), String> {
    let bytes = fs::read(resolve(&dir, &rel)?).map_err(|e| e.to_string())?;
    save_download(&local, &bytes)
}

/// Saves a file from the sync folder to a local path, whole or not at all.
pub fn save_download(local: &str, bytes: &[u8]) -> Result<(), String> {
    write_atomic(Path::new(local), bytes)
}

/// A path in the system's temp folder for a snapshot; the file does not exist yet. On Android
/// the app's cache folder: the system temp folder is not the app's to write.
#[tauri::command]
pub fn sync_temp_path(app: tauri::AppHandle, name: String) -> Result<String, String> {
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')) {
        return Err("Neispravan naziv.".into());
    }
    #[cfg(target_os = "android")]
    let dir = {
        use tauri::Manager;
        let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?;
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        dir
    };
    #[cfg(not(target_os = "android"))]
    let dir = {
        let _ = &app;
        std::env::temp_dir()
    };
    let path = dir.join(name);
    let _ = fs::remove_file(&path);
    path.into_os_string().into_string().map_err(|_| "Neispravan put.".into())
}

/// `Apps/Money Assistant` in the personal OneDrive on this computer's disk: the folder that
/// onedrive.rs reaches directly. A database that syncs through it can change over. None when the
/// OneDrive program is not set up here.
#[tauri::command]
pub fn sync_default_folder() -> Option<String> {
    let mut roots: Vec<PathBuf> = ["OneDriveConsumer", "OneDrive"]
        .iter()
        .filter_map(|v| std::env::var_os(v).map(PathBuf::from))
        .collect();
    // macOS: the OneDrive app keeps a personal account here.
    if let Some(home) = std::env::var_os("HOME") {
        roots.push(Path::new(&home).join("Library/CloudStorage/OneDrive-Personal"));
    }
    roots
        .into_iter()
        .find(|r| r.is_dir())
        .map(|r| r.join("Apps").join("Money Assistant").to_string_lossy().into_owned())
}

/// The computer's name, shown to other devices in the sync folder; on Android the phone's model.
#[tauri::command]
pub fn sync_device_name() -> String {
    #[cfg(target_os = "android")]
    {
        let prop = |name: &str| {
            std::process::Command::new("getprop").arg(name).output().ok()
                .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
                .filter(|v| !v.is_empty())
        };
        // A market name ("Galaxy S23") where the phone has one, else maker and model ("Samsung SM-S911B").
        if let Some(name) = prop("ro.product.marketname").or_else(|| prop("ro.product.vendor.marketname")) {
            return name;
        }
        if let Some(model) = prop("ro.product.model") {
            let maker = prop("ro.product.manufacturer").unwrap_or_default();
            let mut chars = maker.chars();
            let maker = chars.next().map(|c| c.to_uppercase().chain(chars).collect::<String>()).unwrap_or_default();
            return if maker.is_empty() || model.to_lowercase().starts_with(&maker.to_lowercase()) { model } else { format!("{maker} {model}") };
        }
    }
    // "iPad" or "iPhone": iOS tells an app no more. A command without `async` runs on the main thread.
    #[cfg(target_os = "ios")]
    {
        objc2::MainThreadMarker::new()
            .map_or_else(|| "iPad / iPhone".into(), |mtm| objc2_ui_kit::UIDevice::currentDevice(mtm).model().to_string())
    }
    #[cfg(not(target_os = "ios"))]
    {
        std::env::var("COMPUTERNAME")
            .or_else(|_| std::env::var("HOSTNAME"))
            .unwrap_or_else(|_| "Desktop".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_paths_inside_the_folder() {
        let dir = std::env::temp_dir().to_string_lossy().into_owned();
        assert!(resolve(&dir, "replicas/abc/000001-000002.jsonl").is_ok());
        assert!(resolve(&dir, "../x").is_err());
        assert!(resolve(&dir, "a/../../x").is_err());
        assert!(resolve(&dir, "C:\\x").is_err());
        assert!(resolve("relative", "x").is_err());
    }
}
