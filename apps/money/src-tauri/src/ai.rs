//! Receipt photos read by an AI provider with the user's own API key. Off
//! until the user turns it on in Settings. What is asked (instructions, schema, category names)
//! comes from the web view (packages/core/src/aiReceipt.ts); this side adds the key, wraps the
//! question in the provider's format and sends it to that provider only.
//!
//! The key is written by the web view once and never read back: it stays in the system's store
//! (src/secrets.rs). Errors carry a kind and a code, never the provider's message, which may
//! repeat a part of the key. Nothing here is logged.
//!
//! With a password on the database the key also goes to the user's other devices, through the
//! sync folder. It is sealed here, so the web view carries only an unreadable text.

use crate::{crypt, secrets, vault};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::AppHandle;
use zeroize::Zeroizing;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const TIMEOUT: Duration = Duration::from_secs(60);
/// Longer than any receipt needs (about 200 items); bounds what one photo can cost.
const MAX_OUTPUT_TOKENS: u32 = 8000;

/// One question: a photo and a JSON schema the answer must follow.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiRequest {
    instructions: String,
    text: String,
    /// JPEG, base64.
    image: String,
    schema_name: String,
    schema: Value,
}

/// Why there is no answer; the web view has a text for each kind (apps/money/src/ai.ts).
#[derive(Debug, Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    NoKey,
    /// The key does not look like one, so it was not saved.
    KeyFormat,
    /// The system's store failed.
    Store,
    Offline,
    Timeout,
    /// The key was refused, or may not use this model.
    Key,
    /// No credit left, or a spending limit reached.
    Quota,
    Rate,
    Region,
    Model,
    Server,
    Refused,
    Incomplete,
    /// Any other answer that cannot be used.
    Response,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct AiError {
    kind: Kind,
    /// HTTP status, the provider's error code or the store's message, for the details.
    code: Option<String>,
}

impl AiError {
    fn new(kind: Kind) -> Self {
        AiError { kind, code: None }
    }
    fn with(kind: Kind, code: impl Into<String>) -> Self {
        AiError { kind, code: Some(code.into()) }
    }
}

/// What differs between providers: address, sign-in, the request around the question, and how
/// the answer and errors look. To add one, implement this and list it in PROVIDERS.
trait Provider: Sync {
    /// Also the name of its key in the system's store ("ai-<id>").
    fn id(&self) -> &'static str;
    fn name(&self) -> &'static str;
    fn model(&self) -> &'static str;
    fn url(&self) -> &'static str;
    fn sign_in(&self, req: reqwest::RequestBuilder, key: &str) -> reqwest::RequestBuilder;
    fn body(&self, request: &AiRequest) -> Value;
    /// The smallest question that shows whether the key, the credit and the model work.
    fn check_body(&self) -> Value;
    /// The JSON text of a successful answer.
    fn answer(&self, body: &Value) -> Result<String, AiError>;
    fn error(&self, status: u16, body: &Value) -> AiError;
}

static PROVIDERS: &[&dyn Provider] = &[&OpenAi];

fn provider(id: &str) -> Result<&'static dyn Provider, AiError> {
    PROVIDERS.iter().copied().find(|p| p.id() == id).ok_or_else(|| AiError::with(Kind::Response, "provider"))
}

// ---------- OpenAI (Responses API) ----------

struct OpenAi;

