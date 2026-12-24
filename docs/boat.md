# Boat sandboxes

[Boat](https://boat.dev) is the sandbox provider for cloud workers. The Dorks Cloud Worker runs every worker
([architecture](architecture.md)); for a cloud worker it creates one Boat sandbox and the bridge in it talks to s2 and the Worker
over HTTPS. A local worker's box is on the owner's Mac instead ([local workers](local-dorks.md)) and involves no Boat account. The Boat
driver is `packages/core/src/boat.ts`, which `apps/cloud` imports from the workspace.

## Whose Boat account

Cloud workers use the workspace's own Boat account. An owner or admin connects it with **Sign in with Boat** (Boat OAuth,
`apps/cloud/src/runtime/boatAuth.ts`), or pastes a [Boat API key](https://docs.boat.dev/api-keys/scopes) and can select
an organization wallet. The Worker refreshes the OAuth token once per org at a time and uses a pasted key as a fallback. A refresh runs
detached from the request that needed it and stores Boat's answer before anything else; an answer that never arrived is repeated with
the same refresh token inside Boat's one-minute grace window (the cron's `sweepBoatRefreshes` does it when nobody else asks). Only
Boat's `invalid_grant` disconnects; other failures keep the sign-in, back off and show on the Settings row. A refused sign-in is pushed
to the owners and admins and noted in the primary dork's chat, and reconnecting wakes the workers and reruns the build runs that failed
for want of Boat (`apps/cloud/src/runtime/boatNotice.ts`).
Disconnecting revokes the OAuth grant at Boat. The retired Dorks Cloud credit account is used for cleanup of its existing boxes.

## Cost

