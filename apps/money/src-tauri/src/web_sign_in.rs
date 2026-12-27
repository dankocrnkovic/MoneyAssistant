//! Sign-in on iPhone and iPad: Apple's own sheet over the app shows the provider's page, and only
//! this app gets the address the page returns to (ASWebAuthenticationSession). A computer uses its
//! browser instead (oauth.rs).
//!
//! Xcode links the app, not Rust, so Apple's frameworks that Rust uses must also be listed in
//! tauri.ios.conf.json. Without that the app builds, and crashes when it first uses one.

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{AnyThread, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_authentication_services::{
    ASWebAuthenticationPresentationContextProviding, ASWebAuthenticationSession, ASWebAuthenticationSessionErrorCode,
};
use objc2_foundation::{NSError, NSString, NSURL};
use objc2_ui_kit::{UIApplication, UIWindow, UIWindowScene};
use std::cell::RefCell;
use tauri::AppHandle;

define_class!(
    /// Tells the sheet which window it belongs to.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "MoneySignInAnchor"]
    struct Anchor;

    unsafe impl NSObjectProtocol for Anchor {}

    // The crate lists this method only for macOS; iOS requires it just the same.
    unsafe impl ASWebAuthenticationPresentationContextProviding for Anchor {
        #[unsafe(method_id(presentationAnchorForWebAuthenticationSession:))]
        fn anchor(&self, _session: &ASWebAuthenticationSession) -> Retained<UIWindow> {
            // Without a window the sheet reports an error of its own.
            window(self.mtm()).unwrap_or_else(|| UIWindow::new(self.mtm()))
        }
    }
);

thread_local! {
    /// The sheet on screen: iOS closes it when nobody holds the session, and holds the anchor weakly.
    static OPEN: RefCell<Option<(Retained<ASWebAuthenticationSession>, Retained<Anchor>)>> = const { RefCell::new(None) };
}

/// The app's window on screen.
pub fn window(mtm: MainThreadMarker) -> Option<Retained<UIWindow>> {
    let scenes = UIApplication::sharedApplication(mtm).connectedScenes();
    let windows: Vec<_> = scenes
        .iter()
        .filter_map(|s| s.downcast::<UIWindowScene>().ok())
        .flat_map(|s| s.windows().to_vec())
        .collect();
    windows.iter().find(|w| w.isKeyWindow()).or(windows.first()).cloned()
}

fn start(url: &str, scheme: &str, done: impl Fn(Result<String, String>) + Clone + 'static) -> Result<(), String> {
    const FAILED: &str = "Stranica za prijavu ne može se otvoriti.";
    let mtm = MainThreadMarker::new().ok_or(FAILED)?;
    let url = NSURL::URLWithString(&NSString::from_str(url)).ok_or(FAILED)?;
    let finished = RcBlock::new(move |back: *mut NSURL, error: *mut NSError| {
        // Null or valid for the time of this call.
        let (back, error) = unsafe { (back.as_ref(), error.as_ref()) };
        let address = back.and_then(|u| u.absoluteString()).map(|s| s.to_string());
        done(address.ok_or_else(|| match error {
            Some(e) if e.code() == ASWebAuthenticationSessionErrorCode::CanceledLogin.0 => "Prijava je otkazana.".into(),
            Some(e) => e.localizedDescription().to_string(),
            None => "Prijava nije uspjela.".into(),
        }));
    });
    let anchor: Retained<Anchor> = unsafe { msg_send![Anchor::alloc(mtm), init] };
    // The newer way to name the scheme needs iOS 17.4.
    #[allow(deprecated)]
    let session = unsafe {
        ASWebAuthenticationSession::initWithURL_callbackURLScheme_completionHandler(
            ASWebAuthenticationSession::alloc(), &url, Some(&NSString::from_str(scheme)), RcBlock::as_ptr(&finished),
        )
    };
    unsafe { session.setPresentationContextProvider(Some(ProtocolObject::from_ref(&*anchor))) };
    let started = unsafe { session.start() };
    // A sheet from before gives way to the new one.
    let before = OPEN.with(|open| open.borrow_mut().replace((session, anchor)));
    if let Some((old, _)) = before {
        unsafe { old.cancel() };
    }
    if started { Ok(()) } else { Err(FAILED.into()) }
}

/// Shows the page at `url` and returns the address with `scheme` that it ends at.
pub async fn run(app: &AppHandle, url: String, scheme: &'static str) -> Result<String, String> {
    let (tx, mut rx) = tauri::async_runtime::channel::<Result<String, String>>(1);
    app.run_on_main_thread(move || {
        let answer = tx.clone();
        if let Err(e) = start(&url, scheme, move |result| drop(answer.try_send(result))) {
            let _ = tx.try_send(Err(e));
        }
    })
    .map_err(|e| e.to_string())?;
    rx.recv().await.unwrap_or_else(|| Err("Prijava je prekinuta.".into()))
}
