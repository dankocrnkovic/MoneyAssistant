//! Secrets of this installation (API keys, src/ai.rs) in the operating system's store: Windows
//! Credential Manager and the keychain of macOS and iOS through `keyring`, on Android a file encrypted with
//! a key in the Android Keystore (SecretsPlugin.kt). Only Rust reads them: no command hands a
//! secret to the web view, and they never reach the database, the settings file or the sync folder.

#[cfg(not(target_os = "android"))]
pub use here::{delete, get, set};

#[cfg(not(target_os = "android"))]
/// The app in development (`pnpm app`) keeps its own, so it never uses or changes the real sign-ins.
pub const SERVICE: &str = if cfg!(debug_assertions) { "hr.money.app.dev" } else { "hr.money.app" };

#[cfg(not(target_os = "android"))]
mod here {
    use tauri::AppHandle;

    pub fn get(_app: &AppHandle, name: &str) -> Result<Option<String>, String> {
        super::store::get(name)
    }

    pub fn set(_app: &AppHandle, name: &str, value: &str) -> Result<(), String> {
        super::store::set(name, value)
    }

    pub fn delete(_app: &AppHandle, name: &str) -> Result<(), String> {
        super::store::delete(name)
    }
}

/// A Mac: all of them in one item (src/keychain.rs).
#[cfg(target_os = "macos")]
pub mod store {
    use crate::keychain::STORE;

    pub fn get(name: &str) -> Result<Option<String>, String> {
        STORE.get(name)
    }

    pub fn set(name: &str, value: &str) -> Result<(), String> {
        STORE.set(name, value)
    }

    pub fn delete(name: &str) -> Result<(), String> {
        STORE.delete(name)
    }
}

#[cfg(not(any(target_os = "android", target_os = "macos")))]
pub mod store {
    fn entry(name: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(super::SERVICE, name).map_err(|e| e.to_string())
    }

    pub fn get(name: &str) -> Result<Option<String>, String> {
        match entry(name)?.get_password() {
            Ok(s) => Ok(Some(s)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }

    pub fn set(name: &str, value: &str) -> Result<(), String> {
        entry(name)?.set_password(value).map_err(|e| e.to_string())
    }

    pub fn delete(name: &str) -> Result<(), String> {
        match entry(name)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

#[cfg(target_os = "android")]
pub use android::{delete, get, init, set};

/// The Android Keystore on the Kotlin side (SecretsPlugin.kt).
#[cfg(target_os = "android")]
mod android {
    use serde_json::{json, Value};
    use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
    use tauri::{AppHandle, Manager, Runtime, Wry};

    pub struct Secrets<R: Runtime>(PluginHandle<R>);

    pub fn init<R: Runtime>() -> TauriPlugin<R> {
        Builder::new("secrets")
            .setup(|app, api| {
                app.manage(Secrets(api.register_android_plugin("hr.money.app", "SecretsPlugin")?));
                Ok(())
            })
            .build()
    }

    fn call(app: &AppHandle, command: &str, args: Value) -> Result<Value, String> {
        app.state::<Secrets<Wry>>().0.run_mobile_plugin::<Value>(command, args).map_err(|e| match e {
            tauri::plugin::mobile::PluginInvokeError::InvokeRejected(r) => r.message.unwrap_or_else(|| "Android Keystore".into()),
            other => other.to_string(),
        })
    }

    pub fn get(app: &AppHandle, name: &str) -> Result<Option<String>, String> {
        Ok(call(app, "get", json!({ "name": name }))?["value"].as_str().map(str::to_string))
    }

    pub fn set(app: &AppHandle, name: &str, value: &str) -> Result<(), String> {
        call(app, "set", json!({ "name": name, "value": value })).map(|_| ())
    }

    pub fn delete(app: &AppHandle, name: &str) -> Result<(), String> {
        call(app, "delete", json!({ "name": name })).map(|_| ())
    }
}
