//! The sync folder in OneDrive through Microsoft Graph, for the Android app (docs/07-android.md,
//! chapter 3): the same operations as the folder on disk in sync.rs, on the folder
//! `Apps/Money Assistant` of the signed-in user's OneDrive, the one the desktop app syncs
//! through the OneDrive client. The access token comes from MSAL (MsalPlugin.kt) and stays on
//! this side; only Graph and the download links it hands out are reached from here.
//!
//! Paths are relative to that folder and checked like the folder on disk. OneDrive stores an
//! upload only when it is complete, so a reader never sees half a file.

#[cfg(target_os = "android")]
use serde_json::Value;
#[cfg(target_os = "android")]
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
#[cfg(target_os = "android")]
use tauri::{Manager, Runtime, State, Wry};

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

/// MSAL on the Kotlin side.
#[cfg(target_os = "android")]
pub struct Msal<R: Runtime>(PluginHandle<R>);

#[cfg(target_os = "android")]
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("onedrive")
        .setup(|app, api| {
            app.manage(Msal(api.register_android_plugin("hr.money.app", "MsalPlugin")?));
            Ok(())
        })
        .build()
}

#[cfg(target_os = "android")]
fn msal(msal: &Msal<Wry>, command: &str) -> Result<Value, String> {
    msal.0.run_mobile_plugin::<Value>(command, ()).map_err(|e| match e {
        tauri::plugin::mobile::PluginInvokeError::InvokeRejected(r) => r.message.unwrap_or_else(|| "Prijava nije uspjela.".into()),
        other => other.to_string(),
    })
}

#[cfg(target_os = "android")]
struct Graph {
    http: reqwest::Client,
    token: String,
}

#[cfg(target_os = "android")]
impl Graph {
    fn new(msal_state: &Msal<Wry>) -> Result<Self, String> {
        let token = msal(msal_state, "token")?["token"].as_str().ok_or("Nema tokena za OneDrive.")?.to_string();
        let http = reqwest::Client::builder()
            .user_agent("Money Assistant (Android)")
            .timeout(std::time::Duration::from_secs(120))
            .build()
            .map_err(|e| e.to_string())?;
        Ok(Graph { http, token })
    }

    async fn send(&self, req: reqwest::RequestBuilder) -> Result<reqwest::Response, String> {
        req.bearer_auth(&self.token).send().await.map_err(|e| format!("OneDrive nije dostupan: {e}"))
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
        if res.status() == reqwest::StatusCode::NOT_FOUND {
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

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn onedrive_list(msal: State<'_, Msal<Wry>>, rel: String) -> Result<Vec<String>, String> {
    let g = Graph::new(&msal)?;
    let mut url = format!("{}?$select=name&$top=1000", item(&rel, ":/children")?);
    let mut names = Vec::new();
    loop {
        let res = g.send(g.http.get(&url)).await?;
        if res.status() == reqwest::StatusCode::NOT_FOUND {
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

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn onedrive_read_text(
    app: tauri::AppHandle, msal: State<'_, Msal<Wry>>, rel: String, key: Option<String>,
) -> Result<Option<String>, String> {
    match Graph::new(&msal)?.get(&rel).await? {
        Some(bytes) => crate::vault::unseal_text(&app, &rel, bytes, key.as_deref()),
        None => Ok(None),
    }
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn onedrive_write_text(
    app: tauri::AppHandle, msal: State<'_, Msal<Wry>>, rel: String, text: String, key: Option<String>,
) -> Result<(), String> {
    let bytes = crate::vault::seal_text(&app, &rel, text, key.as_deref())?;
    Graph::new(&msal)?.put(&rel, bytes).await
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn onedrive_remove(msal: State<'_, Msal<Wry>>, rel: String) -> Result<(), String> {
    let g = Graph::new(&msal)?;
    let res = g.send(g.http.delete(item(&rel, ":")?)).await?;
    if res.status().is_success() || res.status() == reqwest::StatusCode::NOT_FOUND {
        Ok(())
    } else {
        Err(Graph::error(res).await)
    }
}

/// Uploads a local file; without `keep` it is deleted in any case, like sync_put_file.
#[cfg(target_os = "android")]
#[tauri::command]
pub async fn onedrive_put_file(msal: State<'_, Msal<Wry>>, rel: String, local: String, keep: bool) -> Result<(), String> {
    let bytes = std::fs::read(&local).map_err(|e| e.to_string());
    if !keep {
        let _ = std::fs::remove_file(&local);
    }
    Graph::new(&msal)?.put(&rel, bytes?).await
}

/// Downloads a file to a local path (a new database made from a snapshot).
#[cfg(target_os = "android")]
#[tauri::command]
pub async fn onedrive_get_file(msal: State<'_, Msal<Wry>>, rel: String, local: String) -> Result<(), String> {
    let bytes = Graph::new(&msal)?.get(&rel).await?.ok_or("Datoteka u OneDriveu ne postoji.")?;
    let local = std::path::Path::new(&local);
    if let Some(dir) = local.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = local.with_extension("download");
    std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, local).map_err(|e| e.to_string())
}

/// The signed-in account (e-mail), or None.
#[cfg(target_os = "android")]
#[tauri::command]
pub async fn onedrive_account(msal: State<'_, Msal<Wry>>) -> Result<Option<String>, String> {
    Ok(self::msal(&msal, "account")?["username"].as_str().map(str::to_string))
}

/// Signs in on Microsoft's page; returns the account (e-mail).
#[cfg(target_os = "android")]
#[tauri::command]
pub async fn onedrive_sign_in(msal: State<'_, Msal<Wry>>) -> Result<String, String> {
    Ok(self::msal(&msal, "signIn")?["username"].as_str().unwrap_or_default().to_string())
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn onedrive_sign_out(msal: State<'_, Msal<Wry>>) -> Result<(), String> {
    self::msal(&msal, "signOut").map(|_| ())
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
}
