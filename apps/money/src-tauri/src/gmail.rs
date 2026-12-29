//! Gmail for bills: the sign-ins of up to five accounts (scope gmail.readonly) and a scan of the
//! bill labels for PDF attachments.
//!
//! - On a computer the sign-in is OAuth 2.0 for installed apps (PKCE, loopback redirect) in the
//!   system browser, on iPhone and iPad in Apple's sheet (web_sign_in.rs). The refresh token (with
//!   the OAuth client) is kept in the operating system's credential store.
//! - On Android Google Play services do this (GmailPlugin.kt); only the addresses are kept here.
//!
//! The clients are those of Google Drive (google.rs), but this is a sign-in of its own
//! (google_scopes.rs). Tokens never reach the web view or the database, and only Google's token
//! host and the Gmail API can be reached from here. PDFs are saved in `bills/` next to the
//! database (src/files.rs).

use crate::bills::{db_folder, safe_file_name, year_of, BILLS_DIR};
use crate::google_scopes::{has, mixed, MAIL as SCOPE, MIXED};
use crate::mail::{save_pdf, MailAccount, ScanResult, ScannedMessage, MAX_MESSAGES};
use crate::secrets;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::time::Duration;
use tauri::AppHandle;
#[cfg(target_os = "android")]
pub use google::init;

const ALLOWED_HOSTS: &[&str] = &["oauth2.googleapis.com", "gmail.googleapis.com"];
const API: &str = "https://gmail.googleapis.com/gmail/v1/users/me";
/// The accounts that can be connected at once, each by its name in the credential store. The first
/// is the name from when there was only one. One entry each: Windows allows an entry 2560 bytes.
const SLOTS: [&str; 5] = ["gmail", "gmail-2", "gmail-3", "gmail-4", "gmail-5"];
const RECONNECT: &str = "Prijava u Gmail je istekla ili je opozvana. Ponovno poveži Gmail.";

const NO_ACCESS: &str = "Aplikacija nema dopuštenje za Gmail. Ponovno poveži Gmail i dopusti čitanje pošte.";

/// What the credential store holds of an account: the OAuth client it signed in with and the
/// refresh token. Accounts connected with an earlier client (up to 0.7.5) go on with theirs until
/// they sign in again. On Android only the address.
#[derive(Serialize, Deserialize, Default, Clone)]
#[serde(default)]
struct Stored {
    client_id: String,
    client_secret: String,
    refresh_token: String,
    email: Option<String>,
}

/// A finished sign-in, not kept yet; the address comes from Gmail.
struct SignedIn {
    stored: Stored,
    token: String,
    /// What the token may do.
    granted: String,
}

// ---------- credential store ----------

/// The slot that the web view names.
fn slot(id: &str) -> Result<&'static str, String> {
    SLOTS.into_iter().find(|s| *s == id).ok_or_else(|| "Gmail nije povezan.".to_string())
}

fn load(app: &AppHandle, slot: &str) -> Result<Option<Stored>, String> {
    match secrets::get(app, slot)? {
        Some(s) => serde_json::from_str(&s).map(Some).map_err(|e| e.to_string()),
        None => Ok(None),
    }
}

fn save(app: &AppHandle, slot: &str, s: &Stored) -> Result<(), String> {
    secrets::set(app, slot, &serde_json::to_string(s).map_err(|e| e.to_string())?)
}

/// The connected accounts with their slots.
fn connected(app: &AppHandle) -> Result<Vec<(&'static str, Stored)>, String> {
    let mut accounts = Vec::new();
    for slot in SLOTS {
        accounts.extend(load(app, slot)?.map(|s| (slot, s)));
    }
    Ok(accounts)
}

