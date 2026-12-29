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
/// For the short questions: the check of a key and the list of models.
const TIMEOUT: Duration = Duration::from_secs(60);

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

/// How much the model thinks before it answers.
#[derive(Deserialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Effort {
    /// Not at all; not every model allows it.
    None,
    Low,
    Medium,
    High,
}

impl Effort {
    /// How long to wait for the answer.
    fn timeout(self) -> Duration {
        Duration::from_secs(match self { Effort::None | Effort::Low => 60, Effort::Medium => 120, Effort::High => 180 })
    }
    /// Bounds what one photo can cost. The longest receipts (about 200 items) need 8000 tokens;
    /// thinking counts as output too.
    fn max_output_tokens(self) -> u32 {
        match self { Effort::None | Effort::Low => 8_000, Effort::Medium => 16_000, Effort::High => 25_000 }
    }
}

/// The model that answers and how much it thinks. The web view offers them (src/aiModels.ts).
#[derive(Deserialize, Debug, Clone)]
pub struct Choice {
    model: String,
    effort: Effort,
}

impl Choice {
    /// A model's id comes from the provider's list, or from another device through the database.
    fn checked(self) -> Result<Self, AiError> {
        let ok = (1..=80).contains(&self.model.len())
            && self.model.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '.'));
        if ok { Ok(self) } else { Err(AiError::with(Kind::Model, "id")) }
    }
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
    /// No such model for this key, or one that cannot do what is asked.
    Model,
    /// The provider refused the request for a reason only its message tells.
    Request,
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
    fn url(&self) -> &'static str;
    /// The list of models the key may use.
    fn models_url(&self) -> &'static str;
    fn sign_in(&self, req: reqwest::RequestBuilder, key: &str) -> reqwest::RequestBuilder;
    fn body(&self, request: &AiRequest, choice: &Choice) -> Value;
    /// The smallest question that shows whether the key, the credit and the model work.
    fn check_body(&self, choice: &Choice) -> Value;
    /// The JSON text of a successful answer.
    fn answer(&self, body: &Value) -> Result<String, AiError>;
    fn error(&self, status: u16, body: &Value) -> AiError;
}

static PROVIDERS: &[&dyn Provider] = &[&OpenAi, &Anthropic];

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
    fn url(&self) -> &'static str {
        "https://api.openai.com/v1/responses"
    }
    fn models_url(&self) -> &'static str {
        "https://api.openai.com/v1/models"
    }
    fn sign_in(&self, req: reqwest::RequestBuilder, key: &str) -> reqwest::RequestBuilder {
        req.bearer_auth(key)
    }

    fn body(&self, r: &AiRequest, choice: &Choice) -> Value {
        json!({
            "model": choice.model,
            // The answer is not kept for later retrieval (by default it would be, for 30 days).
            "store": false,
            "reasoning": { "effort": openai_effort(choice.effort) },
            "max_output_tokens": choice.effort.max_output_tokens(),
            "instructions": r.instructions,
            "input": [{ "role": "user", "content": [
                { "type": "input_text", "text": r.text },
                { "type": "input_image", "image_url": format!("data:image/jpeg;base64,{}", r.image), "detail": "auto" },
            ]}],
            "text": { "format": { "type": "json_schema", "name": r.schema_name, "strict": true, "schema": r.schema } },
        })
    }

    fn check_body(&self, choice: &Choice) -> Value {
        json!({
            "model": choice.model,
            "store": false,
            "reasoning": { "effort": openai_effort(choice.effort) },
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
            // This model does not take the effort, or a photo.
            400 if code.starts_with("unsupported_") => Kind::Model,
            429 if billing => Kind::Quota,
            429 => Kind::Rate,
            500.. => Kind::Server,
            _ => Kind::Response,
        };
        AiError::with(kind, if code.is_empty() { format!("HTTP {status}") } else { format!("HTTP {status}, {code}") })
    }
}

fn openai_effort(effort: Effort) -> &'static str {
    match effort {
        Effort::None => "none",
        Effort::Low => "low",
        Effort::Medium => "medium",
        Effort::High => "high",
    }
}

// ---------- Anthropic (Messages API) ----------

struct Anthropic;

/// The version of the API the requests and answers below are written for.
const ANTHROPIC_VERSION: &str = "2026-10-21";

