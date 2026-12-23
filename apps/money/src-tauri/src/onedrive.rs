//! The sync folder in OneDrive through Microsoft Graph: the same operations as the folder on disk
//! in sync.rs, on the folder `Apps/Money Assistant` of the signed-in user's OneDrive. A computer
//! that still syncs that folder through the OneDrive program sees the same files. The access token
//! comes from the sign-in (MSAL in MsalPlugin.kt on Android, microsoft.rs on a computer) and stays
//! on this side; only Graph and the download links it hands out are reached from here.
//!
//! Paths are relative to that folder and checked like the folder on disk. OneDrive stores an
//! upload only when it is complete, so a reader never sees half a file.

use reqwest::StatusCode;
use serde_json::Value;
use std::time::Duration;
use tauri::AppHandle;

/// The folder in the user's OneDrive, as a Graph path (the space encoded).
const FOLDER: &str = "Apps/Money%20Assistant";
const GRAPH: &str = "https://graph.microsoft.com/v1.0/me/drive/root:/";

/// The Graph address of an item below the folder (`rel` "" is the folder itself), followed by
/// `suffix` (":/children", ":/content" or ":"). Only plain names, like the folder on disk.
fn item(rel: &str, suffix: &str) -> Result<String, String> {
    let mut path = FOLDER.to_string();
    for part in rel.split('/').filter(|p| !p.is_empty()) {
        let ok = part != "." && part != ".."
            && part.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
        if !ok {
            return Err(format!("Neispravan naziv u mapi za sinkronizaciju: {part}"));
        }
        path.push('/');
        path.push_str(part);
    }
    Ok(format!("{GRAPH}{path}{suffix}"))
}

/// The signed-in account on Android: MSAL on the Kotlin side.
#[cfg(target_os = "android")]
mod account {
    use serde_json::Value;
    use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
    use tauri::{AppHandle, Manager, Runtime, Wry};

    pub struct Msal<R: Runtime>(PluginHandle<R>);

    pub fn init<R: Runtime>() -> TauriPlugin<R> {
        Builder::new("onedrive")
            .setup(|app, api| {
                app.manage(Msal(api.register_android_plugin("hr.money.app", "MsalPlugin")?));
                Ok(())
            })
            .build()
    }

    fn call(app: &AppHandle, command: &str) -> Result<Value, String> {
        app.state::<Msal<Wry>>().0.run_mobile_plugin::<Value>(command, ()).map_err(|e| match e {
            tauri::plugin::mobile::PluginInvokeError::InvokeRejected(r) => r.message.unwrap_or_else(|| "Prijava nije uspjela.".into()),
            other => other.to_string(),
        })
    }

    /// MSAL renews the token by itself.
    pub async fn token(app: &AppHandle, _refused: Option<&str>) -> Result<String, String> {
        Ok(call(app, "token")?["token"].as_str().ok_or("Nema tokena za OneDrive.")?.to_string())
    }

    pub async fn account(app: &AppHandle) -> Result<Option<String>, String> {
        Ok(call(app, "account")?["username"].as_str().map(str::to_string))
    }

    pub async fn sign_in(app: &AppHandle, _expected: Option<String>) -> Result<String, String> {
        Ok(call(app, "signIn")?["username"].as_str().unwrap_or_default().to_string())
    }

    /// Android's own sign-in page is closed with Back.
    pub fn cancel_sign_in() {}

    pub async fn sign_out(app: &AppHandle) -> Result<(), String> {
        call(app, "signOut").map(|_| ())
    }
}
#[cfg(target_os = "android")]
pub use account::init;
#[cfg(desktop)]
use crate::microsoft as account;

/// How many times a request is sent when OneDrive says it is too busy.
const TRIES: u32 = 4;

