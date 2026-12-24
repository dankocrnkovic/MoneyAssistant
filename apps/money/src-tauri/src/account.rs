//! The signed-in account on a computer, for the sync folder and for Outlook.com mail: Microsoft
//! (microsoft.rs) and Google (google.rs). On Android the system's own libraries do this (MsalPlugin.kt, DrivePlugin.kt).
//!
//! The sign-in is in the system browser (oauth.rs). The refresh token stays on this computer, in a
//! file in the app's config folder sealed with a key from the operating system's secret store: a
//! Microsoft token can be longer than Windows Credential Manager takes (2560 bytes). It never
//! reaches the web view, the database or the sync folder. The access token is in memory only.

#[cfg(desktop)]
use crate::oauth::Loopback;
use crate::oauth::{Request, Texts};
use crate::{crypt, secrets};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};
use tauri::async_runtime::Mutex;
use tauri::{AppHandle, Manager};

/// One provider's sign-in, as a static in its module.
pub struct Account {
    /// The name in files and in the secret store ("onedrive").
    pub id: &'static str,
    /// The client registered with the provider; a secret only where the provider gives one to
    /// installed apps (and does not treat it as a secret).
    pub client_id: &'static str,
    pub client_secret: Option<&'static str>,
    pub auth_url: &'static str,
    pub token_url: &'static str,
    pub scope: &'static str,
    /// The host of the address on this computer that the browser returns to.
    pub redirect_host: &'static str,
    /// iPhone and iPad: the address of this app that the sign-in page returns to.
    #[cfg(target_os = "ios")]
    pub app_redirect: &'static str,
    /// Further parameters of the sign-in page.
    pub query: &'static [(&'static str, &'static str)],
    /// What the page asks for, the first time and when the account is known.
    pub prompt: &'static str,
    pub prompt_again: Option<&'static str>,
    pub texts: Texts,
    pub not_signed_in: &'static str,
    pub expired: &'static str,
    /// Before the reason: the provider cannot be reached, or turned the sign-in down.
    pub offline: &'static str,
    pub failed: &'static str,
    pub state: State,
}

pub struct State {
    /// The access token. The lock is held while it is renewed: Microsoft gives a new refresh token
    /// each time, and two renewals at once could save the older one.
    access: Mutex<Option<Access>>,
    /// The number of the sign-in that waits for the browser; a newer one, or cancelling, ends it.
    sign_in: AtomicU64,
}

impl State {
    pub const fn new() -> Self {
        State { access: Mutex::const_new(None), sign_in: AtomicU64::new(0) }
    }
}

struct Access {
    token: String,
    until: SystemTime,
}

#[derive(Serialize, Deserialize, PartialEq, Debug)]
struct Stored {
    refresh_token: String,
    account: String,
}

fn seal(key: &crypt::Key, context: &str, stored: &Stored) -> Result<Vec<u8>, String> {
    crypt::seal(key, context, &serde_json::to_vec(stored).map_err(|e| e.to_string())?)
}

fn unseal(key: &crypt::Key, context: &str, bytes: &[u8]) -> Option<Stored> {
    serde_json::from_slice(&crypt::open(key, context, bytes).ok()?).ok()
}

fn access(json: &Value) -> Option<Access> {
    let token = json["access_token"].as_str()?.to_string();
    let seconds = json["expires_in"].as_u64().unwrap_or(3600).saturating_sub(120);
    // The wall clock: on a Mac the other one stands still while the computer sleeps.
    Some(Access { token, until: SystemTime::now() + Duration::from_secs(seconds) })
}

impl Account {
    // ---------- the token on this computer ----------

