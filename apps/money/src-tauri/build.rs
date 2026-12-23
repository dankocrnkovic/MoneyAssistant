fn main() {
    google_client("google-client.json", "MONEY_GMAIL");
    google_client("google-drive-client.json", "MONEY_DRIVE");
    tauri_build::build()
}

/// Builds one of the app's Google OAuth clients into the binary when its file is present: the file
/// Google Cloud Console downloads for a "Desktop app" client. One is for bills from Gmail
/// (src/gmail.rs; without it the user enters a client in Settings), the other for the sync folder
/// in Google Drive (src/google.rs; without it Google Drive is not offered). The files are not in
/// git (.gitignore). For installed apps Google does not treat the client secret as a secret.
fn google_client(file: &str, name: &str) {
    println!("cargo:rerun-if-changed={file}");
    let Ok(json) = std::fs::read_to_string(file) else { return };
    let (Some(id), Some(secret)) = (json_string(&json, "client_id"), json_string(&json, "client_secret")) else {
        println!("cargo:warning={file}: client_id or client_secret not found");
        return;
    };
    println!("cargo:rustc-env={name}_CLIENT_ID={id}");
    println!("cargo:rustc-env={name}_CLIENT_SECRET={secret}");
}

/// The string value of `"key": "value"` in a small JSON file (no escapes in OAuth client values).
fn json_string(json: &str, key: &str) -> Option<String> {
    let after_key = &json[json.find(&format!("\"{key}\""))? + key.len() + 2..];
    let after_colon = after_key.trim_start().strip_prefix(':')?.trim_start().strip_prefix('"')?;
    let value = &after_colon[..after_colon.find('"')?];
    (!value.is_empty() && !value.contains('\\')).then(|| value.to_string())
}
