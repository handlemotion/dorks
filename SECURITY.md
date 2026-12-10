# Security

## Reporting a vulnerability

Email the maintainers through the address on the GitHub profile of the repository owner, or open a private security advisory on GitHub ("Security" tab, "Report a vulnerability"). Do not file a public issue with exploit details. Include what you found, how to reproduce it and the version or commit.

## Threat model

Dorks Cloud runs every worker: its Cloudflare Worker ([`apps/cloud`](apps/cloud/README.md)) holds the organizations, their workers and their
secrets, and drives each worker's box. A box is a Boat sandbox on the organization's own Boat account, or, for a local worker, a
folder and a bridge process on the starter's Mac ([local workers](docs/local-dorks.md)). The Mac app's companion (`apps/server`) serves
the app on loopback and dials out to the cloud relay; it accepts no inbound connections.

| Surface | Exposure | Protection |
|---|---|---|
| Companion API and live stream | `127.0.0.1:<ui port>` only | Bearer owner token, CORS limited to `DORKS_UI_ORIGINS` (the desktop app's origin by default), and a `Host` check that refuses any name but `127.0.0.1`, `localhost` and `[::1]` (DNS rebinding). |
| Relay link | A WebSocket the Mac dials to the relay | Each relayed request carries a short-lived identity token the cloud signed (`x-dorks-actor`), verified by the companion against the cloud's JWKS, its org and the computer's owner. Only the local-access and local-worker-box paths are reachable, and only for the account that paired the computer ([cloud](docs/cloud.md), "The companion"). |
| Bridge to Worker | HTTPS from the box to the Worker and s2; the box listens on no port | Every call proves the per-worker secret: HMAC-SHA256 over the timestamp, method, path and body hash (60 s of skew), so a captured request cannot be replayed with another body or path, or after a minute. The secret itself never crosses. |
| Transcripts and commands | s2 streams per worker | Streams are encrypted (`s2-encryption-key`); clients read with read-only tokens scoped to one worker or the org's feed, for 10 minutes. Secrets are never in s2 or a command: they exist only in the `configure` answer. |
| Data at rest | The Worker's D1; the companion's `<data dir>` | Org secrets (Claude token, Boat sign-in or key, MCP and CLI secrets) are AES-GCM envelopes under a per-org key derived from a Worker secret, with the org and name as additional data. The companion's account session, Mac token and each local box's bridge secret are AES-GCM encrypted; `secrets.json` is mode 600. |
| A box's creation environment | Boat, or the companion | Only the worker id, its bridge secret, the transport and the Worker's URL. |

### What a sandbox can read

Code running in a box runs with the agent's privileges and should be treated as able to read everything the worker was given:

- the GitHub token: the workspace owner's GitHub App user authorization in a personal workspace, an installation token in a team
  ([GitHub](docs/github.md)),
- the Claude token, if the workspace saved one (not in a local worker, which uses the Mac's own CLI logins),
- the workspace's shared variables, CLI secrets and MCP server values,
- for Codex workers, a ChatGPT access token (short-lived; the refresh token stays with the Worker),
- that worker's bridge secret,
- whatever its desktop shows: code in the box can drive Boat's computer tools and read the screen and Chrome ([computer use](docs/computer-use.md)).

A **local worker** runs unsandboxed on the starter's Mac, with their permissions and their agent CLIs' logins: its agent can do
anything they can on that computer. **Local access** lets a cloud worker's agent run commands as the computer's owner once they allow
it for that worker ([local access](docs/local-access.md)).

In a team workspace every member may use every worker: message, interrupt, archive and delete ([cloud](docs/cloud.md), "Roles"). Text
a malicious repository puts in a transcript is read by everyone in that worker's chat.

The desktop app hands the owner token only to its own bundled page (`tauri://localhost`): the window can also load preview origins,
so the injected config checks the page's origin first. Preview iframes are sandboxed without `allow-top-navigation`, so a preview
cannot replace the app's window.

So: use dorks only on repositories you trust, and remember the GitHub token can do everything its authorization or installation can.
A box cannot reach other workers' bridge calls (secrets are per worker) or the companion's API (loopback only).

### Dev server previews

When the agent shows a dev server (`preview_show`), the port is hosted on Boat **without a token** (see [Boat](docs/boat.md#hosted-ports) for why), so the page is public until the box is stopped or replaced. Anyone who learns its `*.on.boat.dev` URL can open it. Do not let the agent show a server that exposes secrets or write access.

### Not defended against

- Anyone with access to your user account on the Mac (they can read `secrets.json` and local workers' folders).
- A malicious repository run by the agent, which can use the credentials above.
- A compromised cloud relay before the companion knows its organization and owner: the relay's unsigned `PATCH /v1/mac` answer names
  them the first time. Once known, the relay cannot change them (pairing again does).
- A leaked bridge secret: whoever holds it can act as that worker's bridge toward the Worker while the worker runs, including
  reading its `configure` answer. Deleting the worker ends that.

## Supply chain

CI runs with no repository secrets. Workflow actions are pinned by commit SHA (Dependabot proposes updates after a 7-day cooldown), checkouts do not persist credentials, and every job's permissions are the least it needs. Keep the release signing secrets in a GitHub Environment limited to `main` (see [releasing](docs/releasing.md)). Do not add secrets to workflows that run on pull requests from forks.