/// The body with the model and how much it thinks. Not thinking is a switch of its own there,
/// and goes with the lowest effort.
fn anthropic_body(choice: &Choice, max_tokens: u32, content: Value) -> Value {
    let effort = match choice.effort {
        Effort::None | Effort::Low => "low",
        Effort::Medium => "medium",
        Effort::High => "high",
    };
    let mut body = json!({
        "model": choice.model,
        "max_tokens": max_tokens,
        "messages": [{ "role": "user", "content": content }],
        "output_config": { "effort": effort },
    });
    if choice.effort == Effort::None {
        body["thinking"] = json!({ "type": "disabled" });
    }
    body
}

/// The schema as Anthropic takes it: a list of values that may also be null becomes a choice
/// between the list and null.
fn anthropic_schema(schema: &Value) -> Value {
    match schema {
        Value::Object(o) => {
            if let (Some(Value::Array(types)), Some(Value::Array(values))) = (o.get("type"), o.get("enum")) {
                if let Some(of) = types.iter().find(|t| *t != "null") {
                    let values: Vec<&Value> = values.iter().filter(|v| !v.is_null()).collect();
                    return json!({ "anyOf": [{ "type": of, "enum": values }, { "type": "null" }] });
                }
            }
            Value::Object(o.iter().map(|(k, v)| (k.clone(), anthropic_schema(v))).collect())
        }
        Value::Array(a) => Value::Array(a.iter().map(anthropic_schema).collect()),
        other => other.clone(),
    }
}