/// How long to wait before the next try, or None when the answer is final. OneDrive says how long
/// in Retry-After; a longer wait than a minute is left to the next sync.
fn retry_after(status: StatusCode, header: Option<&str>, tries: u32) -> Option<Duration> {
    if !matches!(status.as_u16(), 429 | 502 | 503 | 504) || tries >= TRIES {
        return None;
    }
    let seconds = header.and_then(|h| h.trim().parse::<u64>().ok()).unwrap_or(1 << tries);
    (seconds <= 60).then(|| Duration::from_secs(seconds))
}

async fn sleep(time: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(time)).await;
}

struct Graph<'a> {
    http: reqwest::Client,
    app: &'a AppHandle,
}

impl<'a> Graph<'a> {
    fn new(app: &'a AppHandle) -> Result<Self, String> {
        let http = reqwest::Client::builder()
            .user_agent("Money Assistant")
            .connect_timeout(Duration::from_secs(20))
            // A whole snapshot of the database can take minutes on a slow connection.
            .timeout(Duration::from_secs(600))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Graph { http, app })
    }

    /// Sends the request, again when the access token was refused (once) or OneDrive is too busy.
    async fn send(&self, req: reqwest::RequestBuilder) -> Result<reqwest::Response, String> {
        let mut token = account::token(self.app, None).await?;
        let mut renewed = false;
        let mut tries = 0;
        loop {
            let this = req.try_clone().ok_or("Zahtjev se ne može ponoviti.")?;
            let res = this.bearer_auth(&token).send().await.map_err(|e| format!("OneDrive nije dostupan: {e}"))?;
            if res.status() == StatusCode::UNAUTHORIZED && !renewed {
                token = account::token(self.app, Some(&token)).await?;
                renewed = true;
                continue;
            }
            let header = res.headers().get("Retry-After").and_then(|h| h.to_str().ok());
            match retry_after(res.status(), header, tries) {
                Some(time) => sleep(time).await,
                None => return Ok(res),
            }
            tries += 1;
        }
    }

    async fn error(res: reqwest::Response) -> String {
        let status = res.status();
        let body = res.text().await.unwrap_or_default();
        let message = serde_json::from_str::<Value>(&body).ok()
            .and_then(|v| v["error"]["message"].as_str().map(str::to_string))
            .unwrap_or_default();
        format!("OneDrive: HTTP {} {message}", status.as_u16())
    }

    /// The file's bytes, or None when it does not exist.
    async fn get(&self, rel: &str) -> Result<Option<Vec<u8>>, String> {
        let res = self.send(self.http.get(item(rel, ":/content")?)).await?;
        if res.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !res.status().is_success() {
            return Err(Self::error(res).await);
        }
        Ok(Some(res.bytes().await.map_err(|e| e.to_string())?.to_vec()))
    }

    /// Writes the whole file (replacing it); Graph makes missing folders on the way.
    async fn put(&self, rel: &str, bytes: Vec<u8>) -> Result<(), String> {
        let req = self.http.put(item(rel, ":/content")?).header("Content-Type", "application/octet-stream").body(bytes);
        let res = self.send(req).await?;
        if !res.status().is_success() {
            return Err(Self::error(res).await);
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn onedrive_list(app: AppHandle, rel: String) -> Result<Vec<String>, String> {
    let g = Graph::new(&app)?;
    let mut url = format!("{}?$select=name&$top=1000", item(&rel, ":/children")?);
    let mut names = Vec::new();
    loop {
        let res = g.send(g.http.get(&url)).await?;
        if res.status() == StatusCode::NOT_FOUND {
            return Ok(names);
        }
        if !res.status().is_success() {
            return Err(Graph::error(res).await);
        }
        let page: Value = serde_json::from_str(&res.text().await.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        names.extend(page["value"].as_array().into_iter().flatten().filter_map(|v| v["name"].as_str().map(str::to_string)));
        match page["@odata.nextLink"].as_str() {
            Some(next) if next.starts_with("https://graph.microsoft.com/") => url = next.to_string(),
            _ => return Ok(names),
        }
    }
}

#[tauri::command]
pub async fn onedrive_read_text(app: AppHandle, rel: String, key: Option<String>) -> Result<Option<String>, String> {
    match Graph::new(&app)?.get(&rel).await? {
        Some(bytes) => crate::vault::unseal_text(&app, &rel, bytes, key.as_deref()),
        None => Ok(None),
    }
}

#[tauri::command]
pub async fn onedrive_write_text(app: AppHandle, rel: String, text: String, key: Option<String>) -> Result<(), String> {
    let bytes = crate::vault::seal_text(&app, &rel, text, key.as_deref())?;
    Graph::new(&app)?.put(&rel, bytes).await
}

#[tauri::command]
pub async fn onedrive_remove(app: AppHandle, rel: String) -> Result<(), String> {
    let g = Graph::new(&app)?;
    let res = g.send(g.http.delete(item(&rel, ":")?)).await?;
    if res.status().is_success() || res.status() == StatusCode::NOT_FOUND {
        Ok(())
    } else {
        Err(Graph::error(res).await)
    }
}

/// Uploads a local file; without `keep` it is deleted in any case, like sync_put_file.
#[tauri::command]
pub async fn onedrive_put_file(app: AppHandle, rel: String, local: String, keep: bool) -> Result<(), String> {
    let bytes = std::fs::read(&local).map_err(|e| e.to_string());
    if !keep {
        let _ = std::fs::remove_file(&local);
    }
    Graph::new(&app)?.put(&rel, bytes?).await
}

/// Downloads a file to a local path (a new database made from a snapshot).
#[tauri::command]
pub async fn onedrive_get_file(app: AppHandle, rel: String, local: String) -> Result<(), String> {
    let bytes = Graph::new(&app)?.get(&rel).await?.ok_or("Datoteka u OneDriveu ne postoji.")?;
    let local = std::path::Path::new(&local);
    if let Some(dir) = local.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = local.with_extension("download");
    std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, local).map_err(|e| e.to_string())
}

/// The signed-in account (e-mail), or None.
#[tauri::command]
pub async fn onedrive_account(app: AppHandle) -> Result<Option<String>, String> {
    account::account(&app).await
}

/// Signs in on Microsoft's page; returns the account (e-mail). `expected`: only this account.
#[tauri::command]
pub async fn onedrive_sign_in(app: AppHandle, expected: Option<String>) -> Result<String, String> {
    account::sign_in(&app, expected).await
}

#[tauri::command]
pub fn onedrive_cancel_sign_in() {
    account::cancel_sign_in();
}

#[tauri::command]
pub async fn onedrive_sign_out(app: AppHandle) -> Result<(), String> {
    account::sign_out(&app).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn items_stay_inside_the_folder() {
        assert_eq!(item("", ":/children").unwrap(), format!("{GRAPH}Apps/Money%20Assistant:/children"));
        assert_eq!(
            item("replicas/abc/000001-000002.jsonl", ":/content").unwrap(),
            format!("{GRAPH}Apps/Money%20Assistant/replicas/abc/000001-000002.jsonl:/content")
        );
        assert!(item("../x", ":").is_err());
        assert!(item("a/../../x", ":").is_err());
        assert!(item("a b", ":").is_err());
        assert!(item("a?b", ":").is_err());
    }

    #[test]
    fn waits_as_long_as_onedrive_says() {
        let busy = StatusCode::TOO_MANY_REQUESTS;
        assert_eq!(retry_after(busy, Some("7"), 0), Some(Duration::from_secs(7)));
        assert_eq!(retry_after(busy, None, 2), Some(Duration::from_secs(4)));
        assert_eq!(retry_after(busy, Some("3600"), 0), None);
        assert_eq!(retry_after(busy, Some("1"), TRIES), None);
        assert_eq!(retry_after(StatusCode::OK, None, 0), None);
        assert_eq!(retry_after(StatusCode::NOT_FOUND, Some("1"), 0), None);
    }
}
