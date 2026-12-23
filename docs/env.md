# Configuration

There is no `.env` file and no hosted config. The Mac app's companion server reads a few environment variables; the desktop app sets them when it starts the server. Its one setting (Always allow) is stored in SQLite; an org's settings live on Dorks Cloud.

## Companion server (`apps/server`)

All optional.

| Variable | Default | Purpose |
|---|---|---|
| `DORKS_DATA_DIR` | `~/Library/Application Support/Dorks` on macOS, `$XDG_DATA_HOME/dorks` elsewhere | Holds `dorks.db` (SQLite, WAL), `secrets.json` (mode 600) and local workers' boxes (`local/`). |
| `DORKS_UI_PORT` | `4747` (`0` picks a free port) | The companion API's listener, bound to `127.0.0.1`. Its only listener: it dials out to the relay. |
| `DORKS_OWNER_TOKEN` | generated | Bearer token for the companion API. When unset, one is generated into `secrets.json` on first run. |
| `DORKS_UI_ORIGINS` | `tauri://localhost`, `http://tauri.localhost`, `dorks-ui://localhost`, `http://dorks-ui.localhost`, `https://dorks.build` | Comma-separated browser origins allowed by CORS. `pnpm dev` adds the dev web app's. |
| `DORKS_PARENT_PID` | none | The supervisor's PID (the desktop shell sets it); the server exits when that process is gone. |
| `DORKS_CLOUD_URL` | `https://api.dorks.build` | Dorks Cloud (the dorks-cloud Worker): sign-in, the relay link and the orgs the app shows. Empty turns it off. `pnpm dev` points it at a local Worker (`http://localhost:8787`). |
| `DORKS_SITE_URL` | `https://dorks.build` | The website the app opens to sign in to Dorks Cloud; it hands the sign-in back with a `dorks://auth` link ([mobile](mobile.md)). |
| `DORKS_CLOUD_JWKS_URL` | `<DORKS_CLOUD_URL>/api/auth/jwks` | The cloud's keys for the identity tokens on relayed requests ([cloud](cloud.md)). Tokens must also name `DORKS_CLOUD_URL` as `iss` and `aud`. |
| `DORKS_NODE_BIN` | `node` on the owner's login PATH | The Node.js (22 or later) local workers' bridges run with ([local workers](local-dorks.md)). |
| `DORKS_BRIDGE_BUNDLE` | the bundle compiled into the binary, else `infra/bridge/dist/cli.mjs` | The bridge bundle local workers' boxes run, for development. |

`secrets.json` holds `encryptionKey` (AES-GCM, 32 bytes, base64) and `ownerToken`, generated on first run; keys an older release wrote stay in it. Back it up together with `dorks.db`: without `encryptionKey` the stored account session and relay token cannot be decrypted.

On start the server prints one JSON line, for example `{"ready":true,"ui":"http://127.0.0.1:4747"}`. `GET /api/health` answers `{"ok":true}` without auth.

## Settings (`PUT /api/settings`)

| Setting | What it is |
|---|---|
| `localAlwaysAllow` | Every cloud worker may use this computer without asking ([local access](local-access.md)). The only setting the companion takes; `GET /api/settings` answers the client's `Settings` shape with fixed values for the rest. |

## Desktop app (`apps/desktop`)

| Variable | Purpose |
|---|---|
| `DORKS_APP_DIR` | App support directory (default `~/Library/Application Support/Dorks`). Use a throwaway one when testing. |
| `DORKS_DESKTOP_COMPANION` | `1`, set by the Mac shell for its server. The server is always the companion now and does not read it. |
| `DORKS_SERVER_BIN` | Run this server binary instead of the bundled sidecar. |
| `DORKS_WINDOW_NOFOCUS` | `1` for automated checks: no Dock icon, the window never takes focus and is parked off the screen. See [desktop.md](desktop.md), "Checking the chrome without taking the screen". |
| `DORKS_SERVER_DIST`, `DORKS_WEB_DIST` | Build-time inputs for `prepare:sidecar` and `prepare:ui`. See [desktop.md](desktop.md). |
| `DORKS_UI_URL` | Override the desktop UI source: `ota` (default, `dorks-ui://localhost`), `local`/`bundled`/`off` (`tauri://localhost`), `remote` (`https://dorks.build/app`), or an explicit `http(s)://` URL. |
| `DORKS_OTA_URL` | Override the base URL the `dorks-ui://` protocol fetches OTA UI updates from (default `https://dorks.build/_webapp`). |

## Web (`apps/web`)

No build-time variables. In `vp dev` only, `?server=<url>&token=<token>` skips the connect screen. The mock server reads `MOCK_PORT`, `MOCK_TOKEN`, `MOCK_CONFIGURED` and `MOCK_TICK`.

## iPhone app (`apps/mobile`)

Read at build time; `EXPO_PUBLIC_*` values ship inside the app, so never put a secret behind that prefix. See [apps/mobile/README.md](../apps/mobile/README.md).

| Variable | Purpose |
|---|---|
| `EXPO_PUBLIC_CLOUD_URL` | The relay's origin (default `https://api.dorks.build`). |
| `EXPO_PUBLIC_DEV_PASSWORD` | `1` adds an email and password sign-in, for the simulator. Never set it for a TestFlight build. |
| `EAS_PROJECT_ID` | The EAS project (or `extra.eas.projectId`); turns on EAS Update. |

## In-sandbox bridge (`infra/bridge`)

Set by whoever starts the box: `DORK_ID` and `BRIDGE_SECRET`, with `DORKS_TRANSPORT=s2` and `DORKS_WORKER_URL` (the Worker's base URL): the bridge reaches s2 and the Worker itself and listens on no port ([architecture](architecture.md), "Workers"). A local worker's bridge on the Mac also gets `DORKS_LOCAL_BOX=1` (its agent is told it runs on the owner's computer), `DORKS_PARENT_PID` (it exits when the companion does) and `DORKS_SKILLS_ROOT` (the box folder that holds Dorks' skills, so the agents keep their own config and login), with `BRIDGE_SECRET_FILE` instead of `BRIDGE_SECRET` ([local workers](local-dorks.md)). Tuning variables are listed in [infra/bridge/README.md](../infra/bridge/README.md). The bridge starts Claude Code with `MCP_PROTOCOL_NEGOTIATION=legacy` (connect to MCP servers with `initialize`, skipping the newer revision's probe, which some servers leave unanswered for about 25 s) and `CLAUDE_CODE_MCP_STARTUP_WAIT_MS=5000` (the first turn waits at most this long for MCP servers; a slower one joins once it connects). Both are Claude Code's own variables, not read by the server or the bridge: setting either in the bridge's environment, or in the owner's CLI env, overrides the default (`MCP_STARTUP_ENV` in `infra/bridge/src/claude.ts`). The `screenshot_share` tool also reads Playwright's own `PLAYWRIGHT_BROWSERS_PATH` (default `~/.cache/ms-playwright`, `~/Library/Caches/ms-playwright` on macOS) to find a Chromium when no Chrome is installed.

`DORKS_DRAFT_PRS=1` in a box's environment (set it as a shared variable) lets its agents open draft pull requests; without it the `gh` shim drops `--draft` and PRs open ready for review.
