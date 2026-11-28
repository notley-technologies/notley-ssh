//! Hardening for the app window.
//!
//! The web UI runs with the vault unlocked, so script running in it could drive the
//! IPC. Release builds therefore close the browser's own doors into the page:
//! developer tools (already off unless the `devtools` feature is on), browser
//! shortcuts (F12, Ctrl+Shift+I, F5, Ctrl+R, Ctrl+P, Ctrl+U, Shift+Esc...), the
//! page context menu (Inspect, Reload, Save as, Print), zoom and swipe navigation.
//! The window may only show the app itself: navigation elsewhere and new windows
//! are refused, and web links open in the system browser instead.
//!
//! In every build, WebView2's own password and form autofill stay off so the
//! master password is never offered to the browser's credential store.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Runtime, Url};

/// Lock down release builds. Debug builds keep developer tools for development.
pub const LOCKED: bool = !cfg!(debug_assertions);

/// Is this address the app itself?
fn is_app(url: &Url) -> bool {
    match url.scheme() {
        "tauri" => true,
        "http" | "https" => match url.host_str() {
            // Windows and Android serve the bundled app from http(s)://tauri.localhost.
            Some("tauri.localhost") => true,
            // The Vite dev server, in development only.
            Some("localhost") | Some("127.0.0.1") => !LOCKED,
            _ => false,
        },
        "about" => url.as_str() == "about:blank",
        _ => false,
    }
}

/// Refuses navigation away from the app. Web links go to the system browser.
pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("lockdown")
        .on_navigation(|_webview, url| {
            if is_app(url) {
                return true;
            }
            if matches!(url.scheme(), "http" | "https") {
                let _ = tauri_plugin_opener::open_url(url.as_str(), None::<&str>);
            }
            false
        })
        .on_webview_ready(|webview| {
            #[cfg(windows)]
            if let Ok(h) = webview.window().hwnd() {
                crate::sk::MAIN_WINDOW.store(h.0 as isize, std::sync::atomic::Ordering::Relaxed);
            }
            harden(&webview);
        })
        .build()
}

#[cfg(windows)]
fn harden<R: Runtime>(webview: &tauri::Webview<R>) {
    let _ = webview.with_webview(|wv| unsafe {
        if let Err(e) = windows_impl::apply(&wv.controller()) {
            eprintln!("Couldn't apply the WebView2 lockdown: {e}");
        }
    });
}

#[cfg(not(windows))]
fn harden<R: Runtime>(_webview: &tauri::Webview<R>) {
    // macOS (WKWebView) and Linux (WebKitGTK) have no inspector in release builds
    // without the devtools feature, and no browser shortcuts to disable.
}

#[cfg(windows)]
mod windows_impl {
    use super::LOCKED;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{take_pwstr, ContextMenuRequestedEventHandler, NewWindowRequestedEventHandler};
    use windows_core::{Interface, PWSTR};

    /// Context-menu entries kept in text fields; everything else (Inspect, Reload,
    /// Back, Save as, Print, Share...) is removed.
    const KEEP: &[&str] = &["cut", "copy", "paste", "pasteAndMatchStyle", "selectAll", "undo", "redo"];

    pub unsafe fn apply(controller: &ICoreWebView2Controller) -> windows_core::Result<()> {
        let core = controller.CoreWebView2()?;
        let settings = core.Settings()?;

        // Every build: never let WebView2 remember what's typed (master password, passphrases).
        if let Ok(s4) = settings.cast::<ICoreWebView2Settings4>() {
            s4.SetIsPasswordAutosaveEnabled(false)?;
            s4.SetIsGeneralAutofillEnabled(false)?;
        }
        if !LOCKED {
            return Ok(());
        }

        settings.SetAreDevToolsEnabled(false)?;
        settings.SetIsStatusBarEnabled(false)?;
        settings.SetIsZoomControlEnabled(false)?;
        settings.SetAreHostObjectsAllowed(false)?;
        if let Ok(s3) = settings.cast::<ICoreWebView2Settings3>() {
            s3.SetAreBrowserAcceleratorKeysEnabled(false)?;
        }
        if let Ok(s5) = settings.cast::<ICoreWebView2Settings5>() {
            s5.SetIsPinchZoomEnabled(false)?;
        }
        if let Ok(s6) = settings.cast::<ICoreWebView2Settings6>() {
            s6.SetIsSwipeNavigationEnabled(false)?;
        }

        // Trim the context menu to editing commands; no menu at all where there are none.
        if let Ok(core11) = core.cast::<ICoreWebView2_11>() {
            let handler = ContextMenuRequestedEventHandler::create(Box::new(|_sender, args| {
                let Some(args) = args else { return Ok(()) };
                let items = args.MenuItems()?;
                let mut count = 0u32;
                items.Count(&mut count)?;
                for i in (0..count).rev() {
                    let item = items.GetValueAtIndex(i)?;
                    let mut name = PWSTR::null();
                    item.Name(&mut name)?;
                    let name = take_pwstr(name);
                    if !KEEP.contains(&name.as_str()) {
                        items.RemoveValueAtIndex(i)?;
                    }
                }
                // Separators aren't on the list either, so an empty menu means nothing useful: show none.
                let mut left = 0u32;
                items.Count(&mut left)?;
                if left == 0 {
                    args.SetHandled(true)?;
                }
                Ok(())
            }));
            let mut token = Default::default();
            core11.add_ContextMenuRequested(&handler, &mut token)?;
        }

        // No pop-up windows: open web links in the system browser instead.
        let handler = NewWindowRequestedEventHandler::create(Box::new(|_sender, args| {
            let Some(args) = args else { return Ok(()) };
            let mut uri = PWSTR::null();
            args.Uri(&mut uri)?;
            let uri = take_pwstr(uri);
            if uri.starts_with("https://") || uri.starts_with("http://") {
                let _ = tauri_plugin_opener::open_url(uri, None::<&str>);
            }
            args.SetHandled(true)?;
            Ok(())
        }));
        let mut token = Default::default();
        core.add_NewWindowRequested(&handler, &mut token)?;
        Ok(())
    }
}
