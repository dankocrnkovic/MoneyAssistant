//! Gmail for bills (docs/05-pametni-racuni.md): sign-in with OAuth 2.0 for installed apps
//! (PKCE, loopback redirect, scope gmail.readonly) and a scan of the bill labels for PDF attachments.
//!
//! Only Google's token host and the Gmail API can be reached from here; the sign-in page opens
//! in the system browser. The refresh token (with the OAuth client) is kept in the operating
//! system's credential store (Windows Credential Manager) and never reaches the web view or the
//! database. PDFs are saved in `bills/` next to the database; the web view reads them back only
//! through `bill_pdf`, which serves files under that folder and nothing else.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

const ALLOWED_HOSTS: &[&str] = &["oauth2.googleapis.com", "gmail.googleapis.com"];
const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
const API: &str = "https://gmail.googleapis.com/gmail/v1/users/me";
const SCOPE: &str = "https://www.googleapis.com/auth/gmail.readonly";
const KEYRING_SERVICE: &str = "hr.money.app";
const KEYRING_USER: &str = "gmail";
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);
/// Messages per scan; a first scan of a long-used label stops here (`truncated`).
const MAX_MESSAGES: usize = 200;
const BILLS_DIR: &str = "bills";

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

/// Access token in memory only, with its expiry.
static ACCESS: Mutex<Option<(String, Instant)>> = Mutex::new(None);

fn cached_access() -> Option<String> {
    let guard = ACCESS.lock().ok()?;
    guard.as_ref().filter(|(_, until)| Instant::now() < *until).map(|(t, _)| t.clone())
}

fn set_access(token: Option<(String, Instant)>) {
    if let Ok(mut guard) = ACCESS.lock() {
        *guard = token;
    }
}

// ---------- credential store ----------

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|e| e.to_string())
}

fn load() -> Result<Option<Stored>, String> {
    match entry()?.get_password() {
        Ok(s) => serde_json::from_str(&s).map(Some).map_err(|e| e.to_string()),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

fn save(s: &Stored) -> Result<(), String> {
    let json = serde_json::to_string(s).map_err(|e| e.to_string())?;
    entry()?.set_password(&json).map_err(|e| e.to_string())
}

fn forget() -> Result<(), String> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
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

fn remember_access(json: &Value) -> Result<String, String> {
    let token = json["access_token"].as_str().ok_or("Google nije vratio pristupni token.")?.to_string();
    let seconds = json["expires_in"].as_u64().unwrap_or(3600).saturating_sub(60);
    set_access(Some((token.clone(), Instant::now() + Duration::from_secs(seconds))));
    Ok(token)
}

async fn access_token() -> Result<String, String> {
    if let Some(t) = cached_access() {
        return Ok(t);
    }
    let stored = load()?.ok_or("Gmail nije povezan.")?;
    let json = post_form(TOKEN_URL, &[
        ("client_id", &stored.client_id),
        ("client_secret", &stored.client_secret),
        ("refresh_token", &stored.refresh_token),
        ("grant_type", "refresh_token"),
    ])
    .await
    .map_err(|e| if e == "invalid_grant" || e == "invalid_client" { RECONNECT.to_string() } else { e })?;
    remember_access(&json)
}

/// GET on the Gmail API (path below users/me, with query); one retry with a fresh token on 401.
async fn api_get(url: &reqwest::Url) -> Result<Value, String> {
    for attempt in 0..2 {
        let token = access_token().await?;
        let res = client()?.get(url.clone()).bearer_auth(&token).send().await.map_err(|e| e.to_string())?;
        let status = res.status();
        if status == reqwest::StatusCode::UNAUTHORIZED && attempt == 0 {
            set_access(None);
            continue;
        }
        let body = res.text().await.map_err(|e| e.to_string())?;
        if !status.is_success() {
            return Err(format!("Gmail: HTTP {status}"));
        }
        return serde_json::from_str(&body).map_err(|e| e.to_string());
    }
    Err(RECONNECT.to_string())
}

fn api_url(path: &str, query: &[(&str, &str)]) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse_with_params(&format!("{API}{path}"), query).map_err(|e| e.to_string())?;
    checked(url.as_str())
}

// ---------- sign-in ----------

fn random_b64(bytes: usize) -> Result<String, String> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|e| e.to_string())?;
    Ok(URL_SAFE_NO_PAD.encode(buf))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GmailStatus {
    connected: bool,
    email: Option<String>,
    /// Client ID of the stored OAuth client (not secret), so the UI can offer to sign in again.
    client_id: Option<String>,
    /// The app has its own client built in: signing in needs no client from the user.
    built_in_client: bool,
}

