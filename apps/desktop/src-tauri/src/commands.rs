//! Commands the UI can invoke (`Commands` in `@dorks/desktop/shell`).

use dorks_shell_core::supervisor::Status;
use dorks_shell_core::window::{WindowMode, WindowTheme};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::updater::{self, UpdateStatus, Updater};
use crate::window;
use crate::state::AppState;

#[tauri::command]
pub fn server_status(state: State<'_, AppState>) -> Status {
    state.status.lock().unwrap().clone()
}

#[tauri::command]
pub async fn restart_server(state: State<'_, AppState>) -> Result<(), String> {
    match state.runtime.lock().await.as_ref() {
        Some(runtime) => {
            runtime.supervisor.restart();
            Ok(())
        }
        None => Err("the server is not set up; see the boot error".into()),
    }
}

#[tauri::command]
pub fn open_data_dir(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    app.opener().open_path(state.paths.root().display().to_string(), None::<&str>).map_err(|e| e.to_string())
}

/// Opens an external web or mailto link in the OS default browser. Used by the UI on single-click in the desktop webview,
/// where WKWebView can swallow `target="_blank"` clicks unless invoked directly.
#[tauri::command]
pub fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    let parsed = tauri::Url::parse(&url).map_err(|e| format!("invalid url: {e}"))?;
    if !matches!(parsed.scheme(), "http" | "https" | "mailto") {
        return Err(format!("unsupported url scheme: {}", parsed.scheme()));
    }
    app.opener().open_url(parsed.as_str(), None::<&str>).map_err(|e| e.to_string())
}

/// Puts plain text on the system clipboard. WKWebView refuses `navigator.clipboard` writes that come after an await (a copied
/// debug ID is minted by the server first) or from a native menu item, which is no user gesture; the shell has no such rule.
/// Not `async`: AppKit is touched on the main thread.
#[tauri::command]
pub fn copy_text(text: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
        use objc2_foundation::NSString;
        let board = NSPasteboard::generalPasteboard();
        board.clearContents();
        // SAFETY: a constant AppKit exports for the process's lifetime.
        let kind = unsafe { NSPasteboardTypeString };
        if board.setString_forType(&NSString::from_str(&text), kind) {
            Ok(())
        } else {
            Err("the clipboard refused the text".into())
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = text;
        Err("no native clipboard on this platform".into())
    }
}

/// Starts system Dictation for the focused composer field. AppKit handles the microphone and inserts the text.
#[tauri::command]
pub fn start_dictation() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use objc2::{sel, MainThreadMarker};
        use objc2_app_kit::NSApplication;

        let mtm = MainThreadMarker::new().ok_or("Dictation requires the main thread.")?;
        let app = NSApplication::sharedApplication(mtm);
        // SAFETY: this is the system Dictation action. AppKit resolves the target from the responder chain.
        if unsafe { app.sendAction_to_from(sel!(startDictation:), None, None) } {
            return Ok(());
        }
    }
    Err("Dictation is unavailable. Check Keyboard settings on your Mac.".into())
}

/// Switches the window between `"onboarding"` (no traffic lights, fixed size, centred) and `"app"` (traffic lights over the
/// content, resizable, remembered frame). The shell remembers the mode for the next launch.
///
/// Deliberately not `async`: Tauri runs plain commands on the main thread, which is where AppKit wants to be touched.
#[tauri::command]
pub fn set_window_mode(app: AppHandle, mode: WindowMode) {
    window::set_mode(&app, mode)
}

/// Sets the window appearance: `"light"`, `"dark"`, or `"system"` (follow macOS, the default). The title bar and the page's
/// `prefers-color-scheme` follow it, so call it whenever the app's theme changes. Remembered across launches. Not `async`, for
/// the same main-thread reason as `set_window_mode`.
#[tauri::command]
pub fn set_window_theme(app: AppHandle, theme: WindowTheme) -> Result<(), String> {
    window::set_theme(&app, theme)
}

/// Where the in-app update stands (see `updater.rs`); `dorks://update` carries every change.
#[tauri::command]
pub fn update_status(updater: State<'_, Updater>) -> UpdateStatus {
    updater.status()
}

/// Downloads and installs the offered update, then relaunches the app (the server is stopped first). Progress arrives as
/// `dorks://update` events; the call only returns if it failed.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    updater::install(&app).await
}

/// The UI route of the last `dorks://` link (see `deep_link.rs`), once: the UI asks when it has loaded, so a link that launched the
/// app is not lost before anything listened for `dorks://open-route`.
#[tauri::command]
pub fn take_open_route(state: tauri::State<'_, crate::state::AppState>) -> Option<String> {
    state.open_route.lock().unwrap().take()
}
