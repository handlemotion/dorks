//! Webview navigation policy for the desktop window.
//!
//! WKWebView invokes Tauri's `on_navigation` callback for both top-level navigations and embedded
//! `<iframe>` loads without indicating which frame triggered the navigation. Every origin permitted
//! by `tauri.conf.json`'s `frame-src` (Boat desktop streams, Boat hosted previews, and local/sim
//! previews) must therefore be allowed here; otherwise opening the Computer tab or a preview cancels
//! the iframe and opens its URL in the system browser instead.
//!
//! Explicit external links (`target="_blank"`, `window.open`) go through `on_new_window`, so
//! "Open in a window" / "Open in a new tab" still opens in the default browser even for Boat URLs.

use crate::ota::{OTA_ORIGIN_HTTP, OTA_SCHEME};

/// Hosted web app entry point when explicitly opted into via `DORKS_UI_URL=remote`.
pub const DEFAULT_REMOTE_UI_URL: &str = "https://dorks.build/app";

/// Origin of [`DEFAULT_REMOTE_UI_URL`], trusted to receive `window.__DORKS__` in the top-level webview.
pub const DEFAULT_REMOTE_UI_ORIGIN: &str = "https://dorks.build";

/// Which UI source the main desktop window should load.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UiTarget {
    /// Custom `dorks-ui://` protocol: revalidates `index.html` from `dorks.build/_webapp`,
    /// caches assets locally, and falls back to the bundled UI when offline.
    Ota,
    /// Bundled static `index.html` on `tauri://localhost` (`DORKS_UI_URL=local|bundled|off`).
    Bundled,
    /// Explicit external `http(s)://` URL (`DORKS_UI_URL=remote` or an explicit URL).
    External(String),
}

/// Extracts `scheme://host[:port]` from an `http://` or `https://` URL.
pub fn origin_of(url: &str) -> Option<String> {
    let (scheme, rest) = url.trim().split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    if !matches!(scheme.as_str(), "http" | "https") {
        return None;
    }
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    Some(format!("{scheme}://{}", authority.to_ascii_lowercase()))
}

/// JavaScript condition guarding `window.__DORKS__` injection in the main webview.
///
/// Only the top-level document on the OTA UI origins (`dorks-ui:`, `http://dorks-ui.localhost`),
/// the bundled UI origins (`tauri:`, `http://tauri.localhost`), the hosted UI origin
/// (`https://dorks.build`), or an explicit `DORKS_UI_URL` override origin receives the runtime
/// config and owner token. Embedded iframes (Boat desktop, previews) never do.
pub fn init_script_guard(extra_origin: Option<&str>) -> String {
    let mut origins = vec![
        format!("location.protocol==='{OTA_SCHEME}:'"),
        format!("location.origin==='{OTA_ORIGIN_HTTP}'"),
        "location.protocol==='tauri:'".to_string(),
        "location.origin==='http://tauri.localhost'".to_string(),
        format!("location.origin==='{DEFAULT_REMOTE_UI_ORIGIN}'"),
    ];
    if let Some(extra) = extra_origin.and_then(origin_of) {
        if extra != "http://tauri.localhost" && extra != OTA_ORIGIN_HTTP && extra != DEFAULT_REMOTE_UI_ORIGIN {
            if let Ok(quoted) = serde_json::to_string(&extra) {
                origins.push(format!("location.origin==={quoted}"));
            }
        }
    }
    format!("window===window.top&&({})", origins.join("||"))
}

/// Resolves which UI target to load from `DORKS_UI_URL`:
/// - unset/empty/`"ota"` -> [`UiTarget::Ota`] (`dorks-ui://localhost/index.html`, revalidated from `dorks.build/_webapp`)
/// - `"local"` / `"bundled"` / `"off"` -> [`UiTarget::Bundled`] (`tauri://localhost/index.html`)
/// - `"remote"` -> [`UiTarget::External`] (`https://dorks.build/app`)
/// - `http(s)://...` -> [`UiTarget::External`]
pub fn ui_target(override_val: Option<&str>) -> UiTarget {
    match override_val.map(str::trim) {
        None | Some("") => UiTarget::Ota,
        Some(v) if v.eq_ignore_ascii_case("ota") => UiTarget::Ota,
        Some(v) if v.eq_ignore_ascii_case("local") || v.eq_ignore_ascii_case("bundled") || v.eq_ignore_ascii_case("off") => {
            UiTarget::Bundled
        }
        Some(v) if v.eq_ignore_ascii_case("remote") => UiTarget::External(DEFAULT_REMOTE_UI_URL.to_string()),
        Some(v) if v.starts_with("https://") || v.starts_with("http://") => UiTarget::External(v.to_string()),
        Some(_) => UiTarget::Ota,
    }
}

/// Resolves an explicit external UI URL from `DORKS_UI_URL`, if one was requested.
pub fn remote_ui_url(override_val: Option<&str>) -> Option<String> {
    match ui_target(override_val) {
        UiTarget::External(url) => Some(url),
        UiTarget::Ota | UiTarget::Bundled => None,
    }
}

/// Returns `true` when `url` (given as its scheme and optional host) may load inside the desktop
/// webview (either as the OTA/bundled/hosted UI or inside an embedded `<iframe>`).
pub fn allow_in_webview(scheme: &str, host: Option<&str>) -> bool {
    let scheme = scheme.to_ascii_lowercase();
    if matches!(scheme.as_str(), "tauri" | "about" | "data" | "blob") || scheme == OTA_SCHEME {
        return true;
    }
    let Some(host) = host else {
        return false;
    };
    let host = host.to_ascii_lowercase();
    match scheme.as_str() {
        "http" | "https" if matches!(host.as_str(), "tauri.localhost" | "dorks-ui.localhost" | "localhost" | "127.0.0.1") => true,
        "https" if host == "dorks.build" => true,
        "https" => is_boat_subdomain(&host),
        _ => false,
    }
}