impl GmailStatus {
    fn of(stored: Option<&Stored>) -> Self {
        GmailStatus {
            connected: stored.is_some_and(|s| !s.refresh_token.is_empty()),
            email: stored.and_then(|s| s.email.clone()),
            client_id: stored.map(|s| s.client_id.clone()),
            built_in_client: BUILT_IN_CLIENT.is_some(),
        }
    }
}

/// Signs in in the system browser and stores the refresh token. The client id and secret come
/// from the user's own Google Cloud project (OAuth client of type "Desktop app"); when both are
/// empty, the stored client is used again (signing in again after the token expired), else the
/// client built into the app.
#[tauri::command]
pub async fn gmail_connect(client_id: String, client_secret: String) -> Result<GmailStatus, String> {
    let (mut client_id, mut client_secret) = (client_id.trim().to_string(), client_secret.trim().to_string());
    if client_id.is_empty() && client_secret.is_empty() {
        if let Some(s) = load()? {
            (client_id, client_secret) = (s.client_id, s.client_secret);
        } else if let Some((id, secret)) = BUILT_IN_CLIENT {
            (client_id, client_secret) = (id.to_string(), secret.to_string());
        }
    }
    if client_id.is_empty() || client_secret.is_empty() {
        return Err("Upiši Client ID i Client secret.".into());
    }
    let verifier = random_b64(32)?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let state = random_b64(16)?;

    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let redirect = format!("http://127.0.0.1:{}", listener.local_addr().map_err(|e| e.to_string())?.port());
    let auth = reqwest::Url::parse_with_params(AUTH_URL, &[
        ("client_id", client_id.as_str()),
        ("redirect_uri", redirect.as_str()),
        ("response_type", "code"),
        ("scope", SCOPE),
        ("code_challenge", challenge.as_str()),
        ("code_challenge_method", "S256"),
        ("state", state.as_str()),
        ("access_type", "offline"),
        // Always ask, so Google always returns a refresh token.
        ("prompt", "consent"),
    ])
    .map_err(|e| e.to_string())?;
    open::that_detached(auth.as_str()).map_err(|e| format!("Preglednik se ne može otvoriti: {e}"))?;

    let code = tauri::async_runtime::spawn_blocking(move || wait_for_code(listener, &state))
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
    remember_access(&json)?;
    // Saved before the profile call, which needs it to refresh the access token if necessary.
    let mut stored = Stored { client_id, client_secret, refresh_token, email: None };
    save(&stored)?;
    stored.email = api_get(&api_url("/profile", &[])?).await?["emailAddress"].as_str().map(str::to_string);
    save(&stored)?;
    Ok(GmailStatus::of(Some(&stored)))
}

/// Waits for Google's redirect to the loopback port and returns the authorization code.
fn wait_for_code(listener: TcpListener, state: &str) -> Result<String, String> {
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + SIGN_IN_TIMEOUT;
    loop {
        match listener.accept() {
            Ok((mut stream, _)) => {
                let Some(params) = read_redirect(&mut stream) else {
                    // Not the redirect (e.g. /favicon.ico): answer and keep waiting.
                    respond(&mut stream, "404 Not Found", "");
                    continue;
                };
                let get = |k: &str| params.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
                if let Some(err) = get("error") {
                    respond(&mut stream, "200 OK", "Prijava je otkazana. Možeš zatvoriti ovu karticu.");
                    return Err(if err == "access_denied" { "Prijava je otkazana.".into() } else { format!("Google je odbio prijavu ({err}).") });
                }
                if get("state").as_deref() != Some(state) {
                    respond(&mut stream, "400 Bad Request", "Neispravan odgovor prijave.");
                    return Err("Neispravan odgovor prijave.".into());
                }
                let Some(code) = get("code") else {
                    respond(&mut stream, "400 Bad Request", "Neispravan odgovor prijave.");
                    return Err("Neispravan odgovor prijave.".into());
                };
                respond(&mut stream, "200 OK", "Gmail je povezan s aplikacijom Money. Možeš zatvoriti ovu karticu.");
                return Ok(code);
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if Instant::now() > deadline {
                    return Err("Prijava nije dovršena u 5 minuta.".into());
                }
                std::thread::sleep(Duration::from_millis(200));
            }
            Err(e) => return Err(e.to_string()),
        }
    }
}

