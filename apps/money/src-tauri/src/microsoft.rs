//! Sign-in to the user's personal Microsoft account on a computer. How it is kept: account.rs.
//! There are two, each with its own app registration:
//! - for the OneDrive sync folder (onedrive.rs), the same registration as in the Android app, where
//!   MSAL does this (MsalPlugin.kt);
//! - for bills from Outlook.com mail (outlook.rs), for several accounts. Microsoft's refresh token is good for all that
//!   the user allowed the registration, so with a common one the sync could read mail. The two can
//!   also be different accounts.

use crate::account::{Account, State};
use crate::oauth::Texts;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde_json::Value;
use tauri::AppHandle;

/// Personal accounts only, like the Android app.
const AUTH_URL: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize";
const TOKEN_URL: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/token";

/// Registered in Microsoft Entra under "iOS / macOS" with the app's bundle id. It stays the same
/// when a tool signs the app under another id: only the sheet (web_sign_in.rs) looks at it.
#[cfg(target_os = "ios")]
const APP_REDIRECT: &str = "msauth.hr.money.assistant://auth";

const fn microsoft(id: &'static str, client_id: &'static str, scope: &'static str, words: [&'static str; 4]) -> Account {
    let [done, not_signed_in, expired, offline] = words;
    Account {
        id,
        client_id,
        client_secret: None,
        auth_url: AUTH_URL,
        token_url: TOKEN_URL,
        scope,
        // Microsoft registers "http://localhost" and accepts any port with it.
        redirect_host: "localhost",
        #[cfg(target_os = "ios")]
        app_redirect: APP_REDIRECT,
        query: &[("response_mode", "query")],
        prompt: "select_account",
        prompt_again: None,
        texts: Texts { provider: "Microsoft", done },
        not_signed_in,
        expired,
        offline,
        failed: "Prijava u Microsoft nije uspjela",
        state: State::new(),
    }
}

// The ids of the app registrations in Microsoft Entra are not secret.

/// The same id as in msal_config.json, and the same permission as in MsalPlugin.kt: the app's own
/// folder in OneDrive, not the user's other files. A sign-in from when the app asked for all files
/// (up to 0.9.0) is turned down at the next renewal, and the user signs in again.
static ONEDRIVE: Account = microsoft("onedrive", "2676b8df-1ad4-4a0d-9c64-ab9e84f34903", "Files.ReadWrite.AppFolder offline_access openid profile", [
    "OneDrive je povezan s aplikacijom Money Assistant. Možeš zatvoriti ovu karticu.",
    "Nisi prijavljen u OneDrive.",
    "Prijava u OneDrive je istekla. Ponovno se prijavi u Postavkama.",
    "OneDrive nije dostupan",
]);

#[cfg(desktop)]
const fn outlook(id: &'static str) -> Account {
    microsoft(id, "ee689a63-b63a-4396-857a-09d768254d50", "Mail.Read offline_access openid profile", [
        "Outlook.com je povezan s aplikacijom Money Assistant. Možeš zatvoriti ovu karticu.",
        "Outlook.com nije povezan.",
        "Prijava u Outlook.com je istekla ili je opozvana. Ponovno poveži Outlook.com.",
        "Outlook.com nije dostupan",
    ])
}

/// The accounts that can be connected at once. The first has the name from when there was only one.
#[cfg(desktop)]
pub static OUTLOOK: [Account; 5] = [outlook("outlook"), outlook("outlook-2"), outlook("outlook-3"), outlook("outlook-4"), outlook("outlook-5")];

/// The account (e-mail) in the id token. It came straight from Microsoft over TLS and is only
/// shown and compared, so its signature is not checked.
fn account_of(id_token: &str) -> Option<String> {
    let claims: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(id_token.split('.').nth(1)?.trim_end_matches('=')).ok()?).ok()?;
    ["preferred_username", "email", "name"].iter().find_map(|k| claims[*k].as_str().filter(|s| !s.is_empty()).map(str::to_string))
}

/// An access token for Microsoft Graph. `refused`: the one Graph has just turned down.
pub async fn token(app: &AppHandle, refused: Option<&str>) -> Result<String, String> {
    ONEDRIVE.token(app, refused).await
}

pub async fn account(app: &AppHandle) -> Result<Option<String>, String> {
    ONEDRIVE.current(app).await
}

/// Signs in on Microsoft's page in the browser; `expected`: only this account.
pub async fn sign_in(app: &AppHandle, expected: Option<String>) -> Result<String, String> {
    let (json, account) = authorize(&ONEDRIVE, app, expected.as_deref()).await?;
    ONEDRIVE.finish(app, &json, account, expected).await
}

/// Microsoft's answer with the tokens, for `Account::finish`, and the account (e-mail).
pub async fn authorize(service: &'static Account, app: &AppHandle, expected: Option<&str>) -> Result<(Value, String), String> {
    let json = service.authorize(app, expected).await?;
    let account = json["id_token"].as_str().and_then(account_of).ok_or("Prijava nije uspjela.")?;
    Ok((json, account))
}

pub fn cancel_sign_in() {
    ONEDRIVE.cancel();
}

pub async fn sign_out(app: &AppHandle) -> Result<(), String> {
    ONEDRIVE.sign_out(app).await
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
            let config = std::fs::read_to_string(format!("{}/gen/android/app/src/{build}/res/raw/msal_config.json", env!("CARGO_MANIFEST_DIR"))).unwrap();
            assert!(config.contains(ONEDRIVE.client_id), "{build}");
        }
    }

    #[test]
    fn only_the_apps_own_folder_in_onedrive() {
        let files: Vec<_> = ONEDRIVE.scope.split(' ').filter(|s| s.starts_with("Files")).collect();
        assert_eq!(files, ["Files.ReadWrite.AppFolder"]);
        let android = std::fs::read_to_string(format!("{}/gen/android/app/src/main/java/hr/money/app/MsalPlugin.kt", env!("CARGO_MANIFEST_DIR"))).unwrap();
        assert!(android.contains(r#"val SCOPES = listOf("Files.ReadWrite.AppFolder")"#));
    }

    #[cfg(desktop)]
    #[test]
    fn mail_and_files_have_separate_permissions() {
        assert!(!ONEDRIVE.scope.contains("Mail"));
        for o in &OUTLOOK {
            assert_ne!(ONEDRIVE.client_id, o.client_id);
            assert!(!o.scope.contains("Files"));
            // Only reading.
            assert!(o.scope.split(' ').any(|s| s == "Mail.Read") && !o.scope.contains("Write") && !o.scope.contains("Send"));
        }
        // Each sign-in has its own file and key.
        let ids: std::collections::HashSet<_> = OUTLOOK.iter().map(|o| o.id).chain([ONEDRIVE.id]).collect();
        assert_eq!(ids.len(), OUTLOOK.len() + 1);
    }
}
