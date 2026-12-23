//! Keeps the backup folder tidy: deletes the oldest backups of a database beyond `keep`.
//! Only files named `<prefix>YYYYMMDD-HHMMSS.db` are touched.

use std::fs;
use std::path::Path;

fn is_backup_name(name: &str, prefix: &str) -> bool {
    let Some(rest) = name.strip_prefix(prefix) else { return false };
    let Some(stamp) = rest.strip_suffix(".db") else { return false };
    let b = stamp.as_bytes();
    b.len() == 15 && b[8] == b'-' && b.iter().enumerate().all(|(i, c)| i == 8 || c.is_ascii_digit())
}

/// Whether a backup made earlier is still there (the user may have deleted or moved it).
#[tauri::command]
pub fn backup_exists(path: String) -> bool {
    fs::metadata(path).map(|m| m.is_file() && m.len() > 0).unwrap_or(false)
}

#[tauri::command]
pub fn prune_backups(dir: String, prefix: String, keep: usize) -> Result<usize, String> {
    if prefix.is_empty() || prefix.contains(['/', '\\']) {
        return Err("Neispravan naziv kopije.".into());
    }
    let mut names: Vec<String> = fs::read_dir(Path::new(&dir))
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| is_backup_name(n, &prefix))
        .collect();
    // The timestamp sorts chronologically; newest first.
    names.sort_unstable_by(|a, b| b.cmp(a));
    let mut deleted = 0;
    for name in names.iter().skip(keep.max(1)) {
        if fs::remove_file(Path::new(&dir).join(name)).is_ok() {
            deleted += 1;
        }
    }
    Ok(deleted)
}
