//! What is around the page in the theme chosen in Settings: the title bar on a computer, the status
//! bar on a phone or tablet. The page itself is src/theme.ts.

/// `theme` is "light", "dark" or "system"; `dark` is what the page shows now.
#[cfg(desktop)]
#[tauri::command]
pub async fn app_theme(window: tauri::Window, theme: String, dark: bool) -> Result<(), String> {
    let _ = dark;
    let theme = match theme.as_str() {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => None,
    };
    window.set_theme(theme).map_err(|e| e.to_string())
}

#[cfg(target_os = "ios")]
#[tauri::command]
pub async fn app_theme(app: tauri::AppHandle, theme: String, dark: bool) -> Result<(), String> {
    use objc2_ui_kit::UIUserInterfaceStyle;
    let _ = dark;
    let style = match theme.as_str() {
        "light" => UIUserInterfaceStyle::Light,
        "dark" => UIUserInterfaceStyle::Dark,
        _ => UIUserInterfaceStyle::Unspecified,
    };
    app.run_on_main_thread(move || {
        let window = objc2::MainThreadMarker::new().and_then(crate::web_sign_in::window);
        if let Some(window) = window {
            window.setOverrideUserInterfaceStyle(style);
        }
    })
    .map_err(|e| e.to_string())
}

/// The bars on the Kotlin side (ThemePlugin.kt).
#[cfg(target_os = "android")]
pub struct Bars(tauri::plugin::PluginHandle<tauri::Wry>);

#[cfg(target_os = "android")]
pub fn init() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    use tauri::Manager;
    tauri::plugin::Builder::new("theme")
        .setup(|app, api| {
            app.manage(Bars(api.register_android_plugin("hr.money.app", "ThemePlugin")?));
            Ok(())
        })
        .build()
}

#[cfg(target_os = "android")]
#[tauri::command]
pub async fn app_theme(bars: tauri::State<'_, Bars>, theme: String, dark: bool) -> Result<(), String> {
    let _ = theme;
    bars.0
        .run_mobile_plugin::<serde_json::Value>("bars", serde_json::json!({ "dark": dark }))
        .map(|_| ())
        .map_err(|e| e.to_string())
}