impl Provider for Anthropic {
    fn id(&self) -> &'static str {
        "anthropic"
    }
    fn name(&self) -> &'static str {
        "Anthropic"
    }
    fn url(&self) -> &'static str {
        "https://api.anthropic.com/v1/messages"
    }
    fn models_url(&self) -> &'static str {
        "https://api.anthropic.com/v1/models?limit=1000"
    }
    fn sign_in(&self, req: reqwest::RequestBuilder, key: &str) -> reqwest::RequestBuilder {
        req.header("x-api-key", key).header("anthropic-version", ANTHROPIC_VERSION)
    }

    fn body(&self, r: &AiRequest, choice: &Choice) -> Value {
        let mut body = anthropic_body(choice, choice.effort.max_output_tokens(), json!([
            { "type": "image", "source": { "type": "base64", "media_type": "image/jpeg", "data": r.image } },
            { "type": "text", "text": r.text },
        ]));
        body["system"] = json!(r.instructions);
        body["output_config"]["format"] = json!({ "type": "json_schema", "schema": anthropic_schema(&r.schema) });
        body
    }

    fn check_body(&self, choice: &Choice) -> Value {
        anthropic_body(choice, 16, json!("Reply with OK."))
    }

    fn answer(&self, body: &Value) -> Result<String, AiError> {
        let reason = body["stop_reason"].as_str().map(clean_code).unwrap_or_default();
        match reason.as_str() {
            "end_turn" => {}
            "refusal" => return Err(AiError::new(Kind::Refused)),
            "max_tokens" | "model_context_window_exceeded" => return Err(AiError::with(Kind::Incomplete, reason)),
            _ => return Err(AiError::with(Kind::Response, reason)),
        }
        // Thinking comes in blocks of its own.
        let text: String = body["content"].as_array().into_iter().flatten()
            .filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect();
        if text.is_empty() { Err(AiError::with(Kind::Response, "empty")) } else { Ok(text) }
    }

    fn error(&self, status: u16, body: &Value) -> AiError {
        let error = &body["error"];
        let code = error["details"]["error_code"].as_str().or(error["type"].as_str()).map(clean_code).unwrap_or_default();
        let kind = match status {
            401 | 403 => Kind::Key,
            402 => Kind::Quota,
            404 => Kind::Model,
            429 if code.ends_with("_spend_limit_reached") => Kind::Quota,
            429 => Kind::Rate,
            // Also the user's own spending limit, and a key that needs a workspace named.
            400 => Kind::Request,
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

/// Sends `body`, or only asks for the address without one.
async fn send(p: &dyn Provider, url: &str, key: &str, body: Option<&Value>, connect: Duration, timeout: Duration) -> Result<Value, AiError> {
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
    let req = match body {
        Some(body) => client.post(url).header("Content-Type", "application/json").body(body.to_string()),
        None => client.get(url),
    };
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
    has_key: bool,
}

/// The providers this version knows, and whether a key is saved for each (never the key).
#[tauri::command]
pub async fn ai_providers(app: AppHandle) -> Result<Vec<ProviderInfo>, AiError> {
    PROVIDERS.iter().map(|p| {
        let has_key = secrets::get(&app, &secret_name(*p)).map_err(|e| AiError::with(Kind::Store, e))?.is_some();
        Ok(ProviderInfo { id: p.id(), name: p.name(), has_key })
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
pub async fn ai_key_check(app: AppHandle, provider: String, choice: Choice) -> Result<(), AiError> {
    let p = self::provider(&provider)?;
    let choice = choice.checked()?;
    let key = stored_key(&app, p)?;
    send(p, p.url(), &key, Some(&p.check_body(&choice)), CONNECT_TIMEOUT, TIMEOUT).await.map(|_| ())
}

/// The models the key may use, as the provider lists them; src/aiModels.ts picks those that can
/// read a receipt. Nothing but the key is sent.
#[tauri::command]
pub async fn ai_models(app: AppHandle, provider: String) -> Result<Value, AiError> {
    let p = self::provider(&provider)?;
    let key = stored_key(&app, p)?;
    let mut list = send(p, p.models_url(), &key, None, CONNECT_TIMEOUT, TIMEOUT).await?;
    match list["data"].take() {
        models @ Value::Array(_) => Ok(models),
        _ => Err(AiError::with(Kind::Response, "models")),
    }
}

/// The provider's answer to `request`: JSON text that follows its schema.
#[tauri::command]
pub async fn ai_ask(app: AppHandle, provider: String, choice: Choice, request: AiRequest) -> Result<String, AiError> {
    let p = self::provider(&provider)?;
    let choice = choice.checked()?;
    let key = stored_key(&app, p)?;
    p.answer(&send(p, p.url(), &key, Some(&p.body(&request, &choice)), CONNECT_TIMEOUT, choice.effort.timeout()).await?)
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

    fn choice(model: &str, effort: Effort) -> Choice {
        Choice { model: model.into(), effort }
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
        tauri::async_runtime::block_on(send(&OpenAi, url, KEY, Some(&OpenAi.body(&request(), &choice("gpt-6-luna", Effort::None))), Duration::from_secs(2), timeout))
    }

    #[test]
    fn asks_without_storing_and_without_reasoning() {
        let luna = choice("gpt-6-luna", Effort::None);
        let b = OpenAi.body(&request(), &luna);
        assert_eq!(b["model"], "gpt-6-luna");
        assert_eq!(b["store"], false);
        assert_eq!(b["reasoning"]["effort"], "none");
        assert_eq!(b["text"]["format"]["strict"], true);
        assert_eq!(b["input"][0]["content"][1]["image_url"], "data:image/jpeg;base64,QUJD");
        assert_eq!(b["max_output_tokens"], 8000);
        assert_eq!(OpenAi.check_body(&luna)["store"], false);
        assert_eq!(OpenAi.body(&request(), &choice("gpt-6.2-sol", Effort::High))["reasoning"]["effort"], "high");
        assert!(PROVIDERS.iter().all(|p| p.url().starts_with("https://") && p.models_url().starts_with("https://")));
    }

    #[test]
    fn asks_anthropic_in_its_own_format() {
        let b = Anthropic.body(&request(), &choice("claude-haiku-5-5", Effort::Low));
        assert_eq!(b["model"], "claude-haiku-5-5");
        assert_eq!(b["system"], "Read");
        assert_eq!(b["max_tokens"], 8000);
        assert_eq!(b["output_config"], json!({ "effort": "low", "format": { "type": "json_schema", "schema": { "type": "object" } } }));
        assert_eq!(b["messages"][0]["content"], json!([
            { "type": "image", "source": { "type": "base64", "media_type": "image/jpeg", "data": "QUJD" } },
            { "type": "text", "text": "c1 Hrana" },
        ]));
        assert!(b.get("thinking").is_none());
        let off = Anthropic.body(&request(), &choice("claude-haiku-5-5", Effort::None));
        assert_eq!(off["thinking"]["type"], "disabled");
        assert_eq!(Anthropic.check_body(&choice("claude-opus-5-6", Effort::High))["max_tokens"], 16);
    }

    #[test]
    fn more_thinking_gets_more_time_and_room() {
        let all = [Effort::None, Effort::Low, Effort::Medium, Effort::High];
        assert!(all.is_sorted_by_key(|e| e.timeout()) && all.is_sorted_by_key(|e| e.max_output_tokens()));
    }

    #[test]
    fn a_list_of_values_or_null_becomes_a_choice_for_anthropic() {
        let schema = json!({ "type": "object", "properties": {
            "payment": { "type": ["string", "null"], "enum": ["cash", "card", null] },
            "items": { "type": "array", "items": { "type": "object", "properties": { "name": { "type": ["string", "null"] } } } },
        }, "required": ["payment", "items"] });
        let s = anthropic_schema(&schema);
        assert_eq!(s["properties"]["payment"], json!({ "anyOf": [{ "type": "string", "enum": ["cash", "card"] }, { "type": "null" }] }));
        assert_eq!(s["properties"]["items"], schema["properties"]["items"]);
        assert_eq!(s["required"], schema["required"]);
    }

    #[test]
    fn takes_only_what_can_be_a_models_id() {
        for id in ["gpt-6.2-sol", "claude-haiku-5-5"] {
            assert!(choice(id, Effort::Low).checked().is_ok());
        }
        for id in ["", "gpt 6", "../models", "GPT-6", "x\ny"] {
            assert_eq!(choice(id, Effort::Low).checked().unwrap_err().kind, Kind::Model);
        }
        assert_eq!(serde_json::from_value::<Choice>(json!({ "model": "m", "effort": "none" })).unwrap().effort, Effort::None);
        assert!(serde_json::from_value::<Choice>(json!({ "model": "m", "effort": "max" })).is_err());
    }

    #[test]
    fn reads_anthropic_answers() {
        let answer = |stop: &str| Anthropic.answer(&json!({ "stop_reason": stop, "content": [
            { "type": "thinking", "thinking": "" }, { "type": "text", "text": "{\"a\":1}" },
        ]}));
        assert_eq!(answer("end_turn").unwrap(), "{\"a\":1}");
        assert_eq!(answer("refusal").unwrap_err().kind, Kind::Refused);
        assert_eq!(answer("max_tokens").unwrap_err(), AiError::with(Kind::Incomplete, "max_tokens"));
        assert_eq!(answer("schema_enforcement_failed").unwrap_err().kind, Kind::Response);
        assert_eq!(Anthropic.answer(&json!({ "stop_reason": "end_turn", "content": [] })).unwrap_err().kind, Kind::Response);
        assert_eq!(Anthropic.answer(&Value::Null).unwrap_err().kind, Kind::Response);
    }

    #[test]
    fn tells_anthropic_errors_apart_without_its_text() {
        let error = |status, type_: &str, code: Option<&str>| Anthropic.error(status,
            &json!({ "type": "error", "error": { "type": type_, "message": "invalid x-api-key sk-ant-ab", "details": { "error_code": code } } }));
        assert_eq!(error(401, "authentication_error", None), AiError::with(Kind::Key, "HTTP 401, authentication_error"));
        assert_eq!(error(402, "billing_error", None).kind, Kind::Quota);
        assert_eq!(error(404, "not_found_error", None).kind, Kind::Model);
        assert_eq!(error(429, "rate_limit_error", None).kind, Kind::Rate);
        assert_eq!(error(429, "rate_limit_error", Some("enforced_spend_limit_reached")), AiError::with(Kind::Quota, "HTTP 429, enforced_spend_limit_reached"));
        assert_eq!(error(400, "invalid_request_error", None).kind, Kind::Request);
        assert_eq!(error(529, "overloaded_error", None).kind, Kind::Server);
        assert_eq!(Anthropic.error(502, &Value::Null), AiError::with(Kind::Server, "HTTP 502"));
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
        assert_eq!(error(400, "invalid_request_error", "unsupported_value").kind, Kind::Model);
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
    fn asks_anthropic_for_its_models_with_the_key_in_its_header() {
        let (url, server) = fake("HTTP/1.1 200 OK\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"data\":[]}", Duration::ZERO);
        let got = tauri::async_runtime::block_on(send(&Anthropic, &url, KEY, None, Duration::from_secs(2), Duration::from_secs(5)));
        assert_eq!(got.unwrap()["data"], json!([]));
        let sent = server.join().unwrap().to_lowercase();
        assert!(sent.starts_with("get "));
        assert!(sent.contains(&format!("x-api-key: {KEY}")) && sent.contains("anthropic-version: 2026-10-21") && !sent.contains("authorization"));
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
