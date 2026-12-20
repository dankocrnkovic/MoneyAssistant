//! Updates of the Android app (docs/07-android.md). The Tauri updater has no Android support, so
//! the app reads the same latest.json from the newest GitHub release, downloads the APK named in
//! its "android-aarch64" entry and hands it to the system installer (ApkInstallPlugin.kt in the
//! Android project). Android installs it only when it is signed with the same key as the app
//! already installed, so a foreign APK cannot replace it. Only the project's release downloads
//! on GitHub can be reached from here.

use serde::Serialize;
use serde_json::Value;
#[cfg(target_os = "android")]
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
#[cfg(target_os = "android")]
use tauri::{AppHandle, Manager, Runtime, State, Wry};

#[cfg(target_os = "android")]
const LATEST: &str = "https://github.com/dankocrnkovic/MoneyAssistant/releases/latest/download/latest.json";
const DOWNLOADS: &str = "https://github.com/dankocrnkovic/MoneyAssistant/releases/download/";
const PLATFORM: &str = "android-aarch64";
#[cfg(target_os = "android")]
const NO_RELEASE: &str = "Na GitHubu nema objavljene verzije ili nema veze s internetom.";

/// The Kotlin side that starts the system installer.
#[cfg(target_os = "android")]
pub struct Installer<R: Runtime>(PluginHandle<R>);

#[cfg(target_os = "android")]
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("apk-update")
        .setup(|app, api| {
            let handle = api.register_android_plugin("hr.money.app", "ApkInstallPlugin")?;
            app.manage(Installer(handle));
            Ok(())
        })
        .build()
}

#[cfg(target_os = "android")]
fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("Money Assistant (Android)")
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApkUpdate {
    version: String,
    notes: Option<String>,
    date: Option<String>,
    url: String,
}

/// Whether `latest` (from latest.json) is a newer version than `current`.
fn is_newer(latest: &str, current: &str) -> bool {
    match (semver::Version::parse(latest.trim_start_matches('v')), semver::Version::parse(current)) {
        (Ok(l), Ok(c)) => l > c,
        _ => false,
    }
}

/// The APK of a newer version from latest.json, or None when this one is the newest (or the
/// release has no Android build).
fn update_from(json: &Value, current: &str) -> Option<ApkUpdate> {
    let version = json["version"].as_str()?;
    let url = json["platforms"][PLATFORM]["url"].as_str()?;
    if !is_newer(version, current) || !url.starts_with(DOWNLOADS) || !url.ends_with(".apk") {
        return None;
    }
    Some(ApkUpdate {
        version: version.trim_start_matches('v').to_string(),
        notes: json["notes"].as_str().map(str::to_string),
        date: json["pub_date"].as_str().map(str::to_string),
        url: url.to_string(),
    })
}

/// The newer version on GitHub, if any.
#[cfg(target_os = "android")]
#[tauri::command]
pub async fn apk_update_check(app: AppHandle) -> Result<Option<ApkUpdate>, String> {
    let res = client()?.get(LATEST).send().await.map_err(|_| NO_RELEASE.to_string())?;
    if !res.status().is_success() {
        return Err(NO_RELEASE.into());
    }
    let json: Value = serde_json::from_str(&res.text().await.map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    Ok(update_from(&json, &app.package_info().version.to_string()))
}

#[cfg(target_os = "android")]
#[derive(Serialize)]
struct InstallArgs {
    path: String,
}

/// Downloads the APK into the app's cache and opens the system installer with it. Android then
/// asks the user to confirm (the first time also to allow installing from Money Assistant).
#[cfg(target_os = "android")]
#[tauri::command]
pub async fn apk_update_install(app: AppHandle, installer: State<'_, Installer<Wry>>, url: String) -> Result<(), String> {
    if !url.starts_with(DOWNLOADS) || !url.ends_with(".apk") {
        return Err("Adresa nije dopuštena.".into());
    }
    let res = client()?.get(&url).send().await.map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(format!("HTTP {}", res.status()));
    }
    let bytes = res.bytes().await.map_err(|e| e.to_string())?;
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("updates");
    // One update at a time: an older download is not needed any more.
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = dir.join("money-assistant.apk");
    std::fs::write(&file, &bytes).map_err(|e| e.to_string())?;
    installer
        .0
        .run_mobile_plugin::<Value>("install", InstallArgs { path: file.to_string_lossy().into_owned() })
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newer_versions_only() {
        assert!(is_newer("0.1.6", "0.1.5"));
        assert!(is_newer("v0.2.0", "0.1.9"));
        assert!(!is_newer("0.1.5", "0.1.5"));
        assert!(!is_newer("0.1.4", "0.1.5"));
        assert!(!is_newer("nonsense", "0.1.5"));
    }

    #[test]
    fn reads_the_android_entry() {
        let url = format!("{DOWNLOADS}v0.1.6/MoneyAssistant_0.1.6_android-aarch64.apk");
        let json = serde_json::json!({
            "version": "0.1.6", "notes": "n", "pub_date": "2026-12-21T10:00:00Z",
            "platforms": { "android-aarch64": { "signature": "s", "url": url } }
        });
        let u = update_from(&json, "0.1.5").expect("update");
        assert_eq!(u.version, "0.1.6");
        assert!(update_from(&json, "0.1.6").is_none());
        let foreign = serde_json::json!({ "version": "0.1.6", "platforms": { "android-aarch64": { "url": "https://evil.example/x.apk" } } });
        assert!(update_from(&foreign, "0.1.5").is_none());
        let desktop_only = serde_json::json!({ "version": "0.1.6", "platforms": { "windows-x86_64": { "url": url } } });
        assert!(update_from(&desktop_only, "0.1.5").is_none());
    }
}