fn is_boat_subdomain(host: &str) -> bool {
    host.strip_suffix(".on.boat.dev")
        .is_some_and(|sub| !sub.is_empty() && !sub.starts_with('.') && !sub.ends_with('.'))
}

#[cfg(test)]
mod tests {
    use super::{allow_in_webview, init_script_guard, origin_of, remote_ui_url, ui_target, UiTarget, DEFAULT_REMOTE_UI_URL};

    #[test]
    fn extracts_http_and_https_origins() {
        assert_eq!(origin_of("https://dorks.build/app").as_deref(), Some("https://dorks.build"));
        assert_eq!(origin_of("HTTPS://DORKS.BUILD/acme/dorks?x=1").as_deref(), Some("https://dorks.build"));
        assert_eq!(origin_of("http://127.0.0.1:8788/app").as_deref(), Some("http://127.0.0.1:8788"));
        assert_eq!(origin_of("tauri://localhost"), None);
        assert_eq!(origin_of("dorks-ui://localhost"), None);
        assert_eq!(origin_of("https://user@dorks.build/app"), None);
    }

    #[test]
    fn builds_top_level_init_script_guard_for_ota_bundled_and_hosted_origins() {
        let default = init_script_guard(None);
        assert!(default.starts_with("window===window.top&&("));
        assert!(default.contains("location.protocol==='dorks-ui:'"));
        assert!(default.contains("location.origin==='http://dorks-ui.localhost'"));
        assert!(default.contains("location.protocol==='tauri:'"));
        assert!(default.contains("location.origin==='http://tauri.localhost'"));
        assert!(default.contains("location.origin==='https://dorks.build'"));

        assert_eq!(init_script_guard(Some("https://dorks.build/app")), default);

        let custom = init_script_guard(Some("http://127.0.0.1:8788/app"));
        assert!(custom.contains(r#"location.origin==="http://127.0.0.1:8788""#));
    }

    #[test]
    fn resolves_ui_target_and_remote_overrides() {
        assert_eq!(ui_target(None), UiTarget::Ota);
        assert_eq!(ui_target(Some("")), UiTarget::Ota);
        assert_eq!(ui_target(Some("ota")), UiTarget::Ota);
        assert_eq!(ui_target(Some("local")), UiTarget::Bundled);
        assert_eq!(ui_target(Some("bundled")), UiTarget::Bundled);
        assert_eq!(ui_target(Some("off")), UiTarget::Bundled);
        assert_eq!(ui_target(Some("remote")), UiTarget::External(DEFAULT_REMOTE_UI_URL.into()));
        assert_eq!(ui_target(Some("http://127.0.0.1:8788/app")), UiTarget::External("http://127.0.0.1:8788/app".into()));

        assert_eq!(remote_ui_url(None), None);
        assert_eq!(remote_ui_url(Some("local")), None);
        assert_eq!(remote_ui_url(Some("remote")).as_deref(), Some(DEFAULT_REMOTE_UI_URL));
        assert_eq!(remote_ui_url(Some("https://dorks.build/app")).as_deref(), Some("https://dorks.build/app"));
    }

    #[test]
    fn allows_hosted_dorks_build_over_https() {
        assert!(allow_in_webview("https", Some("dorks.build")));
        assert!(allow_in_webview("HTTPS", Some("DORKS.BUILD")));
        assert!(!allow_in_webview("http", Some("dorks.build")));
        assert!(!allow_in_webview("https", Some("evil-dorks.build")));
    }

    #[test]
    fn allows_ota_bundled_ui_and_local_schemes() {
        assert!(allow_in_webview("dorks-ui", Some("localhost")));
        assert!(allow_in_webview("http", Some("dorks-ui.localhost")));
        assert!(allow_in_webview("tauri", Some("localhost")));
        assert!(allow_in_webview("about", None));
        assert!(allow_in_webview("data", None));
        assert!(allow_in_webview("blob", Some("tauri.localhost")));
        assert!(allow_in_webview("http", Some("tauri.localhost")));
        assert!(allow_in_webview("https", Some("tauri.localhost")));
        assert!(allow_in_webview("http", Some("localhost")));
        assert!(allow_in_webview("http", Some("127.0.0.1")));
    }

    #[test]
    fn allows_boat_desktop_and_preview_subdomains_over_https() {
        assert!(allow_in_webview("https", Some("box-node-e3773ade05a75c39-desktop.on.boat.dev")));
        assert!(allow_in_webview("https", Some("dk123456-3000.on.boat.dev")));
        assert!(allow_in_webview("HTTPS", Some("BOX-DESKTOP.ON.BOAT.DEV")));
    }

    #[test]
    fn rejects_external_and_malformed_urls() {
        assert!(!allow_in_webview("http", Some("box-node-e3773ade05a75c39-desktop.on.boat.dev")));
        assert!(!allow_in_webview("https", Some("on.boat.dev")));
        assert!(!allow_in_webview("https", Some(".on.boat.dev")));
        assert!(!allow_in_webview("https", Some("foo..on.boat.dev")));
        assert!(!allow_in_webview("https", Some("evil-on.boat.dev")));
        assert!(!allow_in_webview("https", Some("on.boat.dev.evil.com")));
        assert!(!allow_in_webview("https", Some("boat.dev")));
        assert!(!allow_in_webview("https", Some("docs.boat.dev")));
        assert!(!allow_in_webview("https", Some("github.com")));
        assert!(!allow_in_webview("https", None));
    }
}