/// Where a new sign-in of `email` goes: over the one it already has, else to a free slot.
fn place(accounts: &[(&'static str, Stored)], email: &str) -> Option<&'static str> {
    let same = accounts.iter().find(|(_, s)| s.email.as_deref().is_some_and(|e| e.eq_ignore_ascii_case(email)));
    same.map(|(slot, _)| *slot).or_else(|| SLOTS.into_iter().find(|slot| accounts.iter().all(|(used, _)| used != slot)))
}

// ---------- HTTP (allow-listed hosts only) ----------

fn checked(url: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(url).map_err(|e| e.to_string())?;
    let host = parsed.host_str().unwrap_or_default();
    if parsed.scheme() != "https" || !ALLOWED_HOSTS.contains(&host) {
        return Err(format!("Adresa nije dopuštena: {host}"));
    }
    Ok(parsed)
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())
}

/// GET on the Gmail API with this token; None when Google turns the token down.
async fn get_with(token: &str, url: &reqwest::Url) -> Result<Option<Value>, String> {
    let res = client()?.get(url.clone()).bearer_auth(token).send().await.map_err(|e| e.to_string())?;
    let status = res.status();
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return Ok(None);
    }
    let body = res.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        return Err(format!("Gmail: HTTP {status}"));
    }
    serde_json::from_str(&body).map(Some).map_err(|e| e.to_string())
}

/// GET on the Gmail API (path below users/me, with query); one retry with a fresh token on 401.
async fn api_get(app: &AppHandle, slot: &'static str, url: &reqwest::Url) -> Result<Value, String> {
    let mut refused = None;
    for _ in 0..2 {
        let token = google::token(app, slot, refused.as_deref()).await?;
        if let Some(json) = get_with(&token, url).await? {
            return Ok(json);
        }
        refused = Some(token);
    }
    Err(RECONNECT.to_string())
}

fn api_url(path: &str, query: &[(&str, &str)]) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse_with_params(&format!("{API}{path}"), query).map_err(|e| e.to_string())?;
    checked(url.as_str())
}

// ---------- sign-in ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GmailStatus {
    accounts: Vec<MailAccount>,
    /// An OAuth client is known (built into the app, or of a connected account): signing in needs
    /// no client from the user.
    has_client: bool,
}

/// The connected accounts (from the credential store; no network).
#[tauri::command]
pub async fn gmail_status(app: AppHandle) -> Result<GmailStatus, String> {
    let accounts = connected(&app)?;
    Ok(GmailStatus {
        has_client: google::has_client() || !accounts.is_empty(),
        accounts: accounts.into_iter().map(|(slot, s)| MailAccount { id: slot.into(), email: s.email }).collect(),
    })
}

