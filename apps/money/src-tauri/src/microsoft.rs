//! Sign-in to the user's personal Microsoft account on a computer, for the OneDrive sync folder
//! (onedrive.rs): in the system browser (oauth.rs), with the same app registration as the Android
//! app, where MSAL does this (MsalPlugin.kt).
//!
//! The refresh token stays on this computer, in a file in the app's config folder sealed with a
//! key from the operating system's secret store: a Microsoft token can be longer than Windows
//! Credential Manager takes (2560 bytes). It never reaches the web view, the database or the
//! sync folder. The access token is in memory only.

use crate::oauth::{Loopback, Request, Texts};
use crate::{crypt, secrets};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};
use tauri::async_runtime::Mutex;
use tauri::{AppHandle, Manager};

/// The app registration in Microsoft Entra, not secret; the same id as in msal_config.json.
const CLIENT_ID: &str = "2676b8df-1ad4-4a0d-9c64-ab9e84f34903";
/// Personal accounts only, like the Android app.
const AUTH_URL: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize";
const TOKEN_URL: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/token";
const SCOPE: &str = "Files.ReadWrite offline_access openid profile";
const TEXTS: Texts = Texts { provider: "Microsoft", done: "OneDrive je povezan s aplikacijom Money Assistant. Možeš zatvoriti ovu karticu." };

pub const NOT_SIGNED_IN: &str = "Nisi prijavljen u OneDrive.";
const EXPIRED: &str = "Prijava u OneDrive je istekla. Ponovno se prijavi u Postavkama.";
/// What the token file is sealed for (crypt::seal).
const CONTEXT: &str = "onedrive sign-in";

#[derive(Serialize, Deserialize, PartialEq, Debug)]
struct Stored {
    refresh_token: String,
    account: String,
}

struct Access {
    token: String,
    until: SystemTime,
}

/// The access token. The lock is held while it is renewed: Microsoft gives a new refresh token
/// each time, and two renewals at once could save the older one.
static ACCESS: Mutex<Option<Access>> = Mutex::const_new(None);

/// The number of the sign-in that waits for the browser; a newer one, or cancelling, ends it.
static SIGN_IN: AtomicU64 = AtomicU64::new(0);

// ---------- the token on this computer ----------

fn file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("onedrive.bin"))
}

/// The development build has its own config folder, so it needs its own key too.
fn key_name(app: &AppHandle) -> String {
    format!("onedrive {}", app.config().identifier)
}

fn load(app: &AppHandle) -> Result<Option<Stored>, String> {
    let bytes = match std::fs::read(file(app)?) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    // A file whose key is gone, or that is damaged, is a sign-in lost: the user signs in again.
    let Some(key) = secrets::get(app, &key_name(app))?.and_then(|s| crypt::key_from_hex(&s)) else { return Ok(None) };
    Ok(unseal(&key, &bytes))
}

fn seal(key: &crypt::Key, stored: &Stored) -> Result<Vec<u8>, String> {
    crypt::seal(key, CONTEXT, &serde_json::to_vec(stored).map_err(|e| e.to_string())?)
}

fn unseal(key: &crypt::Key, bytes: &[u8]) -> Option<Stored> {
    serde_json::from_slice(&crypt::open(key, CONTEXT, bytes).ok()?).ok()
}

fn save(app: &AppHandle, stored: &Stored) -> Result<(), String> {
    let name = key_name(app);
    let key = match secrets::get(app, &name)?.and_then(|s| crypt::key_from_hex(&s)) {
        Some(key) => key,
        None => {
            let key = crypt::random_key()?;
            secrets::set(app, &name, &crypt::hex(key.as_slice()))?;
            key
        }
    };
    let file = file(app)?;
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    // Written next to the file, then moved over it: an interrupted save leaves the previous one.
    let tmp = file.with_extension("tmp");
    std::fs::write(&tmp, seal(&key, stored)?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &file).map_err(|e| e.to_string())
}

// ---------- tokens ----------

/// POSTs to Microsoft's token address; the OAuth error code as Err(Some), no connection as Err(None).
async fn post(form: &[(&str, &str)]) -> Result<Value, (Option<String>, String)> {
    let offline = |e: reqwest::Error| (None, format!("OneDrive nije dostupan: {e}"));
    let http = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().map_err(offline)?;
    let res = http.post(TOKEN_URL).form(form).send().await.map_err(offline)?;
    let status = res.status();
    let json: Value = serde_json::from_str(&res.text().await.map_err(offline)?).unwrap_or(Value::Null);
    if status.is_success() {
        return Ok(json);
    }
    let code = json["error"].as_str().unwrap_or_default().to_string();
    let shown = if code.is_empty() { format!("HTTP {}", status.as_u16()) } else { code.clone() };
    Err((Some(code), format!("Prijava u Microsoft nije uspjela: {shown}")))
}

fn access(json: &Value) -> Result<Access, String> {
    let token = json["access_token"].as_str().ok_or("Nema tokena za OneDrive.")?.to_string();
    let seconds = json["expires_in"].as_u64().unwrap_or(3600).saturating_sub(120);
    // The wall clock: on a Mac the other one stands still while the computer sleeps.
    Ok(Access { token, until: SystemTime::now() + Duration::from_secs(seconds) })
}

/// The account (e-mail) in the id token. It came straight from Microsoft over TLS and is only
/// shown and compared, so its signature is not checked.
fn account_of(id_token: &str) -> Option<String> {
    let claims: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(id_token.split('.').nth(1)?.trim_end_matches('=')).ok()?).ok()?;
    ["preferred_username", "email", "name"].iter().find_map(|k| claims[*k].as_str().filter(|s| !s.is_empty()).map(str::to_string))
}

