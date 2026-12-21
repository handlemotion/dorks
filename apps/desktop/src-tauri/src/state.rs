//! Shared application state and the config handed to the UI.

use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex};

use dorks_shell_core::paths::Paths;
use dorks_shell_core::settings::Settings;
use dorks_shell_core::supervisor::{Status, Supervisor};
use dorks_shell_core::window::{ChromeInfo, WindowMode};
use serde::Serialize;
use tauri::async_runtime::JoinHandle;

/// What the UI needs to talk to the server (`@dorks/desktop/shell`'s `RuntimeConfig`). Contains the owner token, so it only ever
/// goes to the app's own window.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeConfig {
    /// Loopback origin of the UI/API, e.g. `http://127.0.0.1:47821`.
    pub api_url: String,
    pub ui_port: u16,
    pub owner_token: String,
    pub data_dir: String,
    pub version: String,
}

/// Set on `window.__DORKS__` before any page script runs (`@dorks/desktop/shell`'s `WindowConfig`).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowConfig {
    #[serde(flatten)]
    pub config: Option<RuntimeConfig>,
    /// Why the server could not be started, if it could not.
    pub boot_error: Option<String>,
    pub chrome: ChromeInfo,
}

impl WindowConfig {
    /// The `window.__DORKS__` definition, followed by the `<html>` attributes and CSS variables for the chrome.
    ///
    /// Tauri runs initialization scripts on every document the window loads, whatever its origin, and the window may
    /// load a preview's origin inside an iframe (`navigation.rs`). The config holds the owner token, so the script does
    /// nothing unless the top-level page is the bundled UI (`tauri://localhost`, `http://tauri.localhost`) or the hosted
    /// UI (`https://dorks.build`, or `DORKS_UI_URL` when overridden).
    pub fn init_script(&self) -> String {
        let json = serde_json::to_string(self).unwrap_or_else(|_| "{}".into());
        let extra = std::env::var("DORKS_UI_URL")
            .ok()
            .and_then(|v| dorks_shell_core::navigation::remote_ui_url(Some(&v)));
        let guard = dorks_shell_core::navigation::init_script_guard(extra.as_deref());
        format!(
            "if({guard}){{Object.defineProperty(window,'__DORKS__',{{value:Object.freeze({json}),configurable:true}});{}}}",
            self.chrome.page_script()
        )
    }
}

pub struct Runtime {
    pub supervisor: Arc<Supervisor>,
    pub watcher: JoinHandle<()>,
}

pub struct AppState {
    pub paths: Paths,
    pub settings: Mutex<Settings>,
    pub runtime: tokio::sync::Mutex<Option<Runtime>>,
    pub config: Mutex<Option<RuntimeConfig>>,
    pub boot_error: Mutex<Option<String>>,
    pub status: Mutex<Status>,
    /// True once the sidecar is stopped and the app may exit.
    pub shutdown_done: AtomicBool,
    pub quitting: AtomicBool,
    /// The mode the main window has now (see `window.rs`).
    pub window_mode: Mutex<WindowMode>,
    /// Bumped on every move/resize; the debounced save only runs if it is still the latest.
    pub frame_gen: AtomicU64,
    /// The UI route of a `dorks://` link the UI has not taken yet (`deep_link.rs`).
    pub open_route: Mutex<Option<String>>,
}

impl AppState {
    pub fn new(paths: Paths) -> Self {
        Self {
            paths,
            settings: Mutex::new(Settings::default()),
            runtime: tokio::sync::Mutex::new(None),
            config: Mutex::new(None),
            boot_error: Mutex::new(None),
            status: Mutex::new(Status::Starting),
            shutdown_done: AtomicBool::new(false),
            quitting: AtomicBool::new(false),
            window_mode: Mutex::new(WindowMode::default()),
            frame_gen: AtomicU64::new(0),
            open_route: Mutex::new(None),
        }
    }

    pub fn window_config(&self) -> WindowConfig {
        WindowConfig {
            config: self.config.lock().unwrap().clone(),
            boot_error: self.boot_error.lock().unwrap().clone(),
            chrome: ChromeInfo::of(*self.window_mode.lock().unwrap()),
        }
    }
}
