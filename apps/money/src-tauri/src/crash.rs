//! What closes the app and what does not.
//!
//! macOS raises Objective-C exceptions inside its own event handling (macOS 27 does it with
//! selected text in a text field). `NSApplication` logs them and goes on, if they can reach it
//! through the frames of tao. With `panic = "abort"` they cannot: Rust closes the app at its
//! first frame. That is why the release profile unwinds.

#[cfg(all(target_os = "macos", panic = "abort"))]
compile_error!("The macOS app needs panic = \"unwind\" ([profile.release] in Cargo.toml): see src/crash.rs");

/// A panic in our own code still closes the app, as with `panic = "abort"`: after one, what is
/// in memory cannot be trusted. Not in development, where the message is enough.
pub fn close_on_panic() {
    if cfg!(debug_assertions) {
        return;
    }
    let report = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        report(info);
        std::process::abort();
    }));
}