Boat's `default` machine is 4 vCPU and 8 GB RAM at $0.036/hour, billed per second while running. A stopped sandbox costs no machine
time and keeps its disk for at least 14 days. A worker's box sleeps after 5 idle minutes (the Worker's `RUNTIME_SLEEP_MS`). Each
[build](builds.md) image is one saved snapshot in the account: Boat includes 10 per $20 of plan and bills each one above that daily; a
free trial cannot save snapshots. Prices and limits change: [Boat pricing](https://docs.boat.dev/pricing).

## Base snapshot

Every sandbox starts from a base snapshot that holds the bridge and the agent CLIs and **no credentials**
([infra/snapshot/README.md](../infra/snapshot/README.md)). A team never builds one (`apps/cloud/src/runtime/baseSnapshot.ts`):
Dorks builds it on its Boat account from a pinned commit of this repository using `infra/snapshot/boat-install.sh`
and publishes it through a Boat [share code](https://docs.boat.dev/snapshots/templates).
A team's sandboxes are created `from` that code in the team's own account, so the account holds no base snapshot, and the app's
"Prepare Boat" row is done once Boat is connected (`GET /api/snapshot` answers `ready`, `managed`). A snapshot saved as
`baseSnapshotId` (a name or a `bsh_` code) overrides it; how to build one by hand is in the
[snapshot README](../infra/snapshot/README.md#building-one-by-hand).

A box runs the bridge its image holds. A new bridge reaches cloud workers with the next base snapshot; local workers run the bridge
bundled in the Mac app.

## Builds

A [build](builds.md) is a named machine setup layered on the base snapshot: its own saved snapshot (`dorks-b-…`), made by running the
build's setup in a sandbox created `from` the base, at the build's size (`small`, `default`, `large`, `xlarge`). Workers on a build
start from its image at its size.

## Signing in an agent

Boat boxes use `noEnv: true` to withhold account secrets. Each agent's sign-in is an org secret the Worker hands only to the
worker's bridge, in `configure`
(`apps/cloud/src/runtime/bridge.ts`); a local worker gets none of them and uses the Mac's own CLI logins.

**Team and personal subscriptions** (`apps/cloud/src/runtime/agentAccounts.ts`). A personal workspace's sign-ins are its owner's own. In a
team each member has their own, which are their personal workspace's sign-ins, for every agent; Settings › Connections in a team signs
them in and out with the same routes plus `?account=personal`, and runs the sign-in's sandbox on the team's Boat. Claude Code is always
the member's own: a team holds no Claude token (Anthropic's terms have each end user sign in with their own;
[research/hosted-sign-ins-2026.md](research/hosted-sign-ins-2026.md)). While hosted Codex is on, a team may also hold a shared Codex,
connected by an owner or admin, and each member picks which one their Codex workers use (`PUT /api/agent-accounts`; unset: the team's
when it has one, else their own). Antigravity's Google sign-in and Devin's login are always the member's own. A worker keeps the member
it runs for (`runtime_sessions.account_user_id`: its starter, or the starter of the worker that started it; else whoever created it, as
for an automation's), and `configure` reads each sign-in from the team or from that member's personal workspace, never falling back from
one to the other.

- **Claude**: the member's own token from `claude setup-token`, saved as `claudeToken` (the org secret `CLAUDE_CODE_OAUTH_TOKEN` of their
  personal workspace). The bridge passes it to Claude Code as `CLAUDE_CODE_OAUTH_TOKEN` without writing it to disk. A worker whose
  member has none asks in its thread with a **Connect Claude Code** card (platform custody, `apps/cloud/src/runtime/claudeSignIn.ts`): the
  token goes straight to their personal workspace, and the worker's `configure` waits until it is there. A team token saved before this
  becomes the own token of the member who saved it, the first time one of their workers needs it, and the team's copy is deleted.
- **Codex (ChatGPT)**: off in the cloud unless the Worker sets `HOSTED_CODEX=1`: OpenAI permits hosted Codex only through Sign in with
  ChatGPT, which awaits their approval. Off, no cloud Codex worker starts, an existing one says why in its thread and does not start, its
  sign-in is refused and the pickers hide Codex; Codex on a member's Mac (a local worker) is unaffected. On, **Sign in with ChatGPT** runs Codex's own sign-in (`codex app-server`, `account/login/start`) in a short-lived
  sandbox from the base snapshot (`apps/cloud/src/runtime/codex.ts`). Codex's redirect goes to `127.0.0.1:1455` inside that sandbox,
  which the person's browser cannot reach. In the Mac app the companion listens on that port on the Mac while the sign-in waits and hands
  the address the browser lands on to the Worker itself (`apps/server/src/services/signInCatcher.ts`); from a browser elsewhere the person
  pastes it. The Worker relays it to the sandbox. The Worker keeps the saved sign-in (`CODEX_AUTH_JSON`)
  and lists the plan's models. A worker never gets the refresh token: `configure` carries a current access token (`codexAuth`), which
  the bridge gives Codex with `chatgptAuthTokens`, in memory only; when Codex reports it refused, the bridge's `codex_token` op gets a
  fresh one, refreshed by the Worker one org at a time.
- **Antigravity (Gemini)**: **Sign in with Google** runs agy's own sign-in (`agy acp`'s `authenticate`) the same way, in a sandbox, with the
  same localhost redirect (`apps/cloud/src/runtime/antigravity.ts`); the token file is saved as `ANTIGRAVITY_OAUTH_TOKEN`. A Google sign-in is one
  person's entitlement, which Antigravity's terms (clause 6) do not let anyone share or pool: it is saved only in that person's personal
  workspace, reaches only the Antigravity workers they start (in any workspace, never another agent's environment) and is read only by
  the unmodified `agy`. Dorks never calls Google with it. A team's `GEMINI_API_KEY` variable serves members without a sign-in. The bridge drives `agy` over its Agent
  Client Protocol server (`agy acp`, as an editor does; [infra/bridge/src/antigravity.ts](../infra/bridge/src/antigravity.ts)); the title
  uses its headless `agy -p`.

*Why not Boat's own AI sign-ins?* Boat can pass Claude, ChatGPT and other subscriptions to sandboxes through a credential profile
([AI credentials](https://docs.boat.dev/ai-credentials)). Dorks does not use them: Boat has no API to start such a sign-in, it renews a
subscription only at a prompt or a sandbox start (the bridge runs the agent for hours in one sandbox), and with Boat's AI proxy off the
sandbox would hold the refresh token.

## Lifecycle

The Worker's lifecycle (`apps/cloud/src/runtime/lifecycle.ts`, on the reducer in `packages/core/src/machine.ts`) queues box jobs that a
Queue consumer runs with the driver (`apps/cloud/src/runtime/jobs.ts`):

- **Create** uses the build image or base snapshot as `from`, the build's machine type, and the bridge's environment
  (`apps/cloud/src/runtime/boxEnv.ts`). An idempotency key and a label scoped to the org, worker, and operation generation let a
  retried job find the same sandbox. The Worker records its ID as soon as Boat allocates it, before starting the bridge.
- **Pause** uses Boat's normal stop so the disk is saved. **Resume** uses the same sandbox ID and needs no base image. A wake can
  supersede an in-flight stop so Boat can hand the machine back without a cold start. The driver honors Boat's retry delay and
  uses the command endpoint's readiness wait to start the bridge under `flock -n /tmp/dorks-bridge.lock`, on the base image's own Node: a new box restores its
  disk lazily, and anything read under the home directory before the bridge connects delays the worker by its download. A box handed back warm
  still runs its old bridge, so that start exits at once and the old bridge may never reconnect: after each resume the Worker queues
  a `fetch_configure`, which the bridge answers with `ready`. Without it the worker stays waking until its watchdog pauses it.
- **Auto-stop** gives Boat a 30-minute deadline on create and resume. While an agent is working, its authenticated bridge heartbeat
  extends that deadline every five minutes. Idle workers normally pause after five minutes. If Dorks loses contact or cannot renew
  for the rest of the deadline, Boat can stop the box even if the agent was still working.
- **Recovery** keeps the recorded sandbox when bridge startup fails or a wake times out, so a retry can recover the same workspace
  and agent files. If Boat confirms the sandbox is missing or its disk expired, the Worker can provision a replacement. The
  transcript remains in Dorks' realtime storage.
- **Delete** sends `X-Ascii-Confirm-Delete` with the exact sandbox ID. Boat API errors log the operation and HTTP status without
  including the response body.

Boat API reference: [create](https://docs.boat.dev/api/reference/sandboxes/create-sandbox),
[stop](https://docs.boat.dev/api/reference/sandboxes/stop-and-archive-sandbox),
[resume](https://docs.boat.dev/api/reference/sandboxes/resume-sandbox),
[commands](https://docs.boat.dev/api/reference/agent/execute-sandbox-command),
[delete](https://docs.boat.dev/api/reference/sandboxes/permanently-delete-sandbox-data).

## Hosted ports

When its dev server is up, the agent calls the `preview_show` MCP tool (`infra/bridge/src/mcp.ts`). The bridge sends `show_preview`, and
the Worker hosts the port with Boat's `POST /sandboxes/{id}/host` (`public: true`) and keeps the URL for the worker's current box
(`apps/cloud/src/runtime/previews.ts`). Boat answers `https://<sandbox subdomain>-<port>.on.boat.dev`; Chat details' Artifacts shows it
as a running preview. See [hosting](https://docs.boat.dev/hosting).

- **Why public.** A protected URL sets a `_port_auth` cookie, which is third-party inside a preview's iframe; the desktop shell's
  WebKit blocks it and the frame stays blank. A proxy through Dorks would have to rewrite every asset and HMR socket of an unknown dev
  server. So while the port is hosted, anyone who knows the subdomain and port can open the page; the tool's description tells the agent
  not to show servers that expose secrets. Any query or fragment in Boat's answer is dropped, so no token is stored.
- What Boat hosts is normally the bridge's preview proxy in front of the dev server (`via`), on `127.0.0.1` with `localhost: true`: it
  adds the element picker's overlay and makes requests look local ([architecture](architecture.md#preview-proxy)).
- The Worker refuses ports Boat uses itself (22, 6080, 8090, 8911, 47984 to 48010) and 4748.
- A preview is listed while its server runs. The bridge probes the ports it showed (`infra/bridge/src/preview-watch.ts`) and sends
  `hide_previews` when a service is stopped or a port stays dead for two sweeps, 15 s apart; one that answers again is shown again.
- The URL survives a pause and resume, the dev server does not: the agent starts it again. A new box gets a new subdomain, and the old
  box's previews are dropped.

## Computer use

Every Boat sandbox has a Linux desktop with Chrome and Boat's `computer` MCP server, which the agent can use
([computer use](computer-use.md)). The Worker does not serve the Computer tab's live view yet: it has no `desktop` route.