/// Query parameters of the request on the loopback port, when it carries code, state or error.
fn read_redirect(stream: &mut TcpStream) -> Option<Vec<(String, String)>> {
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut buf = [0u8; 8192];
    let n = stream.read(&mut buf).ok()?;
    let request = String::from_utf8_lossy(&buf[..n]);
    let target = request.lines().next()?.split_whitespace().nth(1)?;
    let url = reqwest::Url::parse(&format!("http://127.0.0.1{target}")).ok()?;
    let params: Vec<(String, String)> = url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
    params.iter().any(|(k, _)| k == "code" || k == "error" || k == "state").then_some(params)
}

fn respond(stream: &mut TcpStream, status: &str, message: &str) {
    let body = format!(
        "<!doctype html><html lang=\"hr\"><meta charset=\"utf-8\"><title>Money Assistant</title>\
         <body style=\"font-family:system-ui,sans-serif;padding:3rem\"><p>{message}</p></body></html>"
    );
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.flush();
}

/// Whether Gmail is connected (from the credential store; no network).
#[tauri::command]
pub fn gmail_status() -> Result<GmailStatus, String> {
    Ok(GmailStatus::of(load()?.as_ref()))
}

/// Revokes the token at Google (best effort) and removes it from the credential store.
#[tauri::command]
pub async fn gmail_disconnect() -> Result<(), String> {
    if let Some(stored) = load()? {
        let _ = post_form(REVOKE_URL, &[("token", &stored.refresh_token)]).await;
    }
    set_access(None);
    forget()
}

// ---------- labels ----------