    fn file(&self, app: &AppHandle) -> Result<PathBuf, String> {
        Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join(format!("{}.bin", self.id)))
    }

    /// The development build has its own config folder, so it needs its own key too.
    fn key_name(&self, app: &AppHandle) -> String {
        format!("{} {}", self.id, app.config().identifier)
    }

    /// What the token file is sealed for (crypt::seal).
    fn context(&self) -> String {
        format!("{} sign-in", self.id)
    }

    fn load(&self, app: &AppHandle) -> Result<Option<Stored>, String> {
        let bytes = match std::fs::read(self.file(app)?) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };
        // A file whose key is gone, or that is damaged, is a sign-in lost: the user signs in again.
        let Some(key) = secrets::get(app, &self.key_name(app))?.and_then(|s| crypt::key_from_hex(&s)) else { return Ok(None) };
        Ok(unseal(&key, &self.context(), &bytes))
    }

    fn save(&self, app: &AppHandle, stored: &Stored) -> Result<(), String> {
        let name = self.key_name(app);
        let key = match secrets::get(app, &name)?.and_then(|s| crypt::key_from_hex(&s)) {
            Some(key) => key,
            None => {
                let key = crypt::random_key()?;
                secrets::set(app, &name, &crypt::hex(key.as_slice()))?;
                key
            }
        };
        let file = self.file(app)?;
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        // Written next to the file, then moved over it: an interrupted save leaves the previous one.
        let tmp = file.with_extension("tmp");
        std::fs::write(&tmp, seal(&key, &self.context(), stored)?).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &file).map_err(|e| e.to_string())
    }

    // ---------- tokens ----------

    /// POSTs to the token address; the error is the OAuth error code (none without a connection)
    /// and the text for the user.
    async fn post(&self, form: &[(&str, &str)]) -> Result<Value, (Option<String>, String)> {
        let offline = |e: reqwest::Error| (None, format!("{}: {e}", self.offline));
        let mut form = form.to_vec();
        form.push(("client_id", self.client_id));
        form.extend(self.client_secret.map(|s| ("client_secret", s)));
        let http = reqwest::Client::builder().timeout(Duration::from_secs(30)).build().map_err(offline)?;
        let res = http.post(self.token_url).form(&form).send().await.map_err(offline)?;
        let status = res.status();
        let json: Value = serde_json::from_str(&res.text().await.map_err(offline)?).unwrap_or(Value::Null);
        if status.is_success() {
            return Ok(json);
        }
        let code = json["error"].as_str().unwrap_or_default().to_string();
        let shown = if code.is_empty() { format!("HTTP {}", status.as_u16()) } else { code.clone() };
        Err((Some(code), format!("{}: {shown}", self.failed)))
    }

    /// An access token. `refused`: the one the provider has just turned down.
    pub async fn token(&self, app: &AppHandle, refused: Option<&str>) -> Result<String, String> {
        let mut current = self.state.access.lock().await;
        if let Some(a) = current.as_ref()
            && SystemTime::now() < a.until
            && refused != Some(a.token.as_str())
        {
            return Ok(a.token.clone());
        }
        let mut stored = self.load(app)?.ok_or(self.not_signed_in)?;
        let json = self
            .post(&[("grant_type", "refresh_token"), ("refresh_token", &stored.refresh_token), ("scope", self.scope)])
            .await
            .map_err(|(code, message)| match code.as_deref() {
                Some("invalid_grant" | "interaction_required" | "consent_required") => self.expired.to_string(),
                _ => message,
            })?;
        let new = access(&json).ok_or("Prijava nije uspjela.")?;
        let token = new.token.clone();
        if let Some(refresh) = json["refresh_token"].as_str() {
            stored.refresh_token = refresh.to_string();
            self.save(app, &stored)?;
        }
        *current = Some(new);
        Ok(token)
    }

    // ---------- the account ----------

    /// The signed-in account (e-mail), or None.
    pub async fn current(&self, app: &AppHandle) -> Result<Option<String>, String> {
        let _wait = self.state.access.lock().await;
        Ok(self.load(app)?.map(|s| s.account))
    }

    /// Opens the provider's page in the browser and returns its answer with the tokens, for
    /// `finish`. `expected`: the account the page offers first.
    pub async fn authorize(&'static self, app: &AppHandle, expected: Option<&str>) -> Result<Value, String> {
        let request = Request::new()?;
        let (code, redirect) = self.ask(app, &request, expected).await?;
        self.post(&[("grant_type", "authorization_code"), ("code", &code), ("redirect_uri", &redirect), ("code_verifier", &request.verifier)])
            .await
            .map_err(|(_, message)| message)
    }

    /// The address of the provider's page, which returns to `redirect`.
    fn page(&self, request: &Request, redirect: &str, expected: Option<&str>) -> Result<String, String> {
        let mut query = vec![
            ("client_id", self.client_id),
            ("response_type", "code"),
            ("redirect_uri", redirect),
            ("scope", self.scope),
            ("state", request.state.as_str()),
            ("code_challenge", request.challenge.as_str()),
            ("code_challenge_method", "S256"),
        ];
        query.extend(self.query);
        match expected {
            Some(a) => {
                query.push(("login_hint", a));
                query.extend(self.prompt_again.map(|p| ("prompt", p)));
            }
            // The browser may be signed in to more than one account.
            None => query.push(("prompt", self.prompt)),
        }
        reqwest::Url::parse_with_params(self.auth_url, &query).map(String::from).map_err(|e| e.to_string())
    }

    /// The authorization code from the browser, and the address on this computer it came to.
    #[cfg(desktop)]
    async fn ask(&'static self, _app: &AppHandle, request: &Request, expected: Option<&str>) -> Result<(String, String), String> {
        let number = self.state.sign_in.fetch_add(1, Ordering::SeqCst) + 1;
        let back = Loopback::new()?;
        let redirect = format!("http://{}:{}", self.redirect_host, back.port());
        open::that_detached(self.page(request, &redirect, expected)?).map_err(|e| format!("Preglednik se ne može otvoriti: {e}"))?;

        let state = request.state.clone();
        let code = tauri::async_runtime::spawn_blocking(move || {
            back.wait_for_code(&state, &self.texts, || self.state.sign_in.load(Ordering::SeqCst) != number)
        })
        .await
        .map_err(|e| e.to_string())??;
        Ok((code, redirect))
    }

    /// The same from Apple's sheet over the app, where the user can also cancel it.
    #[cfg(target_os = "ios")]
    async fn ask(&'static self, app: &AppHandle, request: &Request, expected: Option<&str>) -> Result<(String, String), String> {
        let scheme = self.app_redirect.split(':').next().unwrap_or_default();
        let address = crate::web_sign_in::run(app, self.page(request, self.app_redirect, expected)?, scheme).await?;
        let address = reqwest::Url::parse(&address).map_err(|e| e.to_string())?;
        let code = crate::oauth::code_of(&crate::oauth::params_of(&address), &request.state, &self.texts)?;
        Ok((code, self.app_redirect.to_string()))
    }

    /// Keeps the sign-in after `authorize`, with the account it turned out to be. Another one than
    /// `expected` is refused: its folder in the cloud is another folder.
    pub async fn finish(&self, app: &AppHandle, json: &Value, account: String, expected: Option<String>) -> Result<String, String> {
        if let Some(e) = expected.filter(|e| !e.eq_ignore_ascii_case(&account)) {
            return Err(format!("Prijavi se računom koji ova baza već koristi: {e}"));
        }
        let refresh_token = json["refresh_token"].as_str().ok_or("Prijava nije uspjela.")?.to_string();
        let new = access(json).ok_or("Prijava nije uspjela.")?;
        let mut current = self.state.access.lock().await;
        self.save(app, &Stored { refresh_token, account: account.clone() })?;
        *current = Some(new);
        Ok(account)
    }

    /// Ends a sign-in that still waits for the browser (its page was closed).
    pub fn cancel(&self) {
        self.state.sign_in.fetch_add(1, Ordering::SeqCst);
    }

    /// Forgets the sign-in on this computer; other devices stay signed in.
    pub async fn sign_out(&self, app: &AppHandle) -> Result<(), String> {
        let mut current = self.state.access.lock().await;
        *current = None;
        match std::fs::remove_file(self.file(app)?) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => {}
        }
        secrets::delete(app, &self.key_name(app))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_sign_in_is_sealed() {
        let key = crypt::random_key().unwrap();
        let long = "M.C5_".to_string() + &"x".repeat(4000); // more than Credential Manager takes
        let stored = Stored { refresh_token: long.clone(), account: "ana@example.com".into() };
        let bytes = seal(&key, "onedrive sign-in", &stored).unwrap();
        assert!(!bytes.windows(20).any(|w| w == &long.as_bytes()[..20]));
        assert_eq!(unseal(&key, "onedrive sign-in", &bytes), Some(stored));
        assert_eq!(unseal(&key, "gdrive sign-in", &bytes), None);
        assert_eq!(unseal(&crypt::random_key().unwrap(), "onedrive sign-in", &bytes), None);
        assert_eq!(unseal(&key, "onedrive sign-in", b"damaged"), None);
    }
}
