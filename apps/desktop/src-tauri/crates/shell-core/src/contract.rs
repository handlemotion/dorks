//! The shell <-> `dorks-server` contract, in one place so the server (apps/server) and the shell can agree on it by editing
//! only this file and `docs/desktop.md`.
//!
//! The server is started with no arguments and everything below in its environment. It must:
//! - listen on `127.0.0.1:$DORKS_UI_PORT` (UI + API, loopback only) and answer `GET /api/health` with 200 once it is ready;
//! - keep all state under `$DORKS_DATA_DIR`;
//! - require `$DORKS_OWNER_TOKEN` for UI/API calls;
//! - exit cleanly on SIGTERM, and (optional, recommended) exit by itself if `$DORKS_PARENT_PID` disappears. The shell also
//!   reaps an orphaned server from its pid file on the next start, so this is belt and braces.
//!
//! Matches docs/architecture.md (apps/server): `GET /api/health` is unauthenticated. The server dials out to each sandbox's
//! bridge, so it opens no other listener.

/// Directory for all of the server's state (SQLite file, logs). Created by the shell.
pub const ENV_DATA_DIR: &str = "DORKS_DATA_DIR";
/// Secret the UI presents to the API. Generated on first run, stored 0600, never logged.
pub const ENV_OWNER_TOKEN: &str = "DORKS_OWNER_TOKEN";
/// Loopback port for the UI and API.
pub const ENV_UI_PORT: &str = "DORKS_UI_PORT";
/// PID of the shell. A server that sees this process gone should exit.
pub const ENV_DESKTOP_COMPANION: &str = "DORKS_DESKTOP_COMPANION";
pub const ENV_PARENT_PID: &str = "DORKS_PARENT_PID";

/// Path polled until it answers 200.
pub const HEALTH_PATH: &str = "/api/health";

/// Port the server uses by default; the shell tries it first so the URL stays stable, and falls back to a free port.
pub const DEFAULT_UI_PORT: u16 = 4747;

/// Name of the sidecar executable (without target triple).
pub const SERVER_BIN_NAME: &str = "dorks-server";
/// Overrides the sidecar path (development).
pub const ENV_SERVER_BIN: &str = "DORKS_SERVER_BIN";

/// Shell-side only: overrides the app directory (default: `~/Library/Application Support/Dorks`). The server gets
/// `<app dir>/server` as `DORKS_DATA_DIR`.
pub const ENV_APP_DIR: &str = "DORKS_APP_DIR";

// The page side of the contract (`@dorks/desktop/shell`, apps/desktop/shell.ts): the events the shell emits to the window.

/// A `dorks://` link arrived; its route waits for `take_open_route` (`deep_link.rs`).
pub const EVENT_OPEN_ROUTE: &str = "dorks://open-route";
/// `window.__DORKS__` was replaced.
pub const EVENT_RUNTIME_CONFIG: &str = "dorks://runtime-config";
pub const EVENT_UPDATE: &str = "dorks://update";
pub const EVENT_SERVER_STATUS: &str = "dorks://server-status";
/// A menu bar item the page carries out (a new session, Settings, the sidebar…); the payload names it (`menu.rs`).
pub const EVENT_MENU: &str = "dorks://menu";
pub const EVENTS: &[&str] = &[EVENT_OPEN_ROUTE, EVENT_RUNTIME_CONFIG, EVENT_UPDATE, EVENT_SERVER_STATUS, EVENT_MENU];

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;
    use std::path::Path;

    fn read(relative: &str) -> String {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(relative);
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
    }

    /// The members of `export interface <name> {` in shell.ts: each line's key, up to its colon.
    fn ts_keys(ts: &str, name: &str) -> BTreeSet<String> {
        let start = ts.find(&format!("export interface {name} {{")).unwrap_or_else(|| panic!("no interface {name} in shell.ts"));
        ts[start..]
            .lines()
            .skip(1)
            .take_while(|l| *l != "}")
            .map(str::trim)
            .filter(|l| !l.starts_with("/**") && !l.starts_with('*'))
            .filter_map(|l| l.split_once(": ").map(|(key, _)| key.trim_matches('"').to_string()))
            .collect()
    }

    #[test]
    fn shell_ts_lists_the_registered_commands() {
        let lib = read("../../src/lib.rs");
        let handler = &lib[lib.find("generate_handler![").expect("generate_handler! in src/lib.rs")..];
        let registered: BTreeSet<String> = handler[..handler.find(']').unwrap()].split("commands::").skip(1).map(|c| c.split(',').next().unwrap().trim().to_string()).collect();
        assert_eq!(ts_keys(&read("../../../shell.ts"), "Commands"), registered);

        // Remote UI origins (https://dorks.build/*) can only invoke app commands declared in build.rs and allowed in default.json.
        let build_rs = read("../../build.rs");
        let cap = read("../../capabilities/default.json");
        for cmd in &registered {
            assert!(build_rs.contains(&format!("\"{cmd}\"")), "build.rs AppManifest missing command {cmd}");
            let perm = format!("allow-{}", cmd.replace('_', "-"));
            assert!(cap.contains(&format!("\"{perm}\"")), "capabilities/default.json missing permission {perm}");
        }
    }

    #[test]
    fn shell_ts_lists_the_events() {
        let events: BTreeSet<String> = super::EVENTS.iter().map(|e| e.to_string()).collect();
        assert_eq!(ts_keys(&read("../../../shell.ts"), "Events"), events);
    }
}
