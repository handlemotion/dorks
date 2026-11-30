# Security

## Reporting a vulnerability

Email the maintainers through the address on the GitHub profile of the repository owner, or open a private security advisory on GitHub ("Security" tab, "Report a vulnerability"). Do not file a public issue with exploit details. Include what you found, how to reproduce it and the version or commit.

## Threat model

Dorks is a single-owner app. The owner runs the server on their own machine, and agents run in the owner's Boat sandboxes. Nothing is hosted for Dorks itself: the owner's machine dials out to the sandboxes and accepts no inbound connections.

| Surface | Exposure | Protection |
|---|---|---|
| UI API and live stream | `127.0.0.1:<ui port>` only | Bearer owner token, CORS limited to `DORKS_UI_ORIGINS` (the desktop app's origin by default), and a `Host` check that refuses any name but `127.0.0.1`, `localhost` and `[::1]` (DNS rebinding). |
| Bridge socket | Inside each sandbox, reached by the server through Boat's hosted-port URL for that box | Boat's per-port token (`_port_auth` cookie) in front; then a challenge-response in both directions proving the per-dork HMAC secret before anything else crosses the socket. The secret is never sent. |
| Data at rest | `<data dir>/dorks.db` and `secrets.json` | Boat key, Claude token and CLI secrets are AES-GCM encrypted (the GitHub token is never stored: the server reads it from the GitHub CLI when needed), with additional data binding each to its purpose. `secrets.json` is mode 600 and holds the three server keys. |
| Secrets in transit to a sandbox | Bridge socket | Decrypted only inside the `configure` rpc of an authenticated socket. Never stored in a command row, never in the sandbox's creation environment. The creation environment holds only `DORK_ID`, `BRIDGE_PORT` and `BRIDGE_SECRET`. |

### How the server reaches a sandbox

The server reaches each sandbox's bridge through Boat's hosted-port URL for that box (protected by Boat's per-port token, sent as the `_port_auth` cookie). The owner's machine opens no inbound port. Both sides prove they hold the per-dork HMAC secret with a challenge-response before anything else crosses the socket; the secret itself never does.

### What a sandbox can read

Code running in a sandbox runs with the agent's privileges and should be treated as able to read everything the dork was given:

- the GitHub token (it is how the agent pushes and uses `gh`),
- the Claude token, if you set one,
- your CLI secrets,
- for Codex dorks, a ChatGPT access token from Dorks' own sign-in (short-lived; the refresh token stays on your computer). Linux permissions inside the box do not protect it from code that can use `sudo`,
- that dork's bridge secret,
- whatever its desktop shows: code in the box can drive Boat's computer tools and read the screen and Chrome, including pages you sign in to while you have control in the Computer tab.

The Computer tab's stream URL is a bearer credential to that interactive desktop. The server mints it per view, returns it only over the owner-authenticated UI API with `Cache-Control: no-store`, and never stores or logs it ([computer use](docs/computer-use.md)).

A sandbox's calls to the server are bounded: at most 64 rpcs in flight per bridge session, image thumbnails made one at a time and never for images over 50 megapixels, at most one forced ChatGPT token refresh a minute, at most one forced refresh a minute per signed-in MCP server (and MCP tokens only for a running, unarchived dork), and at most 256 MB sent to one bridge a minute (past that the server closes the socket, so a bridge that asks for large answers and never reads them cannot exhaust its memory). A local dork's bridge refuses WebSocket upgrades from web pages (any `Origin` header).

The desktop app hands the owner token only to its own bundled page (`tauri://localhost`): the window can also load preview origins, so the injected config checks the page's origin first. Preview iframes are sandboxed without `allow-top-navigation`, so a preview cannot replace the app's window.

A coordinator (nerd) dork can read and leave notes on the owner's other sessions ([modes](docs/modes.md)), so text a malicious repository puts in one session's transcript can reach others through it. A note runs a turn in the session it reaches, so only the computer owner's own nerds may leave one on a local dork; a teammate's nerd can read it, like the teammate, but not write to it. Teammates (through the relay) may read a local dork but neither message nor control it: interrupting, switching its mode or model, changing its queue, archiving, deleting, and merging or updating its pull requests are the owner's.

An MCP server's sign-in must be for that server: protected resource metadata that names another resource (RFC 9728 §3.3) is refused, so a lookalike server cannot have you sign in to another service and receive its token. A skill adopted from this computer is read only from inside its own folder: links out of it (say `refs -> ~/.ssh`) are skipped.

So: use dorks only on repositories you trust, and remember the GitHub token is your GitHub CLI login's: it can do everything you can. To narrow it, sign `gh` in as a dedicated account that only has the repositories dorks should touch ([GitHub](docs/github.md)). A sandbox cannot reach other dorks' bridge sessions (secrets are per dork) or the UI API (loopback only).

### Dev server previews

When the agent shows a dev server (`preview_show`), the port is hosted on Boat **without a token** (see [Boat](docs/boat.md#hosted-ports) for why), so the page is public until the box is stopped or replaced. Anyone who learns its `*.on.boat.dev` URL can open it. Do not let the agent show a server that exposes secrets or write access.

### Not defended against

- Anyone with access to your user account on the machine (they can read `secrets.json`).
- A malicious repository run by the agent, which can use the credentials above.
- A compromised cloud relay, while this computer has no organization: tokenless relayed requests count as the owner's paired phone, which may start and drive local sessions. Once the relay has told the server its organization and owner, it cannot change them (pairing again does).
- A leaked per-dork secret together with that box's hosted-port token: whoever holds both could pass the challenge-response as that dork's server. Deleting the dork ends that. Changing `bridgeSecretKey` in `secrets.json` invalidates every existing sandbox.

## Supply chain

CI runs with no repository secrets. Workflow actions are pinned by commit SHA (Dependabot proposes updates after a 7-day cooldown), checkouts do not persist credentials, and every job's permissions are the least it needs. Keep the release signing secrets in a GitHub Environment limited to `main` (see [releasing](docs/releasing.md)). Do not add secrets to workflows that run on pull requests from forks.
