//! Gmail for bills: sign-in with OAuth 2.0 for installed apps
//! (PKCE, loopback redirect, scope gmail.readonly) and a scan of the bill labels for PDF attachments.
//!
//! Only Google's token host and the Gmail API can be reached from here; the sign-in page opens
//! in the system browser. The refresh token (with the OAuth client) is kept in the operating
//! system's credential store (Windows Credential Manager) and never reaches the web view or the
//! database. PDFs are saved in `bills/` next to the database (src/files.rs). Desktop only: the
//! loopback sign-in and the credential store have no Android counterpart.

use crate::bills::{db_folder, safe_file_name, year_of, BILLS_DIR};
use crate::mail::{save_pdf, MailAccount, ScanResult, ScannedMessage, MAX_MESSAGES};
use crate::oauth::{Loopback, Request, Texts};
use crate::secrets::store;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const ALLOWED_HOSTS: &[&str] = &["oauth2.googleapis.com", "gmail.googleapis.com"];
const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
const API: &str = "https://gmail.googleapis.com/gmail/v1/users/me";
const SCOPE: &str = "https://www.googleapis.com/auth/gmail.readonly";
/// The accounts that can be connected at once, each by its name in the credential store. The first
/// is the name from when there was only one. One entry each: Windows allows an entry 2560 bytes.
const SLOTS: [&str; 5] = ["gmail", "gmail-2", "gmail-3", "gmail-4", "gmail-5"];
const TEXTS: Texts = Texts { provider: "Google", done: "Gmail je povezan s aplikacijom Money. Možeš zatvoriti ovu karticu." };

/// The app's own OAuth client, built in from google-client.json by build.rs (absent in builds
/// without that file; the user then enters a client in Settings).
const BUILT_IN_CLIENT: Option<(&str, &str)> = match (option_env!("MONEY_GMAIL_CLIENT_ID"), option_env!("MONEY_GMAIL_CLIENT_SECRET")) {
    (Some(id), Some(secret)) => Some((id, secret)),
    _ => None,
};

const RECONNECT: &str = "Prijava u Gmail je istekla ili je opozvana. Ponovno poveži Gmail.";

/// What the credential store holds: the OAuth client of the user's own Google Cloud project
/// and the refresh token.
#[derive(Serialize, Deserialize)]
struct Stored {
    client_id: String,
    client_secret: String,
    refresh_token: String,
    email: Option<String>,
}

/// Access tokens of the accounts in memory only, with their expiry.
static ACCESS: Mutex<BTreeMap<&str, (String, Instant)>> = Mutex::new(BTreeMap::new());

/// The number of the sign-in that waits for the browser; a newer one, or cancelling, ends it.
static SIGN_IN: AtomicU64 = AtomicU64::new(0);

fn cached_access(slot: &str) -> Option<String> {
    let guard = ACCESS.lock().ok()?;
    guard.get(slot).filter(|(_, until)| Instant::now() < *until).map(|(t, _)| t.clone())
}

fn set_access(slot: &'static str, token: Option<(String, Instant)>) {
    if let Ok(mut guard) = ACCESS.lock() {
        match token {
            Some(token) => guard.insert(slot, token),
            None => guard.remove(slot),
        };
    }
}

// ---------- credential store ----------

/// The slot that the web view names.
fn slot(id: &str) -> Result<&'static str, String> {
    SLOTS.into_iter().find(|s| *s == id).ok_or_else(|| "Gmail nije povezan.".to_string())
}

fn load(slot: &str) -> Result<Option<Stored>, String> {
    match store::get(slot)? {
        Some(s) => serde_json::from_str(&s).map(Some).map_err(|e| e.to_string()),
        None => Ok(None),
    }
}

fn save(slot: &str, s: &Stored) -> Result<(), String> {
    store::set(slot, &serde_json::to_string(s).map_err(|e| e.to_string())?)
}

