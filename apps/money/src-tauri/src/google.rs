//! Sign-in to the user's Google account on a computer, for the Google Drive sync folder
//! (gdrive.rs); on Android Google Play services do this (DrivePlugin.kt). How it is kept:
//! account.rs.
//!
//! This is another Google Cloud project than the one for Gmail (gmail.rs): disconnecting Gmail
//! revokes the user's consent for its whole project. For the same reason signing out here only
//! forgets this computer's sign-in: revoking it would sign out the other devices too.

use crate::account::{Account, State};
use crate::oauth::Texts;
use tauri::AppHandle;

/// Only the files this app makes, not the rest of the user's Drive.
pub const SCOPE: &str = "https://www.googleapis.com/auth/drive.file";

/// The Desktop client, built in from google-drive-client.json by build.rs (absent in builds
/// without that file: Google Drive is then not offered).
const CLIENT: Option<(&str, &str)> = match (option_env!("MONEY_DRIVE_CLIENT_ID"), option_env!("MONEY_DRIVE_CLIENT_SECRET")) {
    (Some(id), Some(secret)) => Some((id, secret)),
    _ => None,
};

static ACCOUNT: Account = Account {
    id: "gdrive",
    client_id: match CLIENT { Some((id, _)) => id, None => "" },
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
    if !json["scope"].as_str().unwrap_or_default().split(' ').any(|s| s == SCOPE) {
        return Err(crate::gdrive::NO_ACCESS.into());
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