impl Provider for OpenAi {
    fn id(&self) -> &'static str {
        "openai"
    }
    fn name(&self) -> &'static str {
        "OpenAI"
    }
    fn model(&self) -> &'static str {
        "gpt-6-luna"
    }
    fn url(&self) -> &'static str {
        "https://api.openai.com/v1/responses"
    }
    fn sign_in(&self, req: reqwest::RequestBuilder, key: &str) -> reqwest::RequestBuilder {
        req.bearer_auth(key)
    }

    fn body(&self, r: &AiRequest) -> Value {
        json!({
            "model": self.model(),
            // The answer is not kept for later retrieval (by default it would be, for 30 days).
            "store": false,
            "reasoning": { "effort": "none" },
            "max_output_tokens": MAX_OUTPUT_TOKENS,
            "instructions": r.instructions,
            "input": [{ "role": "user", "content": [
                { "type": "input_text", "text": r.text },
                { "type": "input_image", "image_url": format!("data:image/jpeg;base64,{}", r.image), "detail": "auto" },
            ]}],
            "text": { "format": { "type": "json_schema", "name": r.schema_name, "strict": true, "schema": r.schema } },
        })
    }

    fn check_body(&self) -> Value {
        json!({
            "model": self.model(),
            "store": false,
            "reasoning": { "effort": "none" },
            "max_output_tokens": 16,
            "input": "Reply with OK.",
        })
    }

    fn answer(&self, body: &Value) -> Result<String, AiError> {
        if body["status"] == "incomplete" {
            let reason = body["incomplete_details"]["reason"].as_str().map(clean_code).unwrap_or_default();
            return Err(AiError::with(if reason == "content_filter" { Kind::Refused } else { Kind::Incomplete }, reason));
        }
        let parts = || body["output"].as_array().into_iter().flatten()
            .filter(|o| o["type"] == "message")
            .flat_map(|o| o["content"].as_array().into_iter().flatten());
        if parts().any(|p| p["type"] == "refusal") {
            return Err(AiError::new(Kind::Refused));
        }
        let text: String = parts().filter(|p| p["type"] == "output_text").filter_map(|p| p["text"].as_str()).collect();
        if text.is_empty() { Err(AiError::with(Kind::Response, "empty")) } else { Ok(text) }
    }

    fn error(&self, status: u16, body: &Value) -> AiError {
        let error = &body["error"];
        let code = error["code"].as_str().or(error["type"].as_str()).map(clean_code).unwrap_or_default();
        // Billing errors have a code each and share the type.
        let billing = error["type"] == "insufficient_quota" || code == "insufficient_quota"
            || code.ends_with("_exhausted") || code.ends_with("_limit_exceeded") && code != "rate_limit_exceeded";
        let kind = match status {
            401 => Kind::Key,
            403 if code.contains("country") || code.contains("region") => Kind::Region,
            403 => Kind::Key,
            404 => Kind::Model,
            429 if billing => Kind::Quota,
            429 => Kind::Rate,
            500.. => Kind::Server,
            _ => Kind::Response,
        };
        AiError::with(kind, if code.is_empty() { format!("HTTP {status}") } else { format!("HTTP {status}, {code}") })
    }
}

/// An error code as the provider's identifier only ("model_not_found"), never free text.
fn clean_code(code: &str) -> String {
    if code.len() <= 60 && code.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '_' | '.')) {
        code.to_string()
    } else {
        String::new()
    }
}

// ---------- sending ----------

async fn send(p: &dyn Provider, url: &str, key: &str, body: &Value, connect: Duration, timeout: Duration) -> Result<Value, AiError> {
    let failed = |e: reqwest::Error| {
        AiError::new(if e.is_connect() { Kind::Offline } else if e.is_timeout() { Kind::Timeout } else { Kind::Offline })
    };
    let client = reqwest::Client::builder()
        .user_agent("Money Assistant")
        // The key goes to the provider's address only.
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(connect)
        .timeout(timeout)
        .build()
        .map_err(|_| AiError::with(Kind::Response, "client"))?;
    let req = client.post(url).header("Content-Type", "application/json").body(body.to_string());
    let res = p.sign_in(req, key).send().await.map_err(failed)?;
    let status = res.status();
    let text = res.text().await.map_err(failed)?;
    let json: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if !status.is_success() {
        return Err(p.error(status.as_u16(), &json));
    }
    Ok(json)
}

fn secret_name(p: &dyn Provider) -> String {
    format!("ai-{}", p.id())
}

