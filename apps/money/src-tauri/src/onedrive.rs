//! The sync folder in OneDrive through Microsoft Graph: the same operations as the folder on disk
//! in sync.rs, on the app's own folder in the signed-in user's OneDrive. The permission
//! (Files.ReadWrite.AppFolder) covers that folder only, so the rest of the OneDrive cannot be
//! reached from here. Microsoft makes the folder in `Apps` and names it after the app
//! registration: `Apps/Money Assistant`, where versions up to 0.9.0 wrote by path with the
//! permission for all files. A computer that still syncs that folder through the OneDrive program
//! sees the same files. The access token comes from the sign-in (MSAL in MsalPlugin.kt on Android,
//! microsoft.rs elsewhere) and stays on this side; only Graph and the download links it hands out
//! are reached from here.
//!
//! Paths are relative to that folder and checked like the folder on disk. OneDrive stores an
//! upload only when it is complete, so a reader never sees half a file.

use crate::graph::{Auth, Graph};
use reqwest::StatusCode;
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::AppHandle;

/// The app's own folder in the user's OneDrive, as Graph calls it.
const FOLDER: &str = "https://graph.microsoft.com/v1.0/me/drive/special/approot";
/// Where that folder must be: the path the other devices use, also older versions of the app and
/// a computer that syncs it through the OneDrive program (sync.rs).
const PARENT: &str = "Apps";
const NAME: &str = "Money Assistant";

/// Whether Graph has shown, since the sign-in, that the app's folder is the expected one.
static FOLDER_CHECKED: AtomicBool = AtomicBool::new(false);

/// The Graph address of an item below the folder (`rel` "" is the folder itself), followed by
/// `suffix` (":/children", ":/content" or ":"). Only plain names, like the folder on disk.
fn item(rel: &str, suffix: &str) -> Result<String, String> {
    let mut path = String::new();
    for part in rel.split('/').filter(|p| !p.is_empty()) {
        let ok = part != "." && part != ".."
            && part.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
        if !ok {
            return Err(format!("Neispravan naziv u mapi za sinkronizaciju: {part}"));
        }
        path.push('/');
        path.push_str(part);
    }
    // The folder itself is addressed without a path, so without the colons around one.
    Ok(if path.is_empty() { format!("{FOLDER}{}", suffix.trim_start_matches(':')) } else { format!("{FOLDER}:{path}{suffix}") })
}

