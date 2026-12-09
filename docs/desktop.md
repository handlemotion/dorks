# Desktop app (macOS)

`apps/desktop` is a [Tauri 2](https://tauri.app) shell. It shows the static web UI and supervises the loopback companion (`apps/server`). The companion stores the device’s hosted sign-in and forwards API requests to Dorks Cloud. It also keeps this computer linked to the signed-in account through the cloud relay, so cloud sessions can ask to run a command or read a file on it ([local access](local-access.md), "The Mac's side"). The companion's API and the bridge protocol: [architecture.md](architecture.md).

```
Dorks.app
 ├─ dorks-desktop        Tauri shell (Rust): supervision, tray, commands
 ├─ dorks-server         sidecar, supervised by the shell
 └─ UI                   static SPA from apps/web, in a webview (tauri://localhost)
```

## What the shell does

- **First run:** creates `~/Library/Application Support/Dorks` (0700; override with `DORKS_APP_DIR`), generates the owner token (`owner-token`, 0600), picks the UI port (tries 4747, then a free one, and remembers it in `settings.json`).
- **Supervises the server:** spawns it with the environment below, polls `GET /api/health`, restarts it when it exits or stops answering (exponential backoff, gives up after 5 failures in 2 minutes and shows "failed" until you choose Restart Server), stops it with SIGTERM and then SIGKILL after 5 s on quit. Its output goes to `logs/server.log`. A server orphaned by a killed shell is stopped on the next start (`server.pid`).
- **Menu bar icon:** server status, Open Dorks, Open Data Folder, Open Server Log, Restart Server, Quit. Closing the window leaves the app running in the menu bar.
- **App menus** (macOS, `src/menu.rs`): Dorks (About, Check for Updates…, Settings… `⌘,`, Hide, Quit), File (New Session `⌘N`, New Nerd `⇧⌘N`, Close Window), Edit, View (Toggle Sidebar `⌘B`, Full Screen), Go (Back `⌘[`, Forward `⌘]`, Builds, Plugins), Window, and Help (Docs, What's New, Report a Problem, Open Data Folder, Show Server Log, Restart Server). Items that act on the page show the window and send it `dorks://menu` with the command (`MenuCommand` in `shell.ts`); `MenuCommands` in the web app carries it out. The page handles `⌘,` and `⌘B` itself first, so those keys never run twice.
- **Workspaces:** Dorks Cloud manages sessions, builds and automations. Each organization connects its own Boat account.
- **Updates:** checks GitHub Releases shortly after launch and every 15 minutes, offers a newer version in the sidebar and the Dorks menu, and installs it in place (see [Updates](#updates)).
On upgrade, Dorks removes the login item previously registered for local schedules if its settings record that it created the entry.

## Contract with the server

Defined in one file, `crates/shell-core/src/contract.rs`. The server gets this environment (and only this plus `PATH`, `HOME`, `TMPDIR`, `LANG`, `LC_ALL`, `USER`, `LOGNAME`, and `GH_CONFIG_DIR` / `XDG_CONFIG_HOME`, where the GitHub CLI keeps its config):

| Variable | Value |
|---|---|
| `DORKS_DATA_DIR` | `<app dir>/server` |
| `DORKS_OWNER_TOKEN` | the owner token |
| `DORKS_UI_PORT` | the loopback UI port |
| `DORKS_DESKTOP_COMPANION` | `1` (the companion does not read it) |
| `DORKS_PARENT_PID` | the shell's pid. The server should exit if it disappears (optional; the shell also reaps orphans) |

## What the UI gets

The page's side of this contract is typed in one module, `apps/desktop/shell.ts` (`@dorks/desktop/shell`): `window.__DORKS__`, every command with its arguments and result, every event with its payload, the deep-link routes, and `invoke` / `listen` helpers. apps/web uses it instead of string literals. The Rust side is the source; `contract.rs`'s tests fail when a command registered in `src/lib.rs` or an event in `contract.rs` is missing from `shell.ts`, or the other way round.

`window.__DORKS__` is set before any page script runs: `{ apiUrl, uiPort, ownerToken, dataDir, version, bootError, chrome }` (`chrome` is described under "Window chrome"). Call the API with `Authorization: Bearer <ownerToken>` against `apiUrl`. If the server could not be set up, only `bootError` and `chrome` are present. `window.__DORKS__` is replaced when the window mode changes, and the event `dorks://runtime-config` fires; `dorks://server-status` carries `{ state: "starting" | "running" | "restarting" | "failed" | "stopped", ... }`.

The UI ships inside the shell it runs in (`scripts/prepare-ui.mjs`), so every command exists; neither side keeps a fallback for an older other side.

Commands (`invoke` from `@dorks/desktop/shell`, or `window.__TAURI__.core.invoke`):

| Command | Does |
|---|---|
| `server_status()` | the server's status |
| `restart_server()` | restart now, reset the failure history |
| `open_data_dir()` | reveal the app directory in Finder |
| `set_window_mode("onboarding" \| "app")` | switch the window chrome (see "Window chrome" below); remembered for the next launch |
| `set_page_glass(on)` | whether the shell shows its full-window material under the page. The frame turns it on while it shows on a desktop-width window and off when it goes; the page then marks `<html data-page-glass>` and leaves its grey clear. |
| `set_sidebar_width(width)` | the docked sidebar's width in px (0 while none shows). The shell sizes an AppKit sidebar material behind the webview to that column (plus 12px under the page while the page glass is off), where it blurs the windows and desktop behind Dorks. The page sends a narrower width only once it has painted the narrower column (about 150ms later), so the glass never leaves the column bare while WebKit catches up. |
| `set_window_theme("light" \| "dark" \| "system")` | the window appearance (title bar, `prefers-color-scheme`, the colour behind the page); remembered |
| `update_status()` | where the in-app update stands (see "Updates"); `dorks://update` carries every change |
| `install_update()` | download and install the offered update, stop the server and relaunch; returns only if it failed |
| `open_url(url)` | open an `http(s)` or `mailto` link in the default browser |
| `copy_text(text)` | put text on the clipboard (WebKit refuses writes from a native menu item or after an await) |
| `take_open_route()` | the route of a `dorks://` link that arrived while nothing listened, once (see "Links") |

The window only ever shows the bundled UI; other `http(s)` links open in the browser.

## Window chrome

The window is opaque, in the theme's `--app` colour (for `system`, the one macOS shows). A transparent window made WindowServer blend all of it with the desktop on every frame the page drew (#603), so the see-through parts are AppKit materials inside the opaque window instead: the sidebar glass behind the docked sidebar's column, and under it the page glass, a full-window `NSVisualEffectView` the frame's grey goes clear over. The page glass follows the window's active state, so while Dorks is in the background AppKit draws it flat and stops sampling what is behind it; the sidebar glass stays active on its narrow column. Neither uses CSS `backdrop-filter`, which would blur in WebKit on every frame the page draws. The title bar is an overlay with hidden traffic lights in `onboarding` and visible ones in `app`.

Every page is a card on the window's grey, as in omni: 6px in from the window's edges, 12px corners, an 8% hairline and a white that is 80% opaque (`--page-fill`, `PAGE_CARD` in `AppFrame.tsx` and `chat-details/layout.tsx`). In the Mac app the grey is the page glass (`data-page-glass`), so the card frosts over it like the sidebar; in a browser, on a phone width and under reduced transparency the grey is painted and the card is solid there. A dork's thread draws its own card, its details beside it on the grey. Scrollbars are hidden everywhere (`styles.css`).

`window.__DORKS__.chrome` is `{ mode, titlebarInsetLeft }`. The shell also mirrors it onto `<html>` before the page's scripts run, and again after every change:

| On `<html>` | Value |
|---|---|
| `data-window-mode` | `onboarding` or `app` |
| `data-native-sidebar` | Present on macOS, where the docked sidebar is clear over the shell's sidebar glass (`set_sidebar_width`) |
| `data-page-glass` | Set by the page while the shell's page glass is on (`set_page_glass`): the frame's grey is clear |
| `--titlebar-inset-left` | px to keep free at the left of the header for the traffic lights (78px in `app`, 0 in `onboarding`) |

The title bar is an overlay: the page extends under it, so there is no native title bar to drag. Make each top bar a drag region with `data-tauri-drag-region="deep"` on the bar: a press anywhere in it drags the window except on its controls (buttons, links, tabs, fields), which Tauri skips. A bare `data-tauri-drag-region` only answers presses on the element itself, not on its titles or spacers. Start the header's own content at `var(--titlebar-inset-left)`. Double-clicking the region zooms the window. The permissions this needs (`core:window:allow-start-dragging`, `allow-internal-toggle-maximize`, `allow-toggle-maximize`) are in `capabilities/default.json`.

**Modes.** Call `set_window_mode` as soon as the app knows which it is in (at boot, and again if setup completes or is undone):

| Mode | Traffic lights | Size | Position |
|---|---|---|---|
| `onboarding` | hidden (the three buttons are hidden, the window keeps its native rounded corners) | fixed 920 x 680, not resizable | centred in the screen's usable area |
| `app` | visible over the content, inset as above | 1200 x 800 by default, resizable, minimum 900 x 600 | the remembered frame if it is still on a screen, else centred |

The shell remembers the last mode and the app-mode frame (`windowMode`, `windowFrame` in `settings.json`, logical points, saved a moment after the last move or resize and on close and quit) and opens the window already in that mode, so there is no flash of the wrong chrome. With no remembered mode the window starts in `onboarding` until the page calls `set_window_mode("app")`. The shell does not ask the server whether setup is done: the page already knows, and one owner of that decision is simpler.

**Theme.** The title bar follows the window appearance, so the app reports its own theme. Call `set_window_theme` whenever the app theme changes (`"system"` while the user has not picked one). With no call, the window follows macOS, including when macOS switches by itself at sunset. The page's `prefers-color-scheme` follows the same setting. Remembered as `windowTheme`. Note that Tauri applies this app-wide, which is fine for a one-window app.

**Shadow and border.** The window keeps macOS's native drop shadow (`shadow(true)`); the no-shadow rule is for the page, not the window. Onboarding has a 1 px border using the theme's `--border` token, drawn as a click-through overlay inside the window with 16 px rounded corners (`packages/ui/src/theme.css`). It does not affect the page layout and disappears in app mode. The shell draws no border or outline of its own.

### Checking the chrome without taking the screen

`DORKS_WINDOW_NOFOCUS=1` is for automated checks only. The app then runs without a Dock icon (accessory activation policy), the window never takes focus, sits below every other window, and is parked so that all but a 40 pt corner of it is off the screen. Nothing is covered and nothing is interrupted. Check it in two ways that do not need the screen:

- **The shell's log** says what AppKit has for the window after every change, e.g. `dorks: window mode app: shadow=true opaque=true buttons_hidden=Some(false)/Some(false)/Some(false) appearance=NSAppearanceNameDarkAqua frame=...` (`buttons_hidden` is close/minimise/zoom; `appearance` is what the theme resolved to).
- **`screencapture -x -o -l <window id>`** renders that one window only (it never captures the desktop). Find the id with `CGWindowListCopyWindowInfo(.optionAll, ...)`; the window is listed even while it is off screen. It shows the chrome, the buttons, the sizes, the corners and the page.

Launch the binary directly (`DORKS_WINDOW_NOFOCUS=1 Dorks.app/Contents/MacOS/dorks-desktop`) or with `open -g`; never `open -a` or an activating AppleScript. Quit with `tell application "Dorks" to quit`, which does not activate the app.

## Links

The app opens `dorks://` links (`tauri-plugin-deep-link`; the scheme is registered in the app bundle from `tauri.conf.json`, so it
works once the built app is in Applications, not under `pnpm dev:desktop`). `shell-core`'s `deep_link::route_for` maps each URL to a route of
the UI and refuses everything else:

| Link | Opens |
|---|---|
| `dorks://invite/<id>` (a Dorks Cloud invitation email) | `#/invite/<id>`: Join or Decline |
| `dorks://auth?code=...&state=...` (the website, after a Dorks Cloud sign-in) | `#/auth`: the companion redeems the code ([mobile](mobile.md), "Desktop: Dorks Cloud") |
| `dorks://github?from=settings\|new` (Dorks Cloud, after a cloud org's GitHub App install) | Settings, Organization (`from=settings`), else a new session; the app reads the org's GitHub connection again |
| `dorks://github?from=settings\|new&code=...&state=...` (Dorks Cloud, after authorizing your own GitHub account, or an install the app asked to finish with `handoff=1`) | `from`'s screen: the app finishes with its own session (an install links the installation and authorizes the installer too) |
| `dorks://prodlike` (Dorks Cloud, after connecting Neon) | Settings, Verification |

The shell keeps the route until the UI takes it (`take_open_route`, called once the UI has loaded, so a link that launched the app is
not lost) and also sends it as `dorks://open-route` to a UI already open; either way it shows the window. The UI navigates there
(`onOpenRoute` in `apps/web/src/lib/desktop.ts`), unless that screen is already open, which then keeps its state.

## Develop

Needs Rust ([rustup](https://rustup.rs)), Xcode command line tools and [Bun](https://bun.sh) (it compiles the server).

```sh
pnpm install
pnpm --filter @dorks/desktop dev          # builds the real server and the web SPA, runs the app
pnpm --filter @dorks/desktop build:dev    # unsigned debug Dorks.app in src-tauri/target/debug/bundle/macos
pnpm --filter @dorks/desktop test         # shell-core tests (also run in CI by `pnpm test`)
pnpm --filter @dorks/desktop check:app    # clippy + tests for the whole workspace (macOS; needs `prepare:all` once)
pnpm --filter @dorks/desktop prepare:stub # stand-in server + placeholder page, to work on the shell without Bun
```

- **Sidecar:** `prepare:sidecar` (run by `dev` and `build`) puts `dorks-server-<target triple>` in `src-tauri/binaries`. It takes the server from `apps/server/dist` (`DORKS_SERVER_DIST`) and rebuilds it first when it is missing or older than `apps/server/src`, with the server's `build` script (`bun run scripts/build.ts`). About 60 MB per architecture. There is no silent fallback to the stub: `--stub` has to be asked for.
- **UI:** `prepare:ui` builds `apps/web` (`pnpm --filter @dorks/web build`) and copies `apps/web/dist/client` (`DORKS_WEB_DIST`) into `dist`. `--no-build` reuses an existing build; `--placeholder` copies the status page in `ui/`.
- At run time `DORKS_SERVER_BIN=/path/to/dorks-server` overrides the bundled sidecar.
- Use a throwaway data directory when trying things: `DORKS_APP_DIR=/tmp/dorks-test`.
- The app icon is a dork face (`S-012-H` with white lines, see `/#/dev/faces`) peeking up from the bottom of a deep plum tile with its glow inside its edge only and its face a little under the surface, drawn by `AppIconExport` in `apps/web/src/routes/-dev-app-icon.tsx` (`/#/dev/app-icon` shows it beside the ideas it beat). With the web dev server running, screenshot it to `source.png` on a transparent background, then run `pnpm tauri icon src-tauri/icons/source.png` and keep only the files that were there before (`tauri.conf.json` lists the ones the bundle uses; `tray.png` is separate):

  ```sh
  google-chrome --headless=new --hide-scrollbars --window-size=1024,1024 --force-device-scale-factor=1 \
    --default-background-color=00000000 --virtual-time-budget=8000 --screenshot=src-tauri/icons/source.png \
    'http://localhost:3000/#/dev/app-icon-export?canvas=1024&tile=824'
  ```

  The web favicon, `apps/web/public/favicon.png`, is the same page with `canvas=128&tile=128` (full bleed) at 128px. The menu-bar `tray.png` still comes from `scripts/make-icons.mjs`.

## Updates

Release builds update themselves from GitHub Releases with Tauri's updater (`src/updater.rs`). Local and unsigned builds do not have the `updater` cargo feature: their status is `unsupported` and nothing about updates shows.

- **Check.** 10 seconds after launch, then every 15 minutes, the shell fetches `https://github.com/handlemotion/dorks/releases/latest/download/latest.json` (the endpoint the release workflow bakes in) and compares its version with the app's (`version` in `tauri.conf.json`). A failed check (offline, GitHub down) is logged and shows nothing. Requests time out after 10 minutes so a stalled one cannot stop later checks.
- **Background download.** A check that finds a newer version downloads its bundle (about 35 MB) and verifies the signature before offering it, so the prompt usually arrives as "Update ready" and Restart only installs and relaunches. If that download fails, the update is offered as "Update available" and Update downloads it with a progress bar; the next check tries the background download again. The bundle is kept in memory until it is installed or a newer one replaces it.
- **Safety.** The bundle's minisign signature must match the public key baked into the app, and the version in the signature's trusted comment must equal the one `latest.json` announces, so a tampered `latest.json` cannot pass off an older signed bundle as new. `requireSignedVersion` (set by the release workflow) also rejects a signature with no version in it; every release since 0.0.1 has one. The bundle is downloaded from `github.com/<repo>/releases/download/…` (GitHub's CDN), not the rate-limited `api.github.com`.
- **Status**, from `update_status()` and every `dorks://update` event, tagged by `state`:

  | `state` | Fields | Shown |
  |---|---|---|
  | `unsupported` | | nothing (a build that cannot update, or a plain browser) |
  | `idle` | `checking` | nothing |
  | `available` | `version`, `notes`, `ready` | the sidebar prompt: "Update ready" with Restart when `ready`, else "Update available" with Update; the Dorks menu's "Restart to Update to Dorks x" or "Update to Dorks x…" |
  | `downloading` | `version`, `downloaded`, `total` | the prompt with a progress bar; "Downloading Update… n%" |
  | `installing` | `version` | "Installing update, Dorks will restart" |
  | `failed` | `version`, `message` | "Update failed" with Try again (the message is the prompt's tooltip) |

- **Install.** Restart (or Update) in the sidebar (`UpdatePrompt`, a solid brand-blue block above Settings) or in the Dorks menu installs the downloaded bundle (downloading it first when it is not `ready`), checks its signature again, replaces `Dorks.app`, stops the server like Quit does, and relaunches. On macOS the relaunch waits for the old process to exit and then opens `Dorks.app` normally; Tauri's own restart runs `open -n` while the old process is alive, which leaves a second Dorks icon in the Dock. The Dorks menu's item reads "Check for Updates…" otherwise, and says "Dorks Is Up to Date" for a few seconds after a check it started finds nothing.
- **Trying the prompt without a release:** the web app's `UpdatePromptView` takes a status as a prop; in a browser, a stand-in `window.__TAURI__` whose `invoke('update_status')` returns one of the states above shows it.

Ship an update: merge the **Release Dorks** PR ([releasing.md](releasing.md)). The release workflow builds, signs and publishes it, and installed apps pick it up within 15 minutes. The version must be newer than the installed one, or the updater never offers it; Changesets only ever bumps it up.

## Release

One-time signing setup: `apps/desktop/scripts/release-setup.sh csr` makes a key and a certificate request to upload to Apple, and `release-setup.sh secrets` (after Apple issues the certificate) builds the `.p12` and sets the secrets and the updater public key below with your own `gh` login. Key material stays in `~/.dorks-release`, never in the repo.

`.github/workflows/desktop-release.yml` builds the app for Apple silicon (no Intel build for now), signs it with a Developer ID certificate, notarizes it, checks the app, the `.dmg` and the updater bundle with `codesign`, `spctl` and `stapler` as Gatekeeper would, writes `latest.json` (`scripts/updater-manifest.mjs`, which refuses a signature made for another version), attests the `.dmg` and the updater bundle's build provenance, uploads all of it to the draft release `desktop-v<version>` and publishes it last. `release.yml` calls it when a merged release PR puts a new version on `main` ([releasing.md](releasing.md)); run it by hand to retry, or with `unsigned` for a test build.

One-time setup, in the repository settings. Nothing secret is in the repo.

1. Apple: a Developer ID Application certificate exported as `.p12`. Secrets `APPLE_CERTIFICATE` (base64 of the `.p12`), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, and for notarization `APPLE_ID`, `APPLE_PASSWORD` (an app-specific password), `APPLE_TEAM_ID`.
2. Updater: `pnpm --filter @dorks/desktop tauri signer generate -w ~/.tauri/dorks.key`. Secrets `TAURI_SIGNING_PRIVATE_KEY` (and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`), variable `TAURI_UPDATER_PUBKEY` (the public key). The workflow writes the updater config at build time, so no key is committed, and local builds have no updater (the `updater` cargo feature is off).
3. Nothing to configure for the server or the UI: the workflow installs Bun, compiles `apps/server` and builds `apps/web` (`prepare-sidecar`, `prepare-ui`), and neither can fall back to a stub or a placeholder.

The sidecar is signed with the app's identity and the hardened runtime. `src-tauri/Entitlements.plist` grants the JIT entitlements a Bun binary needs.

## Not done yet

- Real icons.
- The update path from one signed release to the next has not been run end to end yet: 0.0.1 predates the update prompt (it has the updater but no check), so 0.0.1 users install 0.1.0 by hand once, and the first real in-app update is 0.1.0 to the next release.
- No Intel build: releases are Apple silicon only. `prepare-sidecar --target universal-apple-darwin` still works locally.
- Window chrome was verified on macOS 26 only. A second monitor or a changed screen layout for the remembered frame has not been seen (the placement rules are unit-tested).
