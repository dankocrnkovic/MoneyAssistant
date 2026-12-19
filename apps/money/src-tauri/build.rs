fn main() {
    gmail_client();
    tauri_build::build()
}

/// Builds the app's Google OAuth client (Gmail for bills, src/gmail.rs) into the binary when
/// `google-client.json` is present: the file Google Cloud Console downloads for a "Desktop app"
/// client. The file is not in git (.gitignore); without it the user enters a client in Settings.
/// For installed apps Google does not treat the client secret as a secret.
fn gmail_client() {
    const FILE: &str = "google-client.json";
    println!("cargo:rerun-if-changed={FILE}");
    let Ok(json) = std::fs::read_to_string(FILE) else { return };
    let (Some(id), Some(secret)) = (json_string(&json, "client_id"), json_string(&json, "client_secret")) else {
        println!("cargo:warning={FILE}: client_id or client_secret not found");
        return;
    };
    println!("cargo:rustc-env=MONEY_GMAIL_CLIENT_ID={id}");
    println!("cargo:rustc-env=MONEY_GMAIL_CLIENT_SECRET={secret}");
}

/// The string value of `"key": "value"` in a small JSON file (no escapes in OAuth client values).
fn json_string(json: &str, key: &str) -> Option<String> {
    let after_key = &json[json.find(&format!("\"{key}\""))? + key.len() + 2..];
    let after_colon = after_key.trim_start().strip_prefix(':')?.trim_start().strip_prefix('"')?;
    let value = &after_colon[..after_colon.find('"')?];
    (!value.is_empty() && !value.contains('\\')).then(|| value.to_string())
}