/// Refuses a folder that is not `Apps/Money Assistant`. Microsoft chooses the app's folder: with
/// another name, or in another place, this device would sync apart from the others. `folder`:
/// Graph's item for the app's folder; the parent's path is checked when Graph gives it.
fn check_folder(folder: &Value) -> Result<(), String> {
    let name = folder["name"].as_str().unwrap_or_default();
    // "/drive/root:/Apps": what follows "root:" is the path in the OneDrive.
    let parent = folder["parentReference"]["path"].as_str().and_then(|p| p.split_once("root:")).map(|(_, p)| p.trim_matches('/'));
    if name.eq_ignore_ascii_case(NAME) && parent.is_none_or(|p| p.eq_ignore_ascii_case(PARENT)) {
        return Ok(());
    }
    let found = match parent {
        Some("") => name.to_string(),
        Some(p) => format!("{p}/{name}"),
        None => format!("…/{name}"),
    };
    Err(format!(
        "Microsoft je aplikaciji dao mapu „{found}” umjesto „{PARENT}/{NAME}”. Sinkronizacija kroz OneDrive je zaustavljena da se podaci ne podijele u dvije mape."
    ))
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
#[cfg(any(desktop, target_os = "ios"))]
use crate::microsoft as account;

/// An access token for Microsoft Graph. `refused`: the one Graph has just turned down.
pub async fn token(app: &AppHandle, refused: Option<&str>) -> Result<String, String> {
    account::token(app, refused).await
}

/// Graph for the app's folder, once it is known to be the folder the other devices use. Asking
/// for the folder also makes it, the first time.
async fn graph(app: &AppHandle) -> Result<Graph<'_>, String> {
    let g = Graph::new(Auth::OneDrive(app))?;
    if !FOLDER_CHECKED.load(Ordering::Relaxed) {
        let res = g.send(g.http.get(format!("{FOLDER}?$select=name,parentReference"))).await?;
        if !res.status().is_success() {
            return Err(g.refusal(res).await.text);
        }
        let folder: Value = serde_json::from_str(&res.text().await.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        check_folder(&folder)?;
        FOLDER_CHECKED.store(true, Ordering::Relaxed);
    }
    Ok(g)
}

impl Graph<'_> {
    /// The file's bytes, or None when it does not exist.
    async fn get(&self, rel: &str) -> Result<Option<Vec<u8>>, String> {
        let res = self.send(self.http.get(item(rel, ":/content")?)).await?;
        if res.status() == StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !res.status().is_success() {
            return Err(self.refusal(res).await.text);
        }
        Ok(Some(res.bytes().await.map_err(|e| e.to_string())?.to_vec()))
    }

    /// Writes the whole file (replacing it); Graph makes missing folders on the way.
    async fn put(&self, rel: &str, bytes: Vec<u8>) -> Result<(), String> {
        let req = self.http.put(item(rel, ":/content")?).header("Content-Type", "application/octet-stream").body(bytes);
        let res = self.send(req).await?;
        if !res.status().is_success() {
            return Err(self.refusal(res).await.text);
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn onedrive_list(app: AppHandle, rel: String) -> Result<Vec<String>, String> {
    let g = graph(&app).await?;
    let mut url = format!("{}?$select=name&$top=1000", item(&rel, ":/children")?);
    let mut names = Vec::new();
    loop {
        let res = g.send(g.http.get(&url)).await?;
        if res.status() == StatusCode::NOT_FOUND {
            return Ok(names);
        }
        if !res.status().is_success() {
            return Err(g.refusal(res).await.text);
        }
        let page: Value = serde_json::from_str(&res.text().await.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        names.extend(page["value"].as_array().into_iter().flatten().filter_map(|v| v["name"].as_str().map(str::to_string)));
        match g.next_page(&page) {
            Some(next) => url = next,
            None => return Ok(names),
        }
    }
}

#[tauri::command]
pub async fn onedrive_read_text(app: AppHandle, rel: String, key: Option<String>) -> Result<Option<String>, String> {
    match graph(&app).await?.get(&rel).await? {
        Some(bytes) => crate::vault::unseal_text(&app, &rel, bytes, key.as_deref()),
        None => Ok(None),
    }
}

#[tauri::command]
pub async fn onedrive_write_text(app: AppHandle, rel: String, text: String, key: Option<String>) -> Result<(), String> {
    let bytes = crate::vault::seal_text(&app, &rel, text, key.as_deref())?;
    graph(&app).await?.put(&rel, bytes).await
}

#[tauri::command]
pub async fn onedrive_remove(app: AppHandle, rel: String) -> Result<(), String> {
    let g = graph(&app).await?;
    let res = g.send(g.http.delete(item(&rel, ":")?)).await?;
    if res.status().is_success() || res.status() == StatusCode::NOT_FOUND {
        Ok(())
    } else {
        Err(g.refusal(res).await.text)
    }
}

/// Uploads a local file; without `keep` it is deleted in any case, like sync_put_file.
#[tauri::command]
pub async fn onedrive_put_file(app: AppHandle, rel: String, local: String, keep: bool) -> Result<(), String> {
    let bytes = std::fs::read(&local).map_err(|e| e.to_string());
    if !keep {
        let _ = std::fs::remove_file(&local);
    }
    graph(&app).await?.put(&rel, bytes?).await
}

/// Downloads a file to a local path (a new database made from a snapshot).
#[tauri::command]
pub async fn onedrive_get_file(app: AppHandle, rel: String, local: String) -> Result<(), String> {
    let bytes = graph(&app).await?.get(&rel).await?.ok_or("Datoteka u OneDriveu ne postoji.")?;
    crate::sync::save_download(&local, &bytes)
}

/// The signed-in account (e-mail), or None.
#[tauri::command]
pub async fn onedrive_account(app: AppHandle) -> Result<Option<String>, String> {
    account::account(&app).await
}

/// Signs in on Microsoft's page; returns the account (e-mail). `expected`: only this account.
#[tauri::command]
pub async fn onedrive_sign_in(app: AppHandle, expected: Option<String>) -> Result<String, String> {
    // Another account has another folder.
    FOLDER_CHECKED.store(false, Ordering::Relaxed);
    account::sign_in(&app, expected).await
}

#[tauri::command]
pub fn onedrive_cancel_sign_in() {
    account::cancel_sign_in();
}

#[tauri::command]
pub async fn onedrive_sign_out(app: AppHandle) -> Result<(), String> {
    FOLDER_CHECKED.store(false, Ordering::Relaxed);
    account::sign_out(&app).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn items_stay_inside_the_folder() {
        let folder = "https://graph.microsoft.com/v1.0/me/drive/special/approot";
        assert_eq!(item("", ":/children").unwrap(), format!("{folder}/children"));
        assert_eq!(item("/", ":").unwrap(), folder);
        assert_eq!(item("replicas", ":/children").unwrap(), format!("{folder}:/replicas:/children"));
        assert_eq!(
            item("replicas/abc/000001-000002.jsonl", ":/content").unwrap(),
            format!("{folder}:/replicas/abc/000001-000002.jsonl:/content")
        );
        assert_eq!(item("bills/a.pdf", ":").unwrap(), format!("{folder}:/bills/a.pdf:"));
        assert!(item("../x", ":").is_err());
        assert!(item("a/../../x", ":").is_err());
        assert!(item("a b", ":").is_err());
        assert!(item("a?b", ":").is_err());
        assert!(item("a:b", ":").is_err());
    }

    #[test]
    fn only_the_folder_the_other_devices_use() {
        let folder = |name: &str, parent: Option<&str>| match parent {
            Some(path) => serde_json::json!({ "name": name, "parentReference": { "driveId": "d", "path": path } }),
            None => serde_json::json!({ "name": name, "parentReference": { "driveId": "d" } }),
        };
        assert!(check_folder(&folder("Money Assistant", Some("/drive/root:/Apps"))).is_ok());
        assert!(check_folder(&folder("Money Assistant", Some("/drives/abc/root:/Apps"))).is_ok());
        assert!(check_folder(&folder("money assistant", Some("/drive/root:/apps"))).is_ok());
        // Graph does not always say where the folder is.
        assert!(check_folder(&folder("Money Assistant", None)).is_ok());

        // A second folder next to the one with the data.
        let other = check_folder(&folder("Money Assistant 1", Some("/drive/root:/Apps"))).unwrap_err();
        assert!(other.contains("„Apps/Money Assistant 1” umjesto „Apps/Money Assistant”"), "{other}");
        assert!(check_folder(&folder("Money Assistant 1", None)).is_err());
        // The registration's name, or the folder for apps, is another one.
        assert!(check_folder(&folder("Money", Some("/drive/root:/Apps"))).is_err());
        assert!(check_folder(&folder("Money Assistant", Some("/drive/root:/Aplikacije"))).unwrap_err().contains("„Aplikacije/Money Assistant”"));
        assert!(check_folder(&folder("Money Assistant", Some("/drive/root:"))).unwrap_err().contains("„Money Assistant” umjesto"));
        assert!(check_folder(&serde_json::json!({})).is_err());
    }
}
