# ADR: Computer use

Status: accepted (2026-11-10). Built on Boat's native desktop; verified by a spike on a sandbox made from our base snapshot (results below). The Worker serves `POST /api/dorks/:id/desktop` (2026-12-10), so the Computer tab shows a cloud worker's desktop.

## Context

The agent should drive a computer of its own (a desktop with a browser), and the owner should watch it live in the Computer tab of Chat details and take over when needed. Fast, cheap, no new account.

A cloud worker's box is a Boat sandbox ([boat.md](boat.md)), an x86_64 Linux VM at $0.036/hour. The agent is the Claude Code CLI, started by the bridge with `--mcp-config` for our `dorks` MCP server (`infra/bridge/src/mcp.ts`).

## What Boat ships

Boat has native computer use ([computer use](https://docs.boat.dev/integrated-agents/computer-use), [machine tools](https://docs.boat.dev/machines/tools)):

- **A desktop on every sandbox**: Xorg `:0` at 1920x1080 (LightDM), Google Chrome, `xdotool`, `wmctrl`, `ffmpeg`.
- **Agent tools.**
  - The Cua Driver runs as the systemd user service `cua-driver.service`.
  - A small proxy (`~/.config/ascii/computer-mcp.py`) exposes it as the MCP server `computer`, registered in `~/.claude.json`.
  - It has 55 tools, among them:
    - `get_desktop_state` (a full-screen screenshot) and `get_window_state` (a window's accessibility elements plus a screenshot)
    - click, type, hotkey, drag and scroll
    - `launch_app` and `list_windows`
    - `browser_navigate`, `browser_click`, `browser_type` and `get_browser_state` (CDP on Chrome)
    - `zoom`, clipboard, and trajectory recording (`start_recording`, `stop_recording`)
  - Input is sent with XSendEvent to a target window, with a synthetic agent cursor. It does not move the user's pointer or steal focus.
- **A live view.**
  - `POST /sandboxes/{id}/desktop?theme=light|dark` returns a `desktopUrl` at once: WebRTC, 1080p, 60 fps. It is interactive.
  - `?vnc=1` gives noVNC instead. Its first call answers `provisioning: true`, so ask again.
  - `POST /sandboxes/{id}/browser` streams Chrome alone ([streaming URL](https://docs.boat.dev/api/reference/agent/get-desktop-streaming-url), [browser only](https://docs.boat.dev/desktop-streaming/browser-only)).
- **Limits** ([URLs and security](https://docs.boat.dev/desktop-streaming/urls-and-security)):
  - A URL must be opened within 10 minutes, and its token sits in the `#fragment`.
  - The stream ends when the sandbox stops, and desktop apps do not survive a resume.
  - There is one screen per sandbox.
  - A second browser-only viewer takes the stream over from the first.
- **Price**: nothing beyond the sandbox's own time.

## Options considered

| Option | Gives | Live view | Price/hour | Verdict |
|---|---|---|---|---|
| **Boat native** | full Linux desktop and Chrome, in the agent's own sandbox | iframe, interactive | $0.036 (already paid) | **chosen** |
| Browser Use Cloud | headless browser | live view | ~$0.02 | browser only, a second vendor, cannot reach the sandbox's dev server unless it is hosted publicly |
| Steel.dev | browser, CDP, self-hostable | live view | $0.08–0.10 | 15 min workers on the entry plan; same second-vendor cost |
| Browserbase | browser, CDP | iframe | $0.10–0.12 | same |
| Kernel | browser on a microVM | live view | $0.06 headless, $0.48 headful | same |
| E2B Desktop, Daytona, Cua cloud | full desktop | VNC or stream URL | ~$0.17 | a second sandbox beside the one we already run |
| Our own Xvfb + noVNC/KasmVNC | full desktop | via Boat `/host` ports | $0.036 | redoes what Boat ships |
| Claude Code's computer use / `--chrome` | — | — | — | macOS-only and interactive, or needs the Chrome extension and a claude.ai login; neither works headless with a `setup-token` |

The outside browser vendors each add:
- a second machine, a second bill and a second key,
- a split between the agent's code (on Boat) and its browser (elsewhere),
- a publicly hosted port so their browser can reach the dev server.

Boat's desktop sits next to the code, so `localhost:3000` just works in its Chrome.

## Spike (2026-11-10, a sandbox from `dorks-base-…`, `--no-env`)

1. **Desktop and driver: present.**
   - Xorg `:0` is running, `cua-driver.service` is active, and Chrome and `xdotool` are installed.
   - Our saved snapshot keeps all of it, because Boat starts these services on boot.
2. **Agent tools: present without changes.**
   - In that sandbox, `claude mcp list` reports `computer: … ✔ Connected`.
   - The bridge passes `--mcp-config` without `--strict-mcp-config`, so the user-scope server loads beside `dorks`.
   - The driver socket (`/run/ascii-cua/driver.sock`) is mode 600 for `user`. Under `CLAUDE_RUN_AS` (not used on Boat), the tools would not work.
3. **Live view: embeddable.**
   - `/desktop` answered at once with a `desktopUrl`.
   - The stream page sends no `X-Frame-Options` or `frame-ancestors`.
   - The noVNC variant answered `provisioning` first.
   - The desktop shell's CSP must allow it: `frame-src https://*.on.boat.dev` in `apps/desktop/src-tauri/tauri.conf.json`. Without it WebKit refuses the frame, never fires `load`, and the tab sits on Connecting.
   - The desktop shell's `on_navigation` handler (`apps/desktop/src-tauri/src/boot.rs`, via `dorks_shell_core::navigation::allow_in_webview`) must also allow `https://*.on.boat.dev` (and `127.0.0.1`): WKWebView fires `on_navigation` for iframe loads too, so blocking it cancels the frame and opens the stream URL in the external browser.
4. **API key**: a key with the actions in [boat.md](boat.md) could mint the URL. No new action had to be added.
5. **Owner and agent input**: the agent's input goes to a target window through XSendEvent, with its own cursor, so a watching owner does not disturb it. Two hands clicking at once is still confusing, so the tab stays view-only until the owner takes over.

## Decision

Use Boat's native desktop for both halves.

### What was built

- **Driver** (`packages/core/src/boat.ts`):
  - `desktopUrl(id, {theme})` calls `/desktop`. Boat's browser-only `/browser` stream is not used: the desktop already shows Chrome, it misses every other app, and a second viewer takes it over.
  - It waits out `provisioning` for up to 30 s, then fails with the retryable code `provisioning`.
  - It accepts only `https://` URLs and adds `overlay=0` before the fragment, which hides Boat's viewer chrome.
  - It is an optional method on the `BoxProvider` seam (`packages/core/src/box.ts`).
  - The mock server (`pnpm dev:mock`) returns a `data:` page.
- **UI API**: `POST /api/dorks/:id/desktop` → `{url}` with `Cache-Control: no-store` is the client's contract (`desktopUrl` in `packages/client/src/http.ts`): `sleeping` unless the dork is `working` or `idle`, never waking it, never storing or logging the URL. The Worker serves it ([desktop.ts](../apps/cloud/src/runtime/desktop.ts)) on the Boat account that made the box (`box_provider`): `sleeping` (409) for a worker not awake or a box that is gone, `not_configured` (409) for a dork, a local worker or a Mac box, `timeout` (503) while the stream starts, `failed` (502) otherwise. The fake Boat (`apps/cloud/scripts/fake-boat.mjs`) answers it too.
- **Bridge** (`infra/bridge/src/guidance.ts`, `standingGuidance`):
  - Boat's own `computer` server is used as is. Boat registers it for both agents: in `~/.claude.json` for Claude Code and in `~/.codex/config.toml` for Codex.
  - When `/opt/ascii/cua-driver/cua-driver` exists, the standing guidance gets one paragraph (Claude: an `--append-system-prompt`). It says the desktop exists, that the owner watches it, and to use it to check what the agent builds.
- **Web** (`apps/web/src/components/ComputerView.tsx`):
  - The Computer tab shows the screen at its own 16:9, floating in the panel with 24px around it, and a bar with Take over, Reload and Open in a window.
  - It mints a URL whenever the theme or the dork's awake state changes.
  - It is view-only by default (`pointer-events: none` on the frame).
  - Take over interrupts a running turn, then hands the pointer and keyboard to the owner. Pressing it again hands control back.
  - The tab opens by itself the first time an `mcp__computer__*` tool runs while the chat is open.
  - Empty states: "No computer in use" for a dork that never used it while asleep, and "Computer asleep" for one that did.

### Security

- The stream URL is a bearer credential to a live, interactive desktop. The contract returns it only over the authenticated session API and never logs or stores it. The iframe sends no referrer.
- Code in the sandbox can drive the desktop and read the screen, including anything the owner types while in control. This is the same trust model as before ([SECURITY.md](../SECURITY.md)).

### Screenshots in the chat

The computer tools' screenshots reach only the model. To show the owner its work, the agent calls the `dorks` MCP tool `screenshot_share`
(`infra/bridge/src/mcp.ts`): `url` renders a page in headless Chrome (a throwaway profile, 1440x900 at scale 2 by default, `dark` for
prefers-color-scheme dark; Chrome, Chromium or a Playwright-downloaded Chromium), `path` shares an image file, and neither grabs the whole
desktop (`ffmpeg -f x11grab`). The bridge sends the bytes to the Worker (`share_image`, dorks-cloud `src/runtime/chatImages.ts`), which
stores them as the worker's and serves them to the org's members at `/v1/orgs/:org/api/images/:id` (`?w=` serves a smaller WebP copy,
made on first request and kept in `org_image_thumbs`, for tiles and thumbnails). The tool returns `![caption](dorks-image:<id>)` and the
image itself, so the agent can check it; the web resolves the id to that URL, and the Artifacts tab lists the dork's screenshots. The
standing guidance (`guidance.ts`) tells every agent to verify visual work this way and put the images in its final answer.

Images the owner attaches to a message use the same store: `POST /api/images`, named in the message the same way, claimed by the dork when
the message is sent, and handed to the agent (the bridge loads them with `get_image`).

### Files in the chat

`file_share` (the same MCP server) gives the owner any file from the box to download, up to 25 MB: a spreadsheet, a document, a PDF, a zip.
The bridge uploads the bytes (`PUT /v1/bridge/:id/files/:name`), the Worker keeps them in the private `NERD_STATE` bucket with a row in
`org_files` (`src/runtime/sharedFiles.ts`; the newest 200 per worker), and the tool returns `[name](dorks-file:<id>/<bytes>/<name>)`, which the
chat shows as a card. Only the org's members can read a file, at `/v1/orgs/:org/api/files/:id`, always as a download. A browser saves it, the Mac app
puts it in Downloads and shows it in Finder (`apps/server/src/services/cloudFiles.ts`), and the iPhone app opens the share sheet. A dork
without a box has its own `file_share` for text files. Deleting a worker leaves its files with its dork.

## Next

- **Serve `POST /api/dorks/:id/desktop` on the Worker**: done.
- **A dork's computer.** A dork (pi) has no box. Its `computer_task` tool ([brainTools.ts](../apps/cloud/src/runtime/brainTools.ts)) starts a worker with no repository on a box, which has this desktop; the owner watches it in that worker's Computer tab and its report comes back to the dork. Chosen over a desktop on demand for the dork itself: a box already is the computer, its agent already drives it, and the brain would otherwise need a computer-use loop and screenshots in its own context.
- **Run one real turn.**
  - Check the WebRTC stream plays inside the desktop app.
  - Ask a dork to "open the dev server in Chrome and screenshot it" and confirm the tab follows.
  - Use `--type small` sandboxes for checks that build nothing.
- **Previews through Boat's hosted ports**: done. The agent's `preview_show` tool hosts a port and Artifacts shows it as a running preview; see [Boat](boat.md#hosted-ports).
- **Recordings as artifacts**: the driver's `start_recording` and `stop_recording`, or `ascii-record-desktop`, saved per turn into Artifacts.

## Consequences

- No new vendor, key or bill. Computer use costs only the sandbox's running time.
- We depend on Boat's desktop and stream. If Boat drops them, the way out is our own Xvfb + noVNC exposed through `/host`. The UI contract (`POST /desktop` → `{url}`) stays the same.
