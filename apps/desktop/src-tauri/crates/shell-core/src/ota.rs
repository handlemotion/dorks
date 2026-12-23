//! Over-the-air (OTA) UI cache and asset resolution for the desktop shell.
//!
//! The desktop webview loads from a local custom protocol (`dorks-ui://localhost/index.html` on
//! macOS/Linux, `http://dorks-ui.localhost/index.html` on Windows) instead of `https://dorks.build`.
//! Because the origin is not `https://`, macOS WKWebView never blocks requests to the loopback
//! companion server (`http://127.0.0.1` / `ws://127.0.0.1`) as mixed content.
//!
//! On load, the protocol handler revalidates `index.html` against `https://dorks.build/_webapp/`
//! (with `If-None-Match` and a short timeout), caches fetched assets atomically on disk, and falls
//! back to the last cached copy or Tauri's bundled `frontendDist` when offline or unreachable.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// Custom URI scheme registered by the desktop shell for OTA UI delivery.
pub const OTA_SCHEME: &str = "dorks-ui";

/// Custom protocol origin on macOS and Linux.
pub const OTA_ORIGIN: &str = "dorks-ui://localhost";

/// Custom protocol origin on Windows (WebView2 maps custom schemes to `http://<scheme>.localhost`).
pub const OTA_ORIGIN_HTTP: &str = "http://dorks-ui.localhost";

/// Hosted web app base URL that serves `index.html` and hashed Vite assets.
pub const DEFAULT_OTA_BASE_URL: &str = "https://dorks.build/_webapp";

/// Optional environment variable overriding [`DEFAULT_OTA_BASE_URL`] (e.g. for local testing).
pub const ENV_OTA_URL: &str = "DORKS_OTA_URL";

/// Maximum accepted size for a remote `index.html` entry document (1 MiB).
const MAX_HTML_BYTES: usize = 1_048_576;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Resolves the remote OTA base URL (without trailing slash) from `DORKS_OTA_URL`.
pub fn ota_base_url(override_val: Option<&str>) -> String {
    match override_val.map(str::trim) {
        Some(v) if v.starts_with("https://") || v.starts_with("http://") => v.trim_end_matches('/').to_string(),
        _ => DEFAULT_OTA_BASE_URL.to_string(),
    }
}

/// Normalizes a request path into a safe relative asset path (e.g. `"index.html"`, `"assets/app.js"`).
///
/// Strips any query/fragment, leading slashes, and an optional `_webapp/` prefix (used by the
/// hosted `dorks.build` build). Rejects path traversal (`..`), dot segments, backslashes, null
/// bytes, and control characters.
pub fn normalize_asset_path(raw_path: &str) -> Option<String> {
    let without_query = raw_path.split(['?', '#']).next().unwrap_or("");
    let trimmed = without_query.trim_start_matches('/');
    let stripped = if trimmed == "_webapp" {
        ""
    } else if let Some(rest) = trimmed.strip_prefix("_webapp/") {
        rest
    } else {
        trimmed
    };
    let stripped = stripped.trim_start_matches('/');
    if stripped.is_empty() {
        return Some("index.html".to_string());
    }
    if stripped.contains('\\') || stripped.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return None;
    }
    let mut segments = Vec::new();
    for seg in stripped.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return None;
        }
        segments.push(seg);
    }
    Some(segments.join("/"))
}

/// Returns `true` when `normalized_path` is the SPA entry HTML document.
pub fn is_entry_html(normalized_path: &str) -> bool {
    normalized_path == "index.html"
}

/// Returns `true` when `normalized_path` is a Vite content-hashed immutable asset.
pub fn is_immutable_asset(normalized_path: &str) -> bool {
    normalized_path.starts_with("assets/")
}

