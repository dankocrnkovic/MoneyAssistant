//! Sign-in to the user's Google account on a computer, iPhone and iPad, for the Google Drive sync folder
//! (gdrive.rs); on Android Google Play services do this (DrivePlugin.kt). How it is kept:
//! account.rs.
//!
//! Bills from Gmail (gmail.rs) use the same clients in a sign-in of their own (google_scopes.rs).
//! Signing out of either only forgets the sign-in on this device: revoking it at Google would
//! withdraw the user's consent for both, on all devices.

use crate::account::{Account, State};
use crate::google_scopes::{has, mixed, FILES as SCOPE, MIXED};
use crate::oauth::Texts;
use tauri::AppHandle;

/// The Desktop client, built in from google-drive-client.json by build.rs (absent in builds
/// without that file: Google Drive is then not offered).
#[cfg(desktop)]
pub const CLIENT: Option<(&str, &str)> = match (option_env!("MONEY_DRIVE_CLIENT_ID"), option_env!("MONEY_DRIVE_CLIENT_SECRET")) {
    (Some(id), Some(secret)) => Some((id, secret)),
    _ => None,
};

/// The iOS client: its id without ".apps.googleusercontent.com". Such a client has no secret, and
/// its id is not one (it can be read from the app). Empty: Google Drive is not offered.
#[cfg(target_os = "ios")]
macro_rules! ios_client {
    () => {
        "747121823098-4rjjt30jn5ktn2j0r8ge7im2sdb7hcqo"
    };
}

#[cfg(target_os = "ios")]
pub const CLIENT: Option<(&str, &str)> = if ios_client!().is_empty() { None } else { Some((concat!(ios_client!(), ".apps.googleusercontent.com"), "")) };
/// The address of the app that Google's page returns to on iPhone and iPad.
#[cfg(target_os = "ios")]
pub const APP_REDIRECT: &str = concat!("com.googleusercontent.apps.", ios_client!(), ":/oauth2redirect");

static ACCOUNT: Account = Account {
    id: "gdrive",
    #[cfg(target_os = "ios")]
    client_id: concat!(ios_client!(), ".apps.googleusercontent.com"),
    #[cfg(target_os = "ios")]
    client_secret: None,
    #[cfg(target_os = "ios")]
    app_redirect: APP_REDIRECT,
    #[cfg(desktop)]
    client_id: match CLIENT { Some((id, _)) => id, None => "" },
    #[cfg(desktop)]
    client_secret: match CLIENT { Some((_, secret)) => Some(secret), None => None },
    auth_url: "https://accounts.google.com/o/oauth2/v2/auth",
    token_url: "https://oauth2.googleapis.com/token",
    scope: SCOPE,
    redirect_host: "127.0.0.1",
    query: &[("access_type", "offline")],
    // Google gives a refresh token only when it asks for consent.
    prompt: "consent select_account",
    prompt_again: Some("consent"),
    texts: Texts { provider: "Google", done: "Google Drive je povezan s aplikacijom Money Assistant. Možeš zatvoriti ovu karticu." },
    not_signed_in: "Nisi prijavljen u Google Drive.",
    expired: "Prijava u Google Drive je istekla. Ponovno se prijavi u Postavkama.",
    offline: "Google Drive nije dostupan",
    failed: "Prijava u Google nije uspjela",
    state: State::new(),
};

/// Whether this build has a client to sign in with.
pub fn available() -> bool {
    CLIENT.is_some()
}

pub async fn token(app: &AppHandle, refused: Option<&str>) -> Result<String, String> {
    ACCOUNT.token(app, refused).await
}

pub async fn account(app: &AppHandle) -> Result<Option<String>, String> {
    ACCOUNT.current(app).await
}

/// Signs in on Google's page in the browser; `expected`: only this account.
pub async fn sign_in(app: &AppHandle, expected: Option<String>) -> Result<String, String> {
    if !available() {
        return Err("Ova verzija aplikacije nema prijavu u Google Drive.".into());
    }
    let json = ACCOUNT.authorize(app, expected.as_deref()).await?;
    let granted = json["scope"].as_str().unwrap_or_default();
    if !has(granted, SCOPE) {
        return Err(crate::gdrive::NO_ACCESS.into());
    }
    if mixed(granted) {
        return Err(MIXED.into());
    }
    let account = crate::gdrive::email(json["access_token"].as_str().ok_or("Prijava nije uspjela.")?).await?;
    ACCOUNT.finish(app, &json, account, expected).await
}

pub fn cancel_sign_in() {
    ACCOUNT.cancel();
}

pub async fn sign_out(app: &AppHandle) -> Result<(), String> {
    ACCOUNT.sign_out(app).await
}
