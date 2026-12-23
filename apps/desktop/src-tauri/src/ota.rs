//! Custom `dorks-ui://` protocol handler that delivers over-the-air (OTA) UI updates from
//! `https://dorks.build/_webapp` with an atomic local disk cache and bundled fallback.

use std::time::Duration;

use dorks_shell_core::ota::{
    has_file_extension, is_entry_html, is_immutable_asset, looks_like_app_html, mime_type_for, normalize_asset_path,
    ota_base_url, OtaCache, ENV_OTA_URL,
};
use dorks_shell_core::paths::Paths;
use tauri::http::{header, Response, StatusCode};
use tauri::{AppHandle, UriSchemeResponder};

const INDEX_TIMEOUT: Duration = Duration::from_millis(2500);
const ASSET_TIMEOUT: Duration = Duration::from_secs(10);

/// Shared state for the `dorks-ui://` URI scheme handler.
#[derive(Clone)]
pub struct OtaProtocol {
    client: reqwest::Client,
    cache: OtaCache,
    base_url: String,
    app_version: String,
}

impl OtaProtocol {
    pub fn new(paths: &Paths, app_version: impl Into<String>) -> Self {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let app_version = app_version.into();
        let base_url = ota_base_url(std::env::var(ENV_OTA_URL).ok().as_deref());
        let client = reqwest::Client::builder()
            .user_agent(format!("Dorks/{app_version}"))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            client,
            cache: OtaCache::new(paths.ui_cache_dir()),
            base_url,
            app_version,
        }
    }

    pub fn handle(&self, app: AppHandle, path: String, responder: UriSchemeResponder) {
        let this = self.clone();
        tauri::async_runtime::spawn(async move {
            let response = this.resolve(&app, &path).await;
            responder.respond(response);
        });
    }

    async fn resolve(&self, app: &AppHandle, raw_path: &str) -> Response<Vec<u8>> {
        let csp = app.config().app.security.csp.as_ref().map(ToString::to_string);
        self.resolve_with(raw_path, csp.as_deref(), |p| app.asset_resolver().get(p.to_string()).map(|a| a.bytes))
            .await
    }

    async fn resolve_with<F>(&self, raw_path: &str, csp: Option<&str>, bundled: F) -> Response<Vec<u8>>
    where
        F: Fn(&str) -> Option<Vec<u8>>,
    {
        let Some(path) = normalize_asset_path(raw_path) else {
            return plain_response(StatusCode::BAD_REQUEST, "invalid asset path");
        };

        if is_entry_html(&path) {
            return self.serve_index(csp, &bundled).await;
        }

        // Vite content-hashed assets are immutable: serve straight from disk cache when present.
        if is_immutable_asset(&path) {
            if let Some(bytes) = self.cache.read_asset(&path) {
                return asset_response(StatusCode::OK, &path, bytes, "public, max-age=31536000, immutable", None);
            }
        }

        // Try fetching the requested asset from the hosted OTA origin and cache it locally.
        if let Some(bytes) = self.fetch_asset(&path).await {
            let _ = self.cache.write_asset(&path, &bytes);
            let cache_control = if is_immutable_asset(&path) {
                "public, max-age=31536000, immutable"
            } else {
                "no-cache"
            };
            return asset_response(StatusCode::OK, &path, bytes, cache_control, None);
        }

        // Offline/error fallback: cached non-immutable asset, then Tauri's bundled frontendDist.
        if let Some(bytes) = self.cache.read_asset(&path) {
            return asset_response(StatusCode::OK, &path, bytes, "no-cache", None);
        }
        if let Some(bytes) = bundled(&path) {
            return asset_response(StatusCode::OK, &path, bytes, "no-cache", None);
        }

        // Extensionless SPA route fallback.
        if !has_file_extension(&path) {
            return self.serve_index(csp, &bundled).await;
        }

        plain_response(StatusCode::NOT_FOUND, "not found")
    }

    async fn serve_index<F>(&self, csp: Option<&str>, bundled: &F) -> Response<Vec<u8>>
    where
        F: Fn(&str) -> Option<Vec<u8>>,
    {
        // 1. Revalidate index.html against the hosted OTA origin with a short timeout.
        if let Some(bytes) = self.fetch_or_revalidate_index().await {
            return asset_response(StatusCode::OK, "index.html", bytes, "no-store", csp);
        }

        // 2. Fall back to the last verified OTA index.html cached for this app version.
        if let Some(bytes) = self.cache.cached_index(&self.app_version) {
            return asset_response(StatusCode::OK, "index.html", bytes, "no-store", csp);
        }

        // 3. Final fallback: the static UI bundled inside the app binary.
        if let Some(bytes) = bundled("index.html") {
            return asset_response(StatusCode::OK, "index.html", bytes, "no-store", csp);
        }

        plain_response(StatusCode::SERVICE_UNAVAILABLE, "UI unavailable")
    }

    async fn fetch_or_revalidate_index(&self) -> Option<Vec<u8>> {
        let url = format!("{}/", self.base_url);
        let mut req = self
            .client
            .get(&url)
            .timeout(INDEX_TIMEOUT)
            .header(header::CACHE_CONTROL, "no-cache");
        if let Some(etag) = self.cache.cached_etag(&self.app_version) {
            req = req.header(header::IF_NONE_MATCH, etag);
        }

        let resp = match req.send().await {
            Ok(resp) => resp,
            Err(e) => {
                eprintln!("dorks: OTA index check failed ({url}): {e}");
                return None;
            }
        };

        if resp.status() == StatusCode::NOT_MODIFIED {
            return self.cache.cached_index(&self.app_version);
        }
        if !resp.status().is_success() {
            eprintln!("dorks: OTA index returned {} ({url})", resp.status());
            return None;
        }

        let etag = resp
            .headers()
            .get(header::ETAG)
            .and_then(|v| v.to_str().ok())
            .map(ToString::to_string);
        let bytes = match resp.bytes().await {
            Ok(b) => b.to_vec(),
            Err(e) => {
                eprintln!("dorks: OTA index body read failed ({url}): {e}");
                return None;
            }
        };
        if !looks_like_app_html(&bytes) {
            eprintln!("dorks: OTA index response failed HTML sanity check ({url})");
            return None;
        }
        if let Err(e) = self.cache.write_index(&bytes, etag, &self.app_version) {
            eprintln!("dorks: could not write OTA index cache: {e}");
        }
        Some(bytes)
    }

    async fn fetch_asset(&self, normalized_path: &str) -> Option<Vec<u8>> {
        let url = format!("{}/{normalized_path}", self.base_url);
        let resp = self.client.get(&url).timeout(ASSET_TIMEOUT).send().await.ok()?;
        if !resp.status().is_success() {
            return None;
        }
        resp.bytes().await.ok().map(|b| b.to_vec())
    }
}