/// The client to sign in with: the given one (only asked for in builds without a client), the one
/// built into the app, or else the account's own or that of another account. So an account from
/// before the common client moves to it when it signs in again.
fn client_for(given: (&str, &str), built_in: Option<(&str, &str)>, again: Option<&Stored>, accounts: &[(&'static str, Stored)]) -> Option<(String, String)> {
    let given = (given.0.trim(), given.1.trim());
    let owned = |(id, secret): (&str, &str)| (id.to_string(), secret.to_string());
    Some(given).filter(|(id, secret)| !id.is_empty() && !secret.is_empty()).or(built_in).map(owned)
        .or_else(|| again.or_else(|| accounts.first().map(|(_, s)| s)).map(|s| (s.client_id.clone(), s.client_secret.clone())))
}

/// Signs in on Google's page and keeps the sign-in: `id` again, or another account without it.
#[tauri::command]
pub async fn gmail_connect(app: AppHandle, id: Option<String>, client_id: String, client_secret: String) -> Result<MailAccount, String> {
    let accounts = connected(&app)?;
    let again = match &id {
        Some(id) => {
            let slot = slot(id)?;
            Some(accounts.iter().find(|(s, _)| *s == slot).ok_or("Gmail nije povezan.")?)
        }
        None if accounts.len() == SLOTS.len() => return Err(format!("Povezati se može najviše {} Gmail računa.", SLOTS.len())),
        None => None,
    };
    let client = client_for((&client_id, &client_secret), google::CLIENT, again.map(|(_, s)| s), &accounts).ok_or("Upiši Client ID i Client secret.")?;
    let expected = again.and_then(|(_, s)| s.email.clone());

    let new = google::sign_in(&app, client, expected.as_deref()).await?;
    if !has(&new.granted, SCOPE) {
        return Err(NO_ACCESS.into());
    }
    if mixed(&new.granted) {
        return Err(MIXED.into());
    }
    let profile = get_with(&new.token, &api_url("/profile", &[])?).await?.ok_or(RECONNECT)?;
    let email = profile["emailAddress"].as_str().ok_or("Neispravan odgovor prijave.")?.to_string();
    if let Some(e) = expected.filter(|e| !e.eq_ignore_ascii_case(&email)) {
        return Err(format!("Prijavi se istim računom: {e}"));
    }
    // Read again: the sign-in may have taken minutes.
    let slot = match again {
        Some((slot, _)) => *slot,
        None => place(&connected(&app)?, &email).ok_or_else(|| format!("Povezati se može najviše {} Gmail računa.", SLOTS.len()))?,
    };
    save(&app, slot, &Stored { email: Some(email.clone()), ..new.stored })?;
    google::forget(slot);
    Ok(MailAccount { id: slot.into(), email: Some(email) })
}

/// Ends a sign-in that still waits for the browser (its page was closed).
#[tauri::command]
pub fn gmail_cancel_connect() {
    google::cancel();
}

/// Forgets the sign-in on this device. Google's consent stays: withdrawing it would sign out the
/// other devices and stop the sync through Google Drive, which has the same client.
#[tauri::command]
pub async fn gmail_disconnect(app: AppHandle, id: String) -> Result<(), String> {
    let slot = slot(&id)?;
    google::forget(slot);
    secrets::delete(&app, slot)
}

// ---------- Google's sign-in and tokens on a computer, iPhone and iPad ----------

#[cfg(not(target_os = "android"))]
mod google {
    use super::{checked, client, load, SignedIn, Stored, RECONNECT, SCOPE};
    pub use crate::google::CLIENT;
    use crate::oauth::{Request, Texts};
    use serde_json::Value;
    use std::collections::BTreeMap;
    #[cfg(desktop)]
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Mutex;
    use std::time::{Duration, SystemTime};
    use tauri::AppHandle;

    const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
    const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
    const TEXTS: Texts = Texts { provider: "Google", done: "Gmail je povezan s aplikacijom Money Assistant. Možeš zatvoriti ovu karticu." };

    /// Access tokens of the accounts in memory only, with their expiry.
    static ACCESS: Mutex<BTreeMap<&str, (String, SystemTime)>> = Mutex::new(BTreeMap::new());

    /// The number of the sign-in that waits for the browser; a newer one, or cancelling, ends it.
    #[cfg(desktop)]
    static SIGN_IN: AtomicU64 = AtomicU64::new(0);

    pub fn has_client() -> bool {
        CLIENT.is_some()
    }

    pub fn forget(slot: &str) {
        if let Ok(mut access) = ACCESS.lock() {
            access.remove(slot);
        }
    }

    pub fn cancel() {
        #[cfg(desktop)]
        SIGN_IN.fetch_add(1, Ordering::SeqCst);
    }

    /// POSTs a form to Google's token host; returns the JSON body, or the OAuth error code as Err.
    /// The iOS client has no secret.
    async fn post_form(form: &[(&str, &str)]) -> Result<Value, String> {
        let form: Vec<_> = form.iter().filter(|(k, v)| *k != "client_secret" || !v.is_empty()).collect();
        let res = client()?.post(checked(TOKEN_URL)?).form(&form).send().await.map_err(|e| e.to_string())?;
        let status = res.status();
        let body = res.text().await.map_err(|e| e.to_string())?;
        let json: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
        if !status.is_success() {
            let code = json["error"].as_str().unwrap_or("");
            return Err(if code.is_empty() { format!("HTTP {status}") } else { code.to_string() });
        }
        Ok(json)
    }

    fn token_in(json: &Value) -> Result<String, String> {
        json["access_token"].as_str().map(str::to_string).ok_or_else(|| "Google nije vratio pristupni token.".into())
    }

    /// An access token of the account. `refused`: the one Gmail has just turned down.
    pub async fn token(app: &AppHandle, slot: &'static str, refused: Option<&str>) -> Result<String, String> {
        let known = ACCESS.lock().ok().and_then(|a| a.get(slot).cloned());
        if let Some((token, until)) = known
            && SystemTime::now() < until
            && refused != Some(token.as_str())
        {
            return Ok(token);
        }
        let stored = load(app, slot)?.ok_or("Gmail nije povezan.")?;
        let json = post_form(&[
            ("client_id", &stored.client_id),
            ("client_secret", &stored.client_secret),
            ("refresh_token", &stored.refresh_token),
            ("grant_type", "refresh_token"),
        ])
        .await
        .map_err(|e| match e.as_str() {
            // The last three: the client it signed in with is gone (accounts from before the common one).
            "invalid_grant" | "invalid_client" | "unauthorized_client" | "deleted_client" => RECONNECT.to_string(),
            _ => e,
        })?;
        let token = token_in(&json)?;
        let seconds = json["expires_in"].as_u64().unwrap_or(3600).saturating_sub(120);
        if let Ok(mut access) = ACCESS.lock() {
            access.insert(slot, (token.clone(), SystemTime::now() + Duration::from_secs(seconds)));
        }
        Ok(token)
    }

    pub async fn sign_in(app: &AppHandle, (client_id, client_secret): (String, String), expected: Option<&str>) -> Result<SignedIn, String> {
        let request = Request::new()?;
        let page = |redirect: &str| {
            let mut query = vec![
                ("client_id", client_id.as_str()),
                ("redirect_uri", redirect),
                ("response_type", "code"),
                ("scope", SCOPE),
                ("code_challenge", request.challenge.as_str()),
                ("code_challenge_method", "S256"),
                ("state", request.state.as_str()),
                ("access_type", "offline"),
                // Always ask, so Google always returns a refresh token; the browser may be signed in to
                // more than one account.
                ("prompt", "select_account consent"),
            ];
            query.extend(expected.map(|e| ("login_hint", e)));
            reqwest::Url::parse_with_params(AUTH_URL, &query).map(String::from).map_err(|e| e.to_string())
        };
        let (code, redirect) = ask(app, &request, page).await?;
        let json = post_form(&[
            ("client_id", &client_id),
            ("client_secret", &client_secret),
            ("code", &code),
            ("code_verifier", &request.verifier),
            ("redirect_uri", &redirect),
            ("grant_type", "authorization_code"),
        ])
        .await
        .map_err(|e| format!("Prijava nije uspjela ({e})."))?;
        let refresh_token = json["refresh_token"].as_str().ok_or("Google nije vratio refresh token.")?.to_string();
        Ok(SignedIn {
            stored: Stored { client_id, client_secret, refresh_token, email: None },
            token: token_in(&json)?,
            granted: json["scope"].as_str().unwrap_or_default().to_string(),
        })
    }

    /// The authorization code from the browser, and the address on this computer it came to.
    #[cfg(desktop)]
    async fn ask(_app: &AppHandle, request: &Request, page: impl Fn(&str) -> Result<String, String>) -> Result<(String, String), String> {
        let number = SIGN_IN.fetch_add(1, Ordering::SeqCst) + 1;
        let back = crate::oauth::Loopback::new()?;
        let redirect = format!("http://127.0.0.1:{}", back.port());
        open::that_detached(page(&redirect)?).map_err(|e| format!("Preglednik se ne može otvoriti: {e}"))?;
        let state = request.state.clone();
        let code = tauri::async_runtime::spawn_blocking(move || back.wait_for_code(&state, &TEXTS, || SIGN_IN.load(Ordering::SeqCst) != number))
            .await
            .map_err(|e| e.to_string())??;
        Ok((code, redirect))
    }

    /// The same from Apple's sheet over the app, where the user can also cancel it.
    #[cfg(target_os = "ios")]
    async fn ask(app: &AppHandle, request: &Request, page: impl Fn(&str) -> Result<String, String>) -> Result<(String, String), String> {
        use crate::google::APP_REDIRECT;
        let scheme = APP_REDIRECT.split(':').next().unwrap_or_default();
        let address = crate::web_sign_in::run(app, page(APP_REDIRECT)?, scheme).await?;
        let address = reqwest::Url::parse(&address).map_err(|e| e.to_string())?;
        let code = crate::oauth::code_of(&crate::oauth::params_of(&address), &request.state, &TEXTS)?;
        Ok((code, APP_REDIRECT.to_string()))
    }
}

// ---------- the same on Android ----------

/// Google Play services on the Kotlin side (GmailPlugin.kt), which keep and renew the access. They
/// know the app by its package and signing key, so there is no client here.
#[cfg(target_os = "android")]
mod google {
    use super::{load, SignedIn, Stored, RECONNECT};
    use crate::google_scopes::of_token;
    use serde_json::{json, Value};
    use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
    use tauri::{AppHandle, Manager, Runtime, Wry};

    pub const CLIENT: Option<(&str, &str)> = Some(("", ""));

    pub struct Gmail<R: Runtime>(PluginHandle<R>);

    pub fn init<R: Runtime>() -> TauriPlugin<R> {
        Builder::new("gmail")
            .setup(|app, api| {
                app.manage(Gmail(api.register_android_plugin("hr.money.app", "GmailPlugin")?));
                Ok(())
            })
            .build()
    }

    async fn call(app: &AppHandle, command: &str, args: Value) -> Result<String, String> {
        let answer = app.state::<Gmail<Wry>>().0.run_mobile_plugin_async::<Value>(command, args).await.map_err(|e| match e {
            tauri::plugin::mobile::PluginInvokeError::InvokeRejected(r) => r.message.unwrap_or_else(|| "Prijava nije uspjela.".into()),
            other => other.to_string(),
        })?;
        answer["token"].as_str().map(str::to_string).ok_or_else(|| "Google nije vratio pristupni token.".into())
    }

    pub fn has_client() -> bool {
        true
    }

    pub fn forget(_slot: &str) {}

    /// Android's own sign-in page is closed with Back.
    pub fn cancel() {}

    pub async fn token(app: &AppHandle, slot: &'static str, refused: Option<&str>) -> Result<String, String> {
        let account = load(app, slot)?.ok_or("Gmail nije povezan.")?.email.ok_or(RECONNECT)?;
        call(app, "token", json!({ "account": account, "refused": refused })).await
    }

    pub async fn sign_in(app: &AppHandle, _client: (String, String), expected: Option<&str>) -> Result<SignedIn, String> {
        let token = call(app, "signIn", json!({ "account": expected })).await?;
        let granted = of_token(&token).await?;
        Ok(SignedIn { stored: Stored::default(), token, granted })
    }
}

// ---------- labels ----------

/// The user's own Gmail labels (id, name), from the API.
async fn user_labels(app: &AppHandle, slot: &'static str) -> Result<Vec<(String, String)>, String> {
    let json = api_get(app, slot, &api_url("/labels", &[])?).await?;
    let mut labels: Vec<(String, String)> = json["labels"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|l| l["type"].as_str() == Some("user"))
        .filter_map(|l| Some((l["id"].as_str()?.to_string(), l["name"].as_str()?.to_string())))
        .collect();
    labels.sort_by_key(|(_, name)| name.to_lowercase());
    Ok(labels)
}

/// Names of the user's Gmail labels, for choosing the ones that hold bills.
#[tauri::command]
pub async fn gmail_labels(app: AppHandle, id: String) -> Result<Vec<String>, String> {
    Ok(user_labels(&app, slot(&id)?).await?.into_iter().map(|(_, name)| name).collect())
}

// ---------- scan ----------

/// Finds messages of the account `id` with PDF attachments under any of `labels` received after `after` (seconds
/// since 1970), skipping the message ids in `skip`, and saves their PDFs in bills/ next to
/// `db_path`. One query per label: Gmail combines several labelIds with AND.
#[tauri::command]
pub async fn gmail_scan(
    app: AppHandle, instances: tauri::State<'_, tauri_plugin_sql::DbInstances>, id: String, labels: Vec<String>, after: i64, db_path: String,
    skip: Vec<String>,
) -> Result<ScanResult, String> {
    let app = &app;
    let slot = slot(&id)?;
    let root = db_folder(&db_path)?;
    let wanted: Vec<String> = labels.iter().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
    if wanted.is_empty() {
        return Err("Dodaj barem jednu Gmail oznaku u Postavkama.".into());
    }
    let existing = user_labels(app, slot).await?;
    let mut label_ids = Vec::new();
    let mut missing_folders = Vec::new();
    for name in &wanted {
        match existing.iter().find(|(_, n)| n.trim().to_lowercase() == name.to_lowercase()) {
            Some((id, _)) => label_ids.push(id.clone()),
            None => missing_folders.push(name.clone()),
        }
    }

    let mut seen: HashSet<String> = skip.into_iter().collect();
    let query = format!("has:attachment filename:pdf after:{after}");
    let mut ids: Vec<String> = Vec::new();
    let mut truncated = false;
    'labels: for label_id in &label_ids {
        let mut page: Option<String> = None;
        loop {
            let mut params = vec![("labelIds", label_id.as_str()), ("q", query.as_str()), ("maxResults", "100")];
            if let Some(p) = page.as_deref() {
                params.push(("pageToken", p));
            }
            let list = api_get(app, slot, &api_url("/messages", &params)?).await?;
            for m in list["messages"].as_array().into_iter().flatten() {
                if let Some(id) = m["id"].as_str() {
                    // A message under two of the labels is taken once.
                    if seen.insert(id.to_string()) {
                        ids.push(id.to_string());
                    }
                }
            }
            if ids.len() >= MAX_MESSAGES {
                truncated = true;
                ids.truncate(MAX_MESSAGES);
                break 'labels;
            }
            page = list["nextPageToken"].as_str().map(str::to_string);
            if page.is_none() {
                break;
            }
        }
    }

    let mut messages = Vec::new();
    for id in ids {
        let msg = api_get(app, slot, &api_url(&format!("/messages/{id}"), &[("format", "full")])?).await?;
        let received_ms = msg["internalDate"].as_str().and_then(|s| s.parse().ok()).unwrap_or(0);
        let header = |name: &str| {
            msg["payload"]["headers"].as_array().into_iter().flatten()
                .find(|h| h["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(name)))
                .and_then(|h| h["value"].as_str())
                .map(str::to_string)
        };
        let mut parts = Vec::new();
        collect_pdf_parts(&msg["payload"], &mut parts);
        let mut pdfs = Vec::new();
        for (i, part) in parts.iter().enumerate() {
            let file_name = part["filename"].as_str().unwrap_or("racun.pdf").to_string();
            let rel = format!("{BILLS_DIR}/{}/{id}-{i}-{}", year_of(received_ms), safe_file_name(&file_name, "pdf"));
            let download = async {
                let data = match part["body"]["attachmentId"].as_str() {
                    Some(att) => api_get(app, slot, &api_url(&format!("/messages/{id}/attachments/{att}"), &[])?).await?["data"]
                        .as_str()
                        .unwrap_or("")
                        .to_string(),
                    None => part["body"]["data"].as_str().unwrap_or("").to_string(),
                };
                URL_SAFE_NO_PAD.decode(data.trim_end_matches('=')).map_err(|e| e.to_string())
            };
            pdfs.push(save_pdf(&instances, &db_path, &root, &rel, file_name, download).await?);
        }
        messages.push(ScannedMessage { message_id: id, received_ms, from: header("From"), subject: header("Subject"), pdfs });
    }
    Ok(ScanResult { messages, truncated, missing_folders })
}

/// PDF parts of a message payload (any depth of multipart).
fn collect_pdf_parts<'a>(part: &'a Value, out: &mut Vec<&'a Value>) {
    let name = part["filename"].as_str().unwrap_or("");
    let is_pdf = part["mimeType"].as_str() == Some("application/pdf") || name.to_lowercase().ends_with(".pdf");
    let has_body = part["body"]["attachmentId"].is_string() || part["body"]["data"].is_string();
    if is_pdf && has_body {
        out.push(part);
    }
    for child in part["parts"].as_array().into_iter().flatten() {
        collect_pdf_parts(child, out);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_google_hosts() {
        assert!(checked("https://gmail.googleapis.com/gmail/v1/users/me/labels").is_ok());
        assert!(checked("https://oauth2.googleapis.com/token").is_ok());
        assert!(checked("http://gmail.googleapis.com/x").is_err());
        assert!(checked("https://accounts.google.com/x").is_err());
        assert!(checked("https://evil.example/gmail.googleapis.com").is_err());
    }

    #[test]
    fn each_account_has_its_place() {
        let stored = |email: &str| Stored { email: Some(email.into()), ..Default::default() };
        assert_eq!(place(&[], "ana@example.com"), Some("gmail"));
        let mut accounts = vec![("gmail", stored("ana@example.com")), ("gmail-3", stored("iva@example.com"))];
        // The same account again, however it is written, else the first free place.
        assert_eq!(place(&accounts, "Iva@Example.com"), Some("gmail-3"));
        assert_eq!(place(&accounts, "luka@example.com"), Some("gmail-2"));
        accounts.extend(["gmail-2", "gmail-4", "gmail-5"].map(|s| (s, stored(s))));
        assert_eq!(place(&accounts, "luka@example.com"), None);
        assert_eq!(place(&accounts, "ana@example.com"), Some("gmail"));
        assert_eq!(slot("gmail-2"), Ok("gmail-2"));
        assert!(slot("onedrive").is_err());
    }

    #[test]
    fn signs_in_with_the_common_client() {
        let old = Stored { client_id: "old".into(), client_secret: "o".into(), ..Default::default() };
        let accounts = [("gmail", old.clone())];
        let id = |given, built_in, again| client_for(given, built_in, again, &accounts).map(|(id, _)| id);
        // An account from before moves to it when it signs in again.
        assert_eq!(id(("", ""), Some(("app", "s")), Some(&old)).as_deref(), Some("app"));
        assert_eq!(id((" mine ", "s"), Some(("app", "s")), None).as_deref(), Some("mine"));
        assert_eq!(id(("", ""), None, Some(&old)).as_deref(), Some("old"));
        assert_eq!(id(("", ""), None, None).as_deref(), Some("old"));
        assert!(client_for(("", ""), None, None, &[]).is_none());
    }

    #[test]
    fn reads_accounts_kept_by_earlier_versions() {
        let s: Stored = serde_json::from_str(r#"{"client_id":"c","client_secret":"s","refresh_token":"r","email":"ana@example.com"}"#).unwrap();
        assert_eq!((s.client_id.as_str(), s.refresh_token.as_str(), s.email.as_deref()), ("c", "r", Some("ana@example.com")));
        assert_eq!(serde_json::from_str::<Stored>(r#"{"email":"ana@example.com"}"#).unwrap().email.as_deref(), Some("ana@example.com"));
    }

    #[test]
    fn finds_nested_pdf_parts() {
        let payload = serde_json::json!({
            "mimeType": "multipart/mixed",
            "parts": [
                { "mimeType": "text/plain", "body": { "data": "eA" } },
                { "mimeType": "multipart/alternative", "parts": [
                    { "mimeType": "application/octet-stream", "filename": "Racun.PDF", "body": { "attachmentId": "A1" } }
                ]},
                { "mimeType": "application/pdf", "filename": "uplatnica.pdf", "body": { "attachmentId": "A2" } }
            ]
        });
        let mut out = Vec::new();
        collect_pdf_parts(&payload, &mut out);
        let ids: Vec<_> = out.iter().map(|p| p["body"]["attachmentId"].as_str().unwrap()).collect();
        assert_eq!(ids, ["A1", "A2"]);
    }
}