/// The connected accounts with their slots.
fn connected() -> Result<Vec<(&'static str, Stored)>, String> {
    let mut accounts = Vec::new();
    for slot in SLOTS {
        accounts.extend(load(slot)?.map(|s| (slot, s)));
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

/// POSTs a form to Google's token host; returns the JSON body, or the OAuth error code as Err.
async fn post_form(url: &str, form: &[(&str, &str)]) -> Result<Value, String> {
    let res = client()?.post(checked(url)?).form(form).send().await.map_err(|e| e.to_string())?;
    let status = res.status();
    let body = res.text().await.map_err(|e| e.to_string())?;
    let json: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
    if !status.is_success() {
        let code = json["error"].as_str().unwrap_or("");
        return Err(if code.is_empty() { format!("HTTP {status}") } else { code.to_string() });
    }
    Ok(json)
}

/// The access token in Google's answer, with its expiry.
fn access(json: &Value) -> Result<(String, Instant), String> {
    let token = json["access_token"].as_str().ok_or("Google nije vratio pristupni token.")?.to_string();
    let seconds = json["expires_in"].as_u64().unwrap_or(3600).saturating_sub(60);
    Ok((token, Instant::now() + Duration::from_secs(seconds)))
}

async fn access_token(slot: &'static str) -> Result<String, String> {
    if let Some(t) = cached_access(slot) {
        return Ok(t);
    }
    let stored = load(slot)?.ok_or("Gmail nije povezan.")?;
    let json = post_form(TOKEN_URL, &[
        ("client_id", &stored.client_id),
        ("client_secret", &stored.client_secret),
        ("refresh_token", &stored.refresh_token),
        ("grant_type", "refresh_token"),
    ])
    .await
    .map_err(|e| if e == "invalid_grant" || e == "invalid_client" { RECONNECT.to_string() } else { e })?;
    let new = access(&json)?;
    let token = new.0.clone();
    set_access(slot, Some(new));
    Ok(token)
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
async fn api_get(slot: &'static str, url: &reqwest::Url) -> Result<Value, String> {
    for _ in 0..2 {
        if let Some(json) = get_with(&access_token(slot).await?, url).await? {
            return Ok(json);
        }
        set_access(slot, None);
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
pub fn gmail_status() -> Result<GmailStatus, String> {
    let accounts = connected()?;
    Ok(GmailStatus {
        has_client: BUILT_IN_CLIENT.is_some() || !accounts.is_empty(),
        accounts: accounts.into_iter().map(|(slot, s)| MailAccount { id: slot.into(), email: s.email }).collect(),
    })
}

/// Signs in in the system browser and stores the refresh token: `id` again, or another account
/// without it. The client is the account's own when it signs in again; else the given one (only
/// asked for in builds without a client), the one built into the app or that of another account.
#[tauri::command]
pub async fn gmail_connect(id: Option<String>, client_id: String, client_secret: String) -> Result<MailAccount, String> {
    let accounts = connected()?;
    let again = match &id {
        Some(id) => {
            let slot = slot(id)?;
            Some(accounts.iter().find(|(s, _)| *s == slot).ok_or("Gmail nije povezan.")?)
        }
        None if accounts.len() == SLOTS.len() => return Err(format!("Povezati se može najviše {} Gmail računa.", SLOTS.len())),
        None => None,
    };
    let given = (client_id.trim(), client_secret.trim());
    let of = |(_, s): &(&'static str, Stored)| (s.client_id.clone(), s.client_secret.clone());
    let (client_id, client_secret) = match again {
        Some(account) => of(account),
        None if !given.0.is_empty() && !given.1.is_empty() => (given.0.to_string(), given.1.to_string()),
        None => BUILT_IN_CLIENT.map(|(id, secret)| (id.to_string(), secret.to_string()))
            .or_else(|| accounts.first().map(of))
            .ok_or("Upiši Client ID i Client secret.")?,
    };
    let expected = again.and_then(|(_, s)| s.email.clone());

    let number = SIGN_IN.fetch_add(1, Ordering::SeqCst) + 1;
    let request = Request::new()?;
    let back = Loopback::new()?;
    let redirect = format!("http://127.0.0.1:{}", back.port());
    let mut query = vec![
        ("client_id", client_id.as_str()),
        ("redirect_uri", redirect.as_str()),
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
    query.extend(expected.as_deref().map(|e| ("login_hint", e)));
    let auth = reqwest::Url::parse_with_params(AUTH_URL, &query).map_err(|e| e.to_string())?;
    open::that_detached(auth.as_str()).map_err(|e| format!("Preglednik se ne može otvoriti: {e}"))?;

    let verifier = request.verifier.clone();
    let code = tauri::async_runtime::spawn_blocking(move || back.wait_for_code(&request.state, &TEXTS, || SIGN_IN.load(Ordering::SeqCst) != number))
        .await
        .map_err(|e| e.to_string())??;

    let json = post_form(TOKEN_URL, &[
        ("client_id", &client_id),
        ("client_secret", &client_secret),
        ("code", &code),
        ("code_verifier", &verifier),
        ("redirect_uri", &redirect),
        ("grant_type", "authorization_code"),
    ])
    .await
    .map_err(|e| format!("Prijava nije uspjela ({e})."))?;
    let refresh_token = json["refresh_token"].as_str().ok_or("Google nije vratio refresh token.")?.to_string();
    let new = access(&json)?;
    let profile = get_with(&new.0, &api_url("/profile", &[])?).await?.ok_or(RECONNECT)?;
    let email = profile["emailAddress"].as_str().ok_or("Neispravan odgovor prijave.")?.to_string();
    if let Some(e) = expected.filter(|e| !e.eq_ignore_ascii_case(&email)) {
        return Err(format!("Prijavi se istim računom: {e}"));
    }
    // Read again: the sign-in may have taken minutes.
    let slot = match again {
        Some((slot, _)) => *slot,
        None => place(&connected()?, &email).ok_or_else(|| format!("Povezati se može najviše {} Gmail računa.", SLOTS.len()))?,
    };
    save(slot, &Stored { client_id, client_secret, refresh_token, email: Some(email.clone()) })?;
    set_access(slot, Some(new));
    Ok(MailAccount { id: slot.into(), email: Some(email) })
}

/// Ends a sign-in that still waits for the browser (its page was closed).
#[tauri::command]
pub fn gmail_cancel_connect() {
    SIGN_IN.fetch_add(1, Ordering::SeqCst);
}

/// Revokes the account's token at Google (best effort) and removes it from the credential store.
#[tauri::command]
pub async fn gmail_disconnect(id: String) -> Result<(), String> {
    let slot = slot(&id)?;
    if let Some(stored) = load(slot)? {
        let _ = post_form(REVOKE_URL, &[("token", &stored.refresh_token)]).await;
    }
    set_access(slot, None);
    store::delete(slot)
}

// ---------- labels ----------

/// The user's own Gmail labels (id, name), from the API.
async fn user_labels(slot: &'static str) -> Result<Vec<(String, String)>, String> {
    let json = api_get(slot, &api_url("/labels", &[])?).await?;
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
pub async fn gmail_labels(id: String) -> Result<Vec<String>, String> {
    Ok(user_labels(slot(&id)?).await?.into_iter().map(|(_, name)| name).collect())
}

// ---------- scan ----------

/// Finds messages of the account `id` with PDF attachments under any of `labels` received after `after` (seconds
/// since 1970), skipping the message ids in `skip`, and saves their PDFs in bills/ next to
/// `db_path`. One query per label: Gmail combines several labelIds with AND.
#[tauri::command]
pub async fn gmail_scan(
    instances: tauri::State<'_, tauri_plugin_sql::DbInstances>, id: String, labels: Vec<String>, after: i64, db_path: String,
    skip: Vec<String>,
) -> Result<ScanResult, String> {
    let slot = slot(&id)?;
    let root = db_folder(&db_path)?;
    let wanted: Vec<String> = labels.iter().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
    if wanted.is_empty() {
        return Err("Dodaj barem jednu Gmail oznaku u Postavkama.".into());
    }
    let existing = user_labels(slot).await?;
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
            let list = api_get(slot, &api_url("/messages", &params)?).await?;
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
        let msg = api_get(slot, &api_url(&format!("/messages/{id}"), &[("format", "full")])?).await?;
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
                    Some(att) => api_get(slot, &api_url(&format!("/messages/{id}/attachments/{att}"), &[])?).await?["data"]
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
        let stored = |email: &str| Stored { client_id: "c".into(), client_secret: "s".into(), refresh_token: "r".into(), email: Some(email.into()) };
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
