//! Sign-in to the user's personal Microsoft account on a computer, for the OneDrive sync folder
//! (onedrive.rs), with the same app registration as the Android app, where MSAL does this
//! (MsalPlugin.kt). How it is kept: account.rs.

use crate::account::{Account, State};
use crate::oauth::Texts;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde_json::Value;
use tauri::AppHandle;

static ACCOUNT: Account = Account {
    id: "onedrive",
    // The app registration in Microsoft Entra, not secret; the same id as in msal_config.json.
    client_id: "2676b8df-1ad4-4a0d-9c64-ab9e84f34903",
    client_secret: None,
    // Personal accounts only, like the Android app.
    auth_url: "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize",
    token_url: "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
    scope: "Files.ReadWrite offline_access openid profile",
    // Microsoft registers "http://localhost" and accepts any port with it.
    redirect_host: "localhost",
    query: &[("response_mode", "query")],
    prompt: "select_account",
    prompt_again: None,
    texts: Texts { provider: "Microsoft", done: "OneDrive je povezan s aplikacijom Money Assistant. Možeš zatvoriti ovu karticu." },
    not_signed_in: "Nisi prijavljen u OneDrive.",
    expired: "Prijava u OneDrive je istekla. Ponovno se prijavi u Postavkama.",
    offline: "OneDrive nije dostupan",
    failed: "Prijava u Microsoft nije uspjela",
    state: State::new(),
};

/// The account (e-mail) in the id token. It came straight from Microsoft over TLS and is only
/// shown and compared, so its signature is not checked.
fn account_of(id_token: &str) -> Option<String> {
    let claims: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(id_token.split('.').nth(1)?.trim_end_matches('=')).ok()?).ok()?;
    ["preferred_username", "email", "name"].iter().find_map(|k| claims[*k].as_str().filter(|s| !s.is_empty()).map(str::to_string))
}

/// An access token for Microsoft Graph. `refused`: the one Graph has just turned down.
pub async fn token(app: &AppHandle, refused: Option<&str>) -> Result<String, String> {
    ACCOUNT.token(app, refused).await
}

pub async fn account(app: &AppHandle) -> Result<Option<String>, String> {
    ACCOUNT.current(app).await
}

/// Signs in on Microsoft's page in the browser; `expected`: only this account.
pub async fn sign_in(app: &AppHandle, expected: Option<String>) -> Result<String, String> {
    let json = ACCOUNT.authorize(expected.as_deref()).await?;
    let account = json["id_token"].as_str().and_then(account_of).ok_or("Prijava nije uspjela.")?;
    ACCOUNT.finish(app, &json, account, expected).await
}

pub fn cancel_sign_in() {
    ACCOUNT.cancel();
}

pub async fn sign_out(app: &AppHandle) -> Result<(), String> {
    ACCOUNT.sign_out(app).await
}

#[cfg(test)]
mod tests {
    use super::*;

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
            assert!(config.contains(ACCOUNT.client_id), "{build}");
        }
    }
}
