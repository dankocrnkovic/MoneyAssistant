//! What the web view is told on iPhone and iPad before the page loads.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::Runtime;

/// Sets `__MONEY_OS__` (src/db.ts): the web view of an iPad calls itself a Mac.
///
/// A debug build also runs the script in the file named by MONEY_SELFTEST: nobody can tap in the
/// simulator on GitHub, so scripts/ios-selftest.js walks through the screens there.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    #[allow(unused_mut)]
    let mut script = String::from("window.__MONEY_OS__ = 'ios';");
    #[cfg(debug_assertions)]
    if let Some(test) = std::env::var_os("MONEY_SELFTEST").and_then(|f| std::fs::read_to_string(f).ok()) {
        script.push('\n');
        script.push_str(&test);
    }
    Builder::new("ios").js_init_script(script).build()
}