/// Returns `true` when the final path segment looks like a file with an extension.
pub fn has_file_extension(normalized_path: &str) -> bool {
    let Some(last) = normalized_path.rsplit('/').next() else {
        return false;
    };
    let Some((_, ext)) = last.rsplit_once('.') else {
        return false;
    };
    !ext.is_empty() && ext.len() <= 10 && ext.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// Maps a normalized asset path to a `Content-Type` header value.
pub fn mime_type_for(normalized_path: &str) -> &'static str {
    let ext = normalized_path
        .rsplit('/')
        .next()
        .and_then(|name| name.rsplit_once('.'))
        .map(|(_, e)| e.to_ascii_lowercase());
    match ext.as_deref() {
        Some("html" | "htm") => "text/html; charset=utf-8",
        Some("js" | "mjs" | "cjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("ttf") => "font/ttf",
        Some("wasm") => "application/wasm",
        Some("txt") => "text/plain; charset=utf-8",
        Some("xml") => "application/xml; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// Sanity-checks a fetched `index.html` so captive portals, proxy errors, or truncated responses
/// never overwrite the local OTA cache or break the desktop window.
pub fn looks_like_app_html(bytes: &[u8]) -> bool {
    if bytes.is_empty() || bytes.len() > MAX_HTML_BYTES {
        return false;
    }
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    (text.contains(r#"id="root""#) || text.contains("id='root'")) && text.contains("<script")
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CacheMeta {
    pub etag: Option<String>,
    pub app_version: String,
    pub updated_at_ms: u64,
}

/// Atomic on-disk cache for OTA UI assets under `<app_dir>/ui-cache`.
#[derive(Debug, Clone)]
pub struct OtaCache {
    root: PathBuf,
}

impl OtaCache {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn meta_path(&self) -> PathBuf {
        self.root.join("meta.json")
    }

    fn file_path(&self, normalized_path: &str) -> Option<PathBuf> {
        let safe = normalize_asset_path(normalized_path)?;
        Some(self.root.join("files").join(safe))
    }

    pub fn read_meta(&self) -> Option<CacheMeta> {
        let raw = fs::read_to_string(self.meta_path()).ok()?;
        serde_json::from_str(&raw).ok()
    }

    /// Returns the cached `ETag` for `index.html` if it was cached by `current_app_version` and the
    /// cached HTML file is still present on disk.
    pub fn cached_etag(&self, current_app_version: &str) -> Option<String> {
        let meta = self.read_meta()?;
        if meta.app_version != current_app_version {
            return None;
        }
        let index_path = self.file_path("index.html")?;
        if !index_path.is_file() {
            return None;
        }
        meta.etag
    }

    /// Returns the cached `index.html` bytes if they were written for `current_app_version`.
    ///
    /// When the user upgrades the desktop binary and launches offline, `current_app_version` differs
    /// from the old cache's `app_version`, so this returns `None` and the shell falls back to the
    /// newer bundled UI instead of regressing to an older OTA cache.
    pub fn cached_index(&self, current_app_version: &str) -> Option<Vec<u8>> {
        let meta = self.read_meta()?;
        if meta.app_version != current_app_version {
            return None;
        }
        let bytes = self.read_asset("index.html")?;
        looks_like_app_html(&bytes).then_some(bytes)
    }

    /// Atomically writes `index.html` and updates `meta.json`.
    pub fn write_index(&self, bytes: &[u8], etag: Option<String>, current_app_version: &str) -> std::io::Result<()> {
        self.write_asset("index.html", bytes)?;
        let updated_at_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let meta = CacheMeta {
            etag,
            app_version: current_app_version.to_string(),
            updated_at_ms,
        };
        let json = serde_json::to_vec_pretty(&meta).map_err(std::io::Error::other)?;
        atomic_write(&self.meta_path(), &json)
    }

    pub fn read_asset(&self, normalized_path: &str) -> Option<Vec<u8>> {
        let path = self.file_path(normalized_path)?;
        fs::read(path).ok()
    }

    pub fn write_asset(&self, normalized_path: &str, bytes: &[u8]) -> std::io::Result<()> {
        let Some(path) = self.file_path(normalized_path) else {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid asset path"));
        };
        atomic_write(&path, bytes)
    }
}

fn atomic_write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let n = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let file_name = path.file_name().and_then(|s| s.to_str()).unwrap_or("tmp");
    let tmp = path.with_file_name(format!(".{file_name}.tmp.{}.{n}", std::process::id()));
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_ota_base_url() {
        assert_eq!(ota_base_url(None), DEFAULT_OTA_BASE_URL);
        assert_eq!(ota_base_url(Some("")), DEFAULT_OTA_BASE_URL);
        assert_eq!(ota_base_url(Some("not-a-url")), DEFAULT_OTA_BASE_URL);
        assert_eq!(ota_base_url(Some("http://127.0.0.1:9000/_webapp/")), "http://127.0.0.1:9000/_webapp");
        assert_eq!(ota_base_url(Some("https://staging.dorks.build/_webapp")), "https://staging.dorks.build/_webapp");
    }

    #[test]
    fn normalizes_and_validates_asset_paths() {
        assert_eq!(normalize_asset_path("/").as_deref(), Some("index.html"));
        assert_eq!(normalize_asset_path("").as_deref(), Some("index.html"));
        assert_eq!(normalize_asset_path("/index.html").as_deref(), Some("index.html"));
        assert_eq!(normalize_asset_path("/_webapp/").as_deref(), Some("index.html"));
        assert_eq!(normalize_asset_path("/_webapp").as_deref(), Some("index.html"));
        assert_eq!(normalize_asset_path("/_webapp/index.html?v=1#top").as_deref(), Some("index.html"));
        assert_eq!(normalize_asset_path("/_webapp/assets/index-ABC.js").as_deref(), Some("assets/index-ABC.js"));
        assert_eq!(normalize_asset_path("/assets/index-ABC.js").as_deref(), Some("assets/index-ABC.js"));
        assert_eq!(normalize_asset_path("/favicon.ico").as_deref(), Some("favicon.ico"));

        // Traversal and malformed paths are rejected.
        assert_eq!(normalize_asset_path("/../etc/passwd"), None);
        assert_eq!(normalize_asset_path("/_webapp/assets/../../secret"), None);
        assert_eq!(normalize_asset_path("/assets/./index.js"), None);
        assert_eq!(normalize_asset_path("/assets//index.js"), None);
        assert_eq!(normalize_asset_path("/assets\\index.js"), None);
        assert_eq!(normalize_asset_path("/assets/a\0b.js"), None);
    }

    #[test]
    fn validates_app_html() {
        let valid = br#"<!doctype html><html><body><div id="root"></div><script type="module" src="/_webapp/assets/index.js"></script></body></html>"#;
        assert!(looks_like_app_html(valid));
        assert!(!looks_like_app_html(b""));
        assert!(!looks_like_app_html(b"<html><body>502 Bad Gateway</body></html>"));
        assert!(!looks_like_app_html(b"<html><body>Captive Portal Login</body></html>"));
        assert!(!looks_like_app_html(&[0xff, 0xfe, 0xfd]));
    }

    #[test]
    fn maps_mime_types_and_extensions() {
        assert_eq!(mime_type_for("index.html"), "text/html; charset=utf-8");
        assert_eq!(mime_type_for("assets/app-123.js"), "text/javascript; charset=utf-8");
        assert_eq!(mime_type_for("assets/style-123.css"), "text/css; charset=utf-8");
        assert_eq!(mime_type_for("assets/font.woff2"), "font/woff2");
        assert_eq!(mime_type_for("assets/wasm.wasm"), "application/wasm");
        assert_eq!(mime_type_for("unknown"), "application/octet-stream");

        assert!(has_file_extension("assets/app-123.js"));
        assert!(!has_file_extension("dorks/123"));
        assert!(is_immutable_asset("assets/app-123.js"));
        assert!(!is_immutable_asset("index.html"));
    }

    #[test]
    fn caches_index_and_assets_with_version_awareness() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = OtaCache::new(tmp.path().join("ui-cache"));
        let html = br#"<!doctype html><div id="root"></div><script src="/_webapp/assets/app.js"></script>"#;
        let js = b"console.log('ota');";

        assert_eq!(cache.cached_index("0.61.3"), None);
        assert_eq!(cache.cached_etag("0.61.3"), None);

        cache.write_index(html, Some(r#""etag-1""#.into()), "0.61.3").unwrap();
        cache.write_asset("assets/app.js", js).unwrap();

        assert_eq!(cache.cached_etag("0.61.3").as_deref(), Some(r#""etag-1""#));
        assert_eq!(cache.cached_index("0.61.3").as_deref(), Some(html.as_slice()));
        assert_eq!(cache.read_asset("assets/app.js").as_deref(), Some(js.as_slice()));

        // After upgrading the desktop binary, an older cached index is ignored when offline.
        assert_eq!(cache.cached_index("0.62.0"), None);
        assert_eq!(cache.cached_etag("0.62.0"), None);
    }
}