fn asset_response(
    status: StatusCode,
    normalized_path: &str,
    bytes: Vec<u8>,
    cache_control: &str,
    csp: Option<&str>,
) -> Response<Vec<u8>> {
    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime_type_for(normalized_path))
        .header(header::CACHE_CONTROL, cache_control);
    if let Some(csp) = csp {
        builder = builder.header(header::CONTENT_SECURITY_POLICY, csp);
    }
    builder.body(bytes).unwrap_or_else(|_| Response::new(Vec::new()))
}

fn plain_response(status: StatusCode, body: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .body(body.as_bytes().to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    const BUNDLED_HTML: &[u8] = br#"<!doctype html><div id="root">bundled</div><script src="./assets/bundled.js"></script>"#;
    const OTA_HTML_V1: &[u8] = br#"<!doctype html><div id="root">ota-v1</div><script src="/_webapp/assets/app-v1.js"></script>"#;
    const OTA_JS_V1: &[u8] = b"console.log('ota-v1');";

    fn test_protocol(cache_dir: std::path::PathBuf, base_url: String, version: &str) -> OtaProtocol {
        let _ = rustls::crypto::ring::default_provider().install_default();
        OtaProtocol {
            client: reqwest::Client::new(),
            cache: OtaCache::new(cache_dir),
            base_url,
            app_version: version.to_string(),
        }
    }

    async fn spawn_mock_ota(
        handler: impl Fn(String, Option<String>) -> (u16, Option<&'static str>, Vec<u8>) + Send + Sync + 'static,
    ) -> (String, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handler = Arc::new(handler);
        let task = tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else { break };
                let handler = handler.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 4096];
                    let Ok(n) = socket.read(&mut buf).await else { return };
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let path = req
                        .lines()
                        .next()
                        .and_then(|l| l.split_whitespace().nth(1))
                        .unwrap_or("/")
                        .to_string();
                    let if_none_match = req.lines().find_map(|line| {
                        let (k, v) = line.split_once(':')?;
                        k.eq_ignore_ascii_case("if-none-match").then(|| v.trim().to_string())
                    });
                    let (status, etag, body) = handler(path, if_none_match);
                    let reason = match status {
                        200 => "OK",
                        304 => "Not Modified",
                        404 => "Not Found",
                        _ => "Error",
                    };
                    let mut resp = format!("HTTP/1.1 {status} {reason}\r\nContent-Length: {}\r\nConnection: close\r\n", body.len());
                    if let Some(tag) = etag {
                        resp.push_str(&format!("ETag: {tag}\r\n"));
                    }
                    resp.push_str("\r\n");
                    let _ = socket.write_all(resp.as_bytes()).await;
                    let _ = socket.write_all(&body).await;
                });
            }
        });
        (format!("http://{addr}/_webapp"), task)
    }

    #[tokio::test]
    async fn fetches_revalidates_caches_and_falls_back_cleanly() {
        let cache_dir = std::env::temp_dir().join(format!("dorks-ota-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&cache_dir);

        let asset_hits = Arc::new(AtomicUsize::new(0));
        let asset_hits_srv = asset_hits.clone();
        let (base_url, server) = spawn_mock_ota(move |path, inm| match path.as_str() {
            "/_webapp/" => {
                if inm.as_deref() == Some(r#""v1""#) {
                    (304, Some(r#""v1""#), Vec::new())
                } else {
                    (200, Some(r#""v1""#), OTA_HTML_V1.to_vec())
                }
            }
            "/_webapp/assets/app-v1.js" => {
                asset_hits_srv.fetch_add(1, Ordering::SeqCst);
                (200, None, OTA_JS_V1.to_vec())
            }
            _ => (404, None, Vec::new()),
        })
        .await;

        let bundled = |p: &str| (p == "index.html").then(|| BUNDLED_HTML.to_vec());
        let proto = test_protocol(cache_dir.clone(), base_url.clone(), "0.61.3");

        // 1. First load fetches fresh OTA index.html and sets CSP + no-store.
        let r1 = proto.resolve_with("/index.html", Some("default-src 'self'"), bundled).await;
        assert_eq!(r1.status(), StatusCode::OK);
        assert_eq!(r1.body().as_slice(), OTA_HTML_V1);
        assert_eq!(r1.headers().get(header::CONTENT_SECURITY_POLICY).unwrap(), "default-src 'self'");

        // 2. Second load sends If-None-Match, gets 304, and serves cached OTA index.html.
        let r2 = proto.resolve_with("/", None, bundled).await;
        assert_eq!(r2.status(), StatusCode::OK);
        assert_eq!(r2.body().as_slice(), OTA_HTML_V1);

        // 3. Immutable asset is fetched once and served from disk cache on subsequent requests.
        let a1 = proto.resolve_with("/_webapp/assets/app-v1.js", None, bundled).await;
        assert_eq!(a1.status(), StatusCode::OK);
        assert_eq!(a1.body().as_slice(), OTA_JS_V1);
        assert_eq!(asset_hits.load(Ordering::SeqCst), 1);

        let a2 = proto.resolve_with("/_webapp/assets/app-v1.js", None, bundled).await;
        assert_eq!(a2.status(), StatusCode::OK);
        assert_eq!(a2.body().as_slice(), OTA_JS_V1);
        assert_eq!(asset_hits.load(Ordering::SeqCst), 1);

        // 4. Stop remote server (offline): same app version still serves cached OTA UI & assets.
        server.abort();
        let offline_same = proto.resolve_with("/index.html", None, bundled).await;
        assert_eq!(offline_same.status(), StatusCode::OK);
        assert_eq!(offline_same.body().as_slice(), OTA_HTML_V1);

        // 5. Offline after a desktop binary upgrade: falls back to the newer bundled UI.
        let upgraded = test_protocol(cache_dir.clone(), base_url, "0.62.0");
        let offline_upgraded = upgraded.resolve_with("/index.html", None, bundled).await;
        assert_eq!(offline_upgraded.status(), StatusCode::OK);
        assert_eq!(offline_upgraded.body().as_slice(), BUNDLED_HTML);

        let _ = std::fs::remove_dir_all(&cache_dir);
    }
}