fn stored_key(app: &AppHandle, p: &dyn Provider) -> Result<String, AiError> {
    secrets::get(app, &secret_name(p)).map_err(|e| AiError::with(Kind::Store, e))?.ok_or(AiError::new(Kind::NoKey))
}

/// The key without the spaces a copy brings along; Err when it cannot be one.
fn tidy_key(key: &str) -> Result<&str, AiError> {
    let key = key.trim();
    if (20..=400).contains(&key.len()) && key.chars().all(|c| c.is_ascii_graphic()) { Ok(key) } else { Err(AiError::new(Kind::KeyFormat)) }
}

// ---------- commands ----------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
    id: &'static str,
    name: &'static str,
    model: &'static str,
    has_key: bool,
}

/// The providers this version knows, and whether a key is saved for each (never the key).
#[tauri::command]
pub async fn ai_providers(app: AppHandle) -> Result<Vec<ProviderInfo>, AiError> {
    PROVIDERS.iter().map(|p| {
        let has_key = secrets::get(&app, &secret_name(*p)).map_err(|e| AiError::with(Kind::Store, e))?.is_some();
        Ok(ProviderInfo { id: p.id(), name: p.name(), model: p.model(), has_key })
    }).collect()
}

#[tauri::command]
pub async fn ai_key_save(app: AppHandle, provider: String, key: String) -> Result<(), AiError> {
    let p = self::provider(&provider)?;
    let at = next_time(&app, p)?;
    store_record(&app, p, &KeyRecord { at, key: Some(tidy_key(&key)?.to_string()) })
}

#[tauri::command]
pub async fn ai_key_delete(app: AppHandle, provider: String) -> Result<(), AiError> {
    let p = self::provider(&provider)?;
    let at = next_time(&app, p)?;
    store_record(&app, p, &KeyRecord { at, key: None })
}

// ---------- the key on the user's other devices ----------

