//! In place of a cloud account on iPhone and iPad, where signing in does not exist yet: the app
//! offers no cloud there (src/sync.ts), and these answers are for anything that still asks.

use tauri::AppHandle;

const MISSING: &str = "Prijava u oblak na ovom uređaju još nije moguća.";

pub fn available() -> bool {
    false
}

pub async fn token(_app: &AppHandle, _refused: Option<&str>) -> Result<String, String> {
    Err(MISSING.into())
}

pub async fn account(_app: &AppHandle) -> Result<Option<String>, String> {
    Ok(None)
}

pub async fn sign_in(_app: &AppHandle, _expected: Option<String>) -> Result<String, String> {
    Err(MISSING.into())
}

pub fn cancel_sign_in() {}

pub async fn sign_out(_app: &AppHandle) -> Result<(), String> {
    Ok(())
}