/// The user's own Gmail labels (id, name), from the API.
async fn user_labels() -> Result<Vec<(String, String)>, String> {
    let json = api_get(&api_url("/labels", &[])?).await?;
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
pub async fn gmail_labels() -> Result<Vec<String>, String> {
    Ok(user_labels().await?.into_iter().map(|(_, name)| name).collect())
}

// ---------- scan ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedPdf {
    file_name: String,
    /// Relative to the database folder, with "/" separators, e.g. bills/2026/<id>-racun.pdf.
    path: String,
    sha256: String,
    size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScannedMessage {
    message_id: String,
    /// When Gmail received the message, milliseconds since 1970 (UTC).
    received_ms: i64,
    from: Option<String>,
    subject: Option<String>,
    pdfs: Vec<ScannedPdf>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    messages: Vec<ScannedMessage>,
    /// More messages matched than one scan takes; scan again to continue.
    truncated: bool,
    /// Labels from the settings that Gmail does not have (renamed or deleted there).
    missing_labels: Vec<String>,
}

/// Finds messages with PDF attachments under any of `labels` received after `after` (seconds
/// since 1970), skipping the message ids in `skip`, and saves their PDFs in bills/ next to
/// `db_path`. One query per label: Gmail combines several labelIds with AND.
#[tauri::command]
pub async fn gmail_scan(labels: Vec<String>, after: i64, db_path: String, skip: Vec<String>) -> Result<ScanResult, String> {
    let root = db_folder(&db_path)?;
    let wanted: Vec<String> = labels.iter().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
    if wanted.is_empty() {
        return Err("Dodaj barem jednu Gmail oznaku u Postavkama.".into());
    }
    let existing = user_labels().await?;
    let mut label_ids = Vec::new();
    let mut missing_labels = Vec::new();
    for name in &wanted {
        match existing.iter().find(|(_, n)| n.trim().to_lowercase() == name.to_lowercase()) {
            Some((id, _)) => label_ids.push(id.clone()),
            None => missing_labels.push(name.clone()),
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
            let list = api_get(&api_url("/messages", &params)?).await?;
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
        let msg = api_get(&api_url(&format!("/messages/{id}"), &[("format", "full")])?).await?;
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
            let full = root.join(&rel);
            let bytes = if full.is_file() {
                std::fs::read(&full).map_err(|e| e.to_string())?
            } else {
                let data = match part["body"]["attachmentId"].as_str() {
                    Some(att) => api_get(&api_url(&format!("/messages/{id}/attachments/{att}"), &[])?).await?["data"]
                        .as_str()
                        .unwrap_or("")
                        .to_string(),
                    None => part["body"]["data"].as_str().unwrap_or("").to_string(),
                };
                let bytes = URL_SAFE_NO_PAD.decode(data.trim_end_matches('=')).map_err(|e| e.to_string())?;
                if let Some(dir) = full.parent() {
                    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
                }
                std::fs::write(&full, &bytes).map_err(|e| e.to_string())?;
                bytes
            };
            pdfs.push(ScannedPdf {
                file_name,
                path: rel,
                sha256: Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect(),
                size: bytes.len() as u64,
            });
        }
        messages.push(ScannedMessage { message_id: id, received_ms, from: header("From"), subject: header("Subject"), pdfs });
    }
    Ok(ScanResult { messages, truncated, missing_labels })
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

/// A file name safe on every system, ending in `.ext` (lower case, as given).
fn safe_file_name(name: &str, ext: &str) -> String {
    let mut s: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_' { c } else { '_' })
        .collect();
    if !s.to_lowercase().ends_with(&format!(".{ext}")) {
        s.push('.');
        s.push_str(ext);
    }
    let keep = s.len().saturating_sub(80);
    s[keep..].to_string()
}

/// Calendar year (UTC) of a time in milliseconds since 1970.
fn year_of(ms: i64) -> i64 {
    // Days to civil date (H. Hinnant's algorithm); only the year is needed.
    let z = ms.div_euclid(86_400_000) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    yoe + era * 400 + i64::from(month <= 2)
}

// ---------- saved PDFs ----------

/// The folder of the database file, which must exist.
fn db_folder(db_path: &str) -> Result<PathBuf, String> {
    let p = Path::new(db_path);
    let is_db = p.extension().is_some_and(|e| e.eq_ignore_ascii_case("db"));
    match p.parent() {
        Some(dir) if is_db && p.is_file() => Ok(dir.to_path_buf()),
        _ => Err("Neispravna putanja baze.".into()),
    }
}

/// Bill files kept in bills/: PDFs, and photos of paper bills as phone cameras save them.
const BILL_EXTENSIONS: &[&str] = &["pdf", "jpg", "jpeg", "png", "webp"];

/// The kind of a bill file by its extension (lower case), when it is one the app reads.
fn bill_extension(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_string_lossy().to_lowercase();
    BILL_EXTENSIONS.contains(&ext.as_str()).then_some(ext)
}

/// Whether `bytes` start like a file of that kind, so a renamed file is not taken for a bill.
fn has_signature(ext: &str, bytes: &[u8]) -> bool {
    match ext {
        "pdf" => bytes.starts_with(b"%PDF"),
        "jpg" | "jpeg" => bytes.starts_with(&[0xFF, 0xD8, 0xFF]),
        "png" => bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "webp" => bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP",
        _ => false,
    }
}

/// A saved bill file: `rel` must be a plain path below bills/ (no "..", no absolute path).
pub(crate) fn bill_file(db_path: &str, rel: &str) -> Result<PathBuf, String> {
    let rel_path = Path::new(rel);
    let mut components = rel_path.components();
    let under_bills = components.next() == Some(Component::Normal(BILLS_DIR.as_ref()));
    let plain = rel_path.components().all(|c| matches!(c, Component::Normal(_)));
    if !under_bills || !plain || bill_extension(rel_path).is_none() {
        return Err("Neispravna putanja računa.".into());
    }
    Ok(db_folder(db_path)?.join(rel_path))
}

/// The bytes of a saved bill file, PDF or photo (an ArrayBuffer in the web view).
#[tauri::command]
pub fn bill_pdf(db_path: String, path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = std::fs::read(bill_file(&db_path, &path)?).map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Opens a saved bill file in the system's viewer for it.
#[tauri::command]
pub fn bill_open(db_path: String, path: String) -> Result<(), String> {
    let file = bill_file(&db_path, &path)?;
    if !file.is_file() {
        return Err("Datoteka računa ne postoji.".into());
    }
    open::that_detached(&file).map_err(|e| e.to_string())
}

// ---------- Bills added by hand (drag and drop, file dialog): PDFs and photos ----------

/** Largest file taken by hand; bills and phone photos are far smaller. */
const MAX_IMPORT_BYTES: u64 = 25 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedFile {
    file_name: String,
    /** The saved copy (a PDF or a photo), when the file was taken. */
    pdf: Option<ScannedPdf>,
    /** When the file was last modified (ms since 1970): the bill's "received" date. */
    modified_ms: i64,
    error: Option<String>,
}

/// Copies bill files the user dropped or picked (PDFs, JPG/PNG/WebP photos) into bills/ next to
/// `db_path` (once per content), so they are read like bills from mail. Only real files of those
/// kinds (by name and signature) up to 25 MB; each file gets its own result, so one bad file does
/// not stop the others.
#[tauri::command]
pub fn bill_import(db_path: String, paths: Vec<String>) -> Result<Vec<ImportedFile>, String> {
    let root = db_folder(&db_path)?;
    Ok(paths.iter().map(|p| import_one(&root, Path::new(p))).collect())
}

fn import_one(root: &Path, source: &Path) -> ImportedFile {
    let file_name = source.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let fail = |error: &str| ImportedFile { file_name: file_name.clone(), pdf: None, modified_ms: 0, error: Some(error.to_string()) };
    let lower = file_name.to_lowercase();
    if lower.ends_with(".heic") || lower.ends_with(".heif") {
        return fail("HEIC fotografije nisu podržane: spremi ih kao JPG.");
    }
    let Some(ext) = bill_extension(source) else { return fail("Nije PDF ni fotografija (JPG, PNG, WebP).") };
    let Ok(meta) = std::fs::metadata(source) else { return fail("Datoteka se ne može otvoriti.") };
    if !meta.is_file() {
        return fail("Nije datoteka.");
    }
    if meta.len() > MAX_IMPORT_BYTES {
        return fail("Datoteka je veća od 25 MB.");
    }
    let Ok(bytes) = std::fs::read(source) else { return fail("Datoteka se ne može pročitati.") };
    if !has_signature(&ext, &bytes) {
        return fail(if ext == "pdf" { "Nije PDF." } else { "Nije ispravna slika." });
    }
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let sha256: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    let rel = format!("{BILLS_DIR}/{}/file-{}-{}", year_of(modified_ms), &sha256[..12], safe_file_name(&file_name, &ext));
    let full = root.join(&rel);
    if !full.is_file() {
        if let Some(dir) = full.parent() {
            if let Err(e) = std::fs::create_dir_all(dir) {
                return fail(&e.to_string());
            }
        }
        if let Err(e) = std::fs::write(&full, &bytes) {
            return fail(&e.to_string());
        }
    }
    ImportedFile {
        file_name: file_name.clone(),
        pdf: Some(ScannedPdf { file_name, path: rel, sha256, size: bytes.len() as u64 }),
        modified_ms,
        error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn years() {
        assert_eq!(year_of(0), 1970);
        assert_eq!(year_of(1_798_675_200_000), 2026); // 2026-12-31
        assert_eq!(year_of(1_798_761_600_000), 2027); // 2027-01-01
        assert_eq!(year_of(951_782_400_000), 2000); // 2000-02-29
    }

    #[test]
    fn file_names() {
        assert_eq!(safe_file_name("Račun 11/2026.pdf", "pdf"), "Ra_un_11_2026.pdf");
        assert_eq!(safe_file_name("uplatnica", "pdf"), "uplatnica.pdf");
        assert_eq!(safe_file_name("IMG_2041.JPG", "jpg"), "IMG_2041.JPG");
        assert!(safe_file_name(&"a".repeat(200), "pdf").len() <= 80);
    }

    #[test]
    fn bill_paths_stay_under_bills() {
        let dir = std::env::temp_dir().join(format!("money-gmail-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("x.db");
        std::fs::write(&db, b"").unwrap();
        let db = db.to_string_lossy().to_string();
        assert!(bill_file(&db, "bills/2026/a.pdf").is_ok());
        for bad in ["bills/../x.db", "../bills/a.pdf", "other/a.pdf", "bills/2026/a.exe", "/bills/a.pdf", "C:/bills/a.pdf"] {
            assert!(bill_file(&db, bad).is_err(), "{bad}");
        }
        assert!(bill_file(&dir.join("nope.db").to_string_lossy(), "bills/a.pdf").is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn imports_only_pdfs_and_photos_into_bills() {
        let dir = std::env::temp_dir().join(format!("money-import-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("x.db");
        std::fs::write(&db, b"").unwrap();
        let good = dir.join("Račun HEP.pdf");
        std::fs::write(&good, b"%PDF-1.7 test").unwrap();
        let fake = dir.join("fake.pdf");
        std::fs::write(&fake, b"not a pdf").unwrap();
        let other = dir.join("notes.txt");
        std::fs::write(&other, b"%PDF").unwrap();
        let photo = dir.join("IMG_2041.JPG");
        std::fs::write(&photo, [0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10]).unwrap();
        let png = dir.join("uplatnica.png");
        std::fs::write(&png, b"%PDF fake").unwrap();
        let heic = dir.join("IMG_2042.HEIC");
        std::fs::write(&heic, b"....ftypheic").unwrap();
        let paths = [&good, &fake, &other, &dir.join("missing.pdf"), &photo, &png, &heic]
            .map(|p| p.to_string_lossy().to_string())
            .to_vec();
        let out = bill_import(db.to_string_lossy().to_string(), paths).unwrap();
        let pdf = out[0].pdf.as_ref().expect("the real PDF is taken");
        assert!(pdf.path.starts_with("bills/") && pdf.path.ends_with("-Ra_un_HEP.pdf"), "{}", pdf.path);
        assert!(dir.join(&pdf.path).is_file());
        assert_eq!(out[1].error.as_deref(), Some("Nije PDF."));
        assert_eq!(out[2].error.as_deref(), Some("Nije PDF ni fotografija (JPG, PNG, WebP)."));
        assert_eq!(out[3].error.as_deref(), Some("Datoteka se ne može otvoriti."));
        let jpg = out[4].pdf.as_ref().expect("the photo is taken");
        assert!(jpg.path.ends_with("-IMG_2041.JPG"), "{}", jpg.path);
        assert!(bill_file(&db.to_string_lossy(), &jpg.path).is_ok());
        assert_eq!(out[5].error.as_deref(), Some("Nije ispravna slika."));
        assert_eq!(out[6].error.as_deref(), Some("HEIC fotografije nisu podržane: spremi ih kao JPG."));
        // The same content again is stored once.
        let again = bill_import(db.to_string_lossy().to_string(), vec![good.to_string_lossy().to_string()]).unwrap();
        assert_eq!(again[0].pdf.as_ref().unwrap().path, pdf.path);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn only_google_hosts() {
        assert!(checked("https://gmail.googleapis.com/gmail/v1/users/me/labels").is_ok());
        assert!(checked("https://oauth2.googleapis.com/token").is_ok());
        assert!(checked("http://gmail.googleapis.com/x").is_err());
        assert!(checked("https://accounts.google.com/x").is_err());
        assert!(checked("https://evil.example/gmail.googleapis.com").is_err());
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