/// The last thing the user did with a provider's key, on any device: saved it, or (None) deleted
/// it. The newest one holds everywhere.
#[derive(Serialize, Deserialize, Clone, PartialEq)]
struct KeyRecord {
    /// Milliseconds since 1970; 0 for a key from before this was noted.
    at: i64,
    key: Option<String>,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn time_name(p: &dyn Provider) -> String {
    format!("{}-time", secret_name(p))
}

fn store_failed(e: String) -> AiError {
    AiError::with(Kind::Store, e)
}

fn local_record(app: &AppHandle, p: &dyn Provider) -> Result<Option<KeyRecord>, AiError> {
    let key = secrets::get(app, &secret_name(p)).map_err(store_failed)?;
    let at = secrets::get(app, &time_name(p)).map_err(store_failed)?.and_then(|s| s.parse().ok());
    Ok(if key.is_none() && at.is_none() { None } else { Some(KeyRecord { at: at.unwrap_or(0), key }) })
}

fn store_record(app: &AppHandle, p: &dyn Provider, r: &KeyRecord) -> Result<(), AiError> {
    match &r.key {
        Some(key) => secrets::set(app, &secret_name(p), key),
        None => secrets::delete(app, &secret_name(p)),
    }
    .and_then(|_| secrets::set(app, &time_name(p), &r.at.to_string()))
    .map_err(store_failed)
}

/// Now, but after what is already known, should the clocks of two devices differ.
fn next_time(app: &AppHandle, p: &dyn Provider) -> Result<i64, AiError> {
    Ok(now_ms().max(local_record(app, p)?.map_or(0, |r| r.at + 1)))
}

#[derive(Debug, PartialEq)]
enum Merge {
    Same,
    /// This device's record goes to the folder.
    Send,
    /// The folder's record comes to this device.
    Take,
}

fn merge(local: Option<&KeyRecord>, folder: Option<&KeyRecord>) -> Merge {
    match (local, folder) {
        (None, None) => Merge::Same,
        (Some(_), None) => Merge::Send,
        (None, Some(_)) => Merge::Take,
        (Some(l), Some(f)) if l == f => Merge::Same,
        // At the same moment: the same choice on every device.
        (Some(l), Some(f)) => if (l.at, &l.key) > (f.at, &f.key) { Merge::Send } else { Merge::Take },
    }
}

/// What the record is sealed for. No file of the sync folder can have such a name, so the
/// commands that read those files for the web view cannot open it.
fn seal_context(p: &dyn Provider) -> String {
    format!("ai key: {}", p.id())
}

fn seal_record(p: &dyn Provider, key: &crypt::Key, r: &KeyRecord) -> Result<String, String> {
    use base64::Engine;
    let plain = Zeroizing::new(serde_json::to_vec(r).map_err(|e| e.to_string())?);
    Ok(base64::engine::general_purpose::STANDARD.encode(crypt::seal(key, &seal_context(p), &plain)?))
}

/// None for a record that is damaged, or sealed with an earlier password: it is then written anew.
fn open_record(p: &dyn Provider, key: &crypt::Key, sealed: &str) -> Option<KeyRecord> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(sealed.trim()).ok()?;
    let plain = Zeroizing::new(crypt::open(key, &seal_context(p), &bytes).ok()?);
    let r: KeyRecord = serde_json::from_slice(&plain).ok()?;
    match &r.key {
        Some(k) if tidy_key(k).ok() != Some(k.as_str()) => None,
        _ => Some(r),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeySync {
    /// The text to write to the folder, if this device knows something newer.
    write: Option<String>,
    /// This device took a key, or its deletion, from the folder.
    changed: bool,
    has_key: bool,
}

/// Compares this device's key with the sealed one from a protected sync folder (`sealed`) and
/// keeps the newer. `folder_key` is the id of the folder's key: without a password there is none,
/// and then this is not called.
#[tauri::command]
pub async fn ai_key_sync(app: AppHandle, provider: String, folder_key: String, sealed: Option<String>) -> Result<KeySync, AiError> {
    let p = self::provider(&provider)?;
    let seal_key = vault::sync_key(&app, &folder_key).map_err(store_failed)?.ok_or_else(|| store_failed(vault::NO_SYNC_KEY.into()))?;
    let folder = sealed.as_deref().and_then(|s| open_record(p, &seal_key, s));
    let mut local = local_record(&app, p)?;
    let step = merge(local.as_ref(), folder.as_ref());
    let mut write = None;
    match step {
        Merge::Same => {}
        Merge::Take => {
            local = folder;
            if let Some(r) = &local {
                store_record(&app, p, r)?;
            }
        }
        Merge::Send => {
            if let Some(r) = &mut local {
                if r.at == 0 {
                    r.at = now_ms();
                    store_record(&app, p, r)?;
                }
                write = Some(seal_record(p, &seal_key, r).map_err(store_failed)?);
            }
        }
    }
    Ok(KeySync { write, changed: step == Merge::Take, has_key: local.is_some_and(|r| r.key.is_some()) })
}

/// Asks the provider one short question without any of the user's data; Ok when it answers.
#[tauri::command]
pub async fn ai_key_check(app: AppHandle, provider: String) -> Result<(), AiError> {
    let p = self::provider(&provider)?;
    let key = stored_key(&app, p)?;
    send(p, p.url(), &key, &p.check_body(), CONNECT_TIMEOUT, TIMEOUT).await.map(|_| ())
}

/// The provider's answer to `request`: JSON text that follows its schema.
#[tauri::command]
pub async fn ai_ask(app: AppHandle, provider: String, request: AiRequest) -> Result<String, AiError> {
    let p = self::provider(&provider)?;
    let key = stored_key(&app, p)?;
    p.answer(&send(p, p.url(), &key, &p.body(&request), CONNECT_TIMEOUT, TIMEOUT).await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    const KEY: &str = "sk-test-not-a-real-key-000";

    fn request() -> AiRequest {
        AiRequest {
            instructions: "Read".into(), text: "c1 Hrana".into(), image: "QUJD".into(),
            schema_name: "receipt".into(), schema: json!({ "type": "object" }),
        }
    }

    /// Answers one request with `response` (after `delay`); returns the address and what came in.
    fn fake(response: &'static str, delay: Duration) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/responses", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
            let mut got = Vec::new();
            let mut buf = [0u8; 4096];
            while let Ok(n) = stream.read(&mut buf) {
                if n == 0 { break }
                got.extend_from_slice(&buf[..n]);
            }
            std::thread::sleep(delay);
            let _ = stream.write_all(response.as_bytes());
            String::from_utf8_lossy(&got).into_owned()
        });
        (url, handle)
    }

    fn run(url: &str, timeout: Duration) -> Result<Value, AiError> {
        tauri::async_runtime::block_on(send(&OpenAi, url, KEY, &OpenAi.body(&request()), Duration::from_secs(2), timeout))
    }

    #[test]
    fn asks_without_storing_and_without_reasoning() {
        let b = OpenAi.body(&request());
        assert_eq!(b["model"], "gpt-6-luna");
        assert_eq!(b["store"], false);
        assert_eq!(b["reasoning"]["effort"], "none");
        assert_eq!(b["text"]["format"]["strict"], true);
        assert_eq!(b["input"][0]["content"][1]["image_url"], "data:image/jpeg;base64,QUJD");
        assert_eq!(OpenAi.check_body()["store"], false);
        assert!(PROVIDERS.iter().all(|p| p.url().starts_with("https://")));
    }

    #[test]
    fn reads_answers() {
        let ok = json!({ "status": "completed", "output": [
            { "type": "reasoning" },
            { "type": "message", "content": [{ "type": "output_text", "text": "{\"a\":1}" }] },
        ]});
        assert_eq!(OpenAi.answer(&ok).unwrap(), "{\"a\":1}");
        let refusal = json!({ "status": "completed", "output": [{ "type": "message", "content": [{ "type": "refusal", "refusal": "No" }] }] });
        assert_eq!(OpenAi.answer(&refusal).unwrap_err().kind, Kind::Refused);
        let cut = json!({ "status": "incomplete", "incomplete_details": { "reason": "max_output_tokens" }, "output": [] });
        assert_eq!(OpenAi.answer(&cut).unwrap_err().kind, Kind::Incomplete);
        assert_eq!(OpenAi.answer(&Value::Null).unwrap_err().kind, Kind::Response);
    }

    #[test]
    fn tells_errors_apart_without_the_providers_text() {
        let error = |status, type_: &str, code: &str| {
            OpenAi.error(status, &json!({ "error": { "message": "Incorrect API key provided: sk-ab***yz", "type": type_, "code": code } }))
        };
        assert_eq!(error(401, "invalid_request_error", "invalid_api_key"), AiError::with(Kind::Key, "HTTP 401, invalid_api_key"));
        assert_eq!(error(403, "request_forbidden", "unsupported_country_region_territory").kind, Kind::Region);
        assert_eq!(error(404, "invalid_request_error", "model_not_found").kind, Kind::Model);
        assert_eq!(error(429, "insufficient_quota", "credit_balance_exhausted").kind, Kind::Quota);
        assert_eq!(error(429, "rate_limit_error", "project_spend_limit_exceeded").kind, Kind::Quota);
        assert_eq!(error(429, "rate_limit_error", "rate_limit_exceeded").kind, Kind::Rate);
        assert_eq!(error(429, "rate_limit_error", "slow_down").kind, Kind::Rate);
        assert_eq!(error(503, "service_unavailable_error", "server_is_overloaded").kind, Kind::Server);
        // Free text where a code should be is dropped.
        assert_eq!(error(400, "x", "Bad key sk-ab").code.unwrap(), "HTTP 400");
        assert_eq!(OpenAi.error(502, &Value::Null), AiError::with(Kind::Server, "HTTP 502"));
    }

    #[test]
    fn checks_the_key_before_saving() {
        assert_eq!(tidy_key(" sk-test-not-a-real-key-000\n").unwrap(), KEY);
        assert!(tidy_key("").is_err());
        assert!(tidy_key("sk-short").is_err());
        assert!(tidy_key("sk-test with spaces inside it").is_err());
    }

    #[test]
    fn the_newest_key_or_deletion_holds() {
        let r = |at, key: Option<&str>| KeyRecord { at, key: key.map(str::to_string) };
        assert_eq!(merge(None, None), Merge::Same);
        assert_eq!(merge(Some(&r(5, Some("a"))), None), Merge::Send);
        assert_eq!(merge(None, Some(&r(5, Some("a")))), Merge::Take);
        assert_eq!(merge(Some(&r(5, Some("a"))), Some(&r(5, Some("a")))), Merge::Same);
        assert_eq!(merge(Some(&r(6, Some("b"))), Some(&r(5, Some("a")))), Merge::Send);
        assert_eq!(merge(Some(&r(5, Some("a"))), Some(&r(6, None))), Merge::Take);
        assert_eq!(merge(Some(&r(7, None)), Some(&r(6, Some("a")))), Merge::Send);
        // A key from before the time was noted gives way.
        assert_eq!(merge(Some(&r(0, Some("z"))), Some(&r(6, Some("a")))), Merge::Take);
        // Two at once: both devices end with the same one.
        assert_eq!(merge(Some(&r(5, Some("a"))), Some(&r(5, Some("b")))), Merge::Take);
        assert_eq!(merge(Some(&r(5, Some("b"))), Some(&r(5, Some("a")))), Merge::Send);
    }

    #[test]
    fn a_sealed_key_opens_only_with_the_folders_key() {
        let (key, other) = (crypt::random_key().unwrap(), crypt::random_key().unwrap());
        let r = KeyRecord { at: 5, key: Some(KEY.into()) };
        let sealed = seal_record(&OpenAi, &key, &r).unwrap();
        assert!(!sealed.contains(KEY));
        assert!(open_record(&OpenAi, &key, &sealed) == Some(r));
        assert!(open_record(&OpenAi, &other, &sealed).is_none());
        assert!(open_record(&OpenAi, &key, "damaged").is_none());
        let bad = seal_record(&OpenAi, &key, &KeyRecord { at: 5, key: Some("not a key".into()) }).unwrap();
        assert!(open_record(&OpenAi, &key, &bad).is_none());
        // The web view's own commands seal and open files by their path, which this never is.
        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD.decode(&sealed).unwrap();
        assert!(crypt::open(&key, "keys/ai-openai", &bytes).is_err());
    }

    #[test]
    fn sends_the_key_in_the_header() {
        let (url, server) = fake("HTTP/1.1 200 OK\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}", Duration::ZERO);
        assert_eq!(run(&url, Duration::from_secs(5)).unwrap()["ok"], true);
        let got = server.join().unwrap();
        assert!(got.to_lowercase().contains(&format!("authorization: bearer {KEY}")));
        assert!(!got.split("\r\n\r\n").nth(1).unwrap().contains(KEY));
    }

    #[test]
    fn does_not_follow_redirects() {
        let (url, _server) = fake("HTTP/1.1 307 Temporary Redirect\r\nLocation: http://127.0.0.1:1/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", Duration::ZERO);
        assert_eq!(run(&url, Duration::from_secs(5)).unwrap_err().kind, Kind::Response);
    }

    #[test]
    fn tells_no_connection_from_a_timeout() {
        let free = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
        assert_eq!(run(&format!("http://{free}/"), Duration::from_secs(5)).unwrap_err().kind, Kind::Offline);
        let (url, _server) = fake("", Duration::from_secs(2));
        assert_eq!(run(&url, Duration::from_millis(700)).unwrap_err().kind, Kind::Timeout);
    }
}