/// An access token for Microsoft Graph. `refused`: the one Graph has just turned down.
pub async fn token(app: &AppHandle, refused: Option<&str>) -> Result<String, String> {
    let mut current = ACCESS.lock().await;
    if let Some(a) = current.as_ref()
        && SystemTime::now() < a.until
        && refused != Some(a.token.as_str())
    {
        return Ok(a.token.clone());
    }
    let mut stored = load(app)?.ok_or(NOT_SIGNED_IN)?;
    let json = post(&[
        ("client_id", CLIENT_ID),
        ("grant_type", "refresh_token"),
        ("refresh_token", &stored.refresh_token),
        ("scope", SCOPE),
    ])
    .await
    .map_err(|(code, message)| match code.as_deref() {
        Some("invalid_grant" | "interaction_required" | "consent_required") => EXPIRED.to_string(),
        _ => message,
    })?;
    let new = access(&json)?;
    let token = new.token.clone();
    if let Some(refresh) = json["refresh_token"].as_str() {
        stored.refresh_token = refresh.to_string();
        save(app, &stored)?;
    }
    *current = Some(new);
    Ok(token)
}

// ---------- the account ----------

pub async fn account(app: &AppHandle) -> Result<Option<String>, String> {
    let _wait = ACCESS.lock().await;
    Ok(load(app)?.map(|s| s.account))
}

/// Signs in on Microsoft's page in the browser. `expected`: the account the database already
/// syncs with; another one is refused, because its OneDrive is another folder.
pub async fn sign_in(app: &AppHandle, expected: Option<String>) -> Result<String, String> {
    let number = SIGN_IN.fetch_add(1, Ordering::SeqCst) + 1;
    let request = Request::new()?;
    let back = Loopback::new()?;
    // Microsoft registers "http://localhost" and accepts any port with it.
    let redirect = format!("http://localhost:{}", back.port());
    let mut query = vec![
        ("client_id", CLIENT_ID),
        ("response_type", "code"),
        ("response_mode", "query"),
        ("redirect_uri", redirect.as_str()),
        ("scope", SCOPE),
        ("state", request.state.as_str()),
        ("code_challenge", request.challenge.as_str()),
        ("code_challenge_method", "S256"),
    ];
    match &expected {
        Some(a) => query.push(("login_hint", a)),
        // The browser may be signed in to more than one account.
        None => query.push(("prompt", "select_account")),
    }
    let url = reqwest::Url::parse_with_params(AUTH_URL, &query).map_err(|e| e.to_string())?;
    open::that_detached(url.as_str()).map_err(|e| format!("Preglednik se ne može otvoriti: {e}"))?;

    let state = request.state.clone();
    let code = tauri::async_runtime::spawn_blocking(move || {
        back.wait_for_code(&state, &TEXTS, || SIGN_IN.load(Ordering::SeqCst) != number)
    })
    .await
    .map_err(|e| e.to_string())??;

    let json = post(&[
        ("client_id", CLIENT_ID),
        ("grant_type", "authorization_code"),
        ("code", &code),
        ("redirect_uri", &redirect),
        ("code_verifier", &request.verifier),
        ("scope", SCOPE),
    ])
    .await
    .map_err(|(_, message)| message)?;
    let account = json["id_token"].as_str().and_then(account_of).ok_or("Prijava nije uspjela.")?;
    if let Some(e) = expected.filter(|e| !e.eq_ignore_ascii_case(&account)) {
        return Err(format!("Prijavi se računom koji ova baza već koristi: {e}"));
    }
    let refresh_token = json["refresh_token"].as_str().ok_or("Prijava nije uspjela.")?.to_string();
    let new = access(&json)?;
    let mut current = ACCESS.lock().await;
    save(app, &Stored { refresh_token, account: account.clone() })?;
    *current = Some(new);
    Ok(account)
}

/// Ends a sign-in that still waits for the browser (its page was closed).
pub fn cancel_sign_in() {
    SIGN_IN.fetch_add(1, Ordering::SeqCst);
}

/// Forgets the sign-in on this computer; other devices stay signed in.
pub async fn sign_out(app: &AppHandle) -> Result<(), String> {
    let mut current = ACCESS.lock().await;
    *current = None;
    match std::fs::remove_file(file(app)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
        _ => {}
    }
    secrets::delete(app, &key_name(app))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_sign_in_is_sealed() {
        let key = crypt::random_key().unwrap();
        let long = "M.C5_".to_string() + &"x".repeat(4000); // more than Credential Manager takes
        let stored = Stored { refresh_token: long.clone(), account: "ana@example.com".into() };
        let bytes = seal(&key, &stored).unwrap();
        assert!(!bytes.windows(20).any(|w| w == &long.as_bytes()[..20]));
        assert_eq!(unseal(&key, &bytes), Some(stored));
        assert_eq!(unseal(&crypt::random_key().unwrap(), &bytes), None);
        assert_eq!(unseal(&key, b"damaged"), None);
    }

    #[test]
    fn reads_the_account() {
        let token = |claims: &str| format!("e30.{}.sig", URL_SAFE_NO_PAD.encode(claims));
        assert_eq!(account_of(&token(r#"{"name":"Ana","preferred_username":"ana@example.com"}"#)).as_deref(), Some("ana@example.com"));
        assert_eq!(account_of(&token(r#"{"name":"Ana","preferred_username":""}"#)).as_deref(), Some("Ana"));
        assert_eq!(account_of(&token("{}")), None);
        assert_eq!(account_of("not a token"), None);
    }

    #[test]
    fn the_same_registration_as_on_android() {
        for build in ["debug", "release"] {
            let config = std::fs::read_to_string(format!("gen/android/app/src/{build}/res/raw/msal_config.json")).unwrap();
            assert!(config.contains(CLIENT_ID), "{build}");
        }
    }
}
