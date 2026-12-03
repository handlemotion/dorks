# Dorks architecture

Dorks Cloud runs every session. Its Worker ([`apps/cloud`](../apps/cloud/README.md), a Cloudflare Worker with s2 streams) holds the orgs, their
sessions and their settings, starts each session's box (a Boat sandbox, or for a local session a box on the owner's Mac) and answers
the bridge in it ([Cloud](cloud.md)). The workspace includes:

- `apps/cloud`: the Worker, including the session runtime, account API and relay.
- `apps/web`: the UI, a static React SPA, shown in a browser and in the Mac app.
- `apps/mobile`: the iPhone app, which talks to the Worker directly.
- `apps/desktop`: the Mac app (Tauri), which starts the companion below and shows `apps/web` against it.
- `apps/server`: the Mac app's **companion**, a loopback server for what only the Mac can do.
- `infra/bridge`: the bridge each box runs: the agent CLIs, and the session's transcript and commands over s2.
- `packages/core`, `packages/shared`: logic and wire types shared by the Worker, bridge and clients.
- `packages/client`: the typed client, live streams and React hooks the web app uses.

## The companion (`apps/server`)

```
 Mac app (Tauri) ── spawns ──► apps/server  (one binary, Bun)
   UI (apps/web) ──HTTP+SSE──►  companion API   127.0.0.1:<ui port>     owner-token auth
                                  ├─ /api/cloud/*        Dorks Cloud account; an org's API forwarded to the Worker with the session
                                  ├─ relay link          ──WS, dials out──► dorks-cloud relay ──► cloud sessions' requests
                                  ├─ local access        commands and file reads for cloud sessions, when the owner allows
                                  ├─ local sessions      one bridge process per box under <data dir>/local/sessions
                                  └─ SQLite (WAL)        <data dir>/dorks.db
```

It does four things:

1. **Dorks Cloud sign-in** (`services/cloudAccount.ts`, docs/mobile.md "Desktop: Dorks Cloud"): the browser sign-in and its
   `dorks://auth` handoff, the account's profile and sessions, its orgs and team management, and every request the app makes to an
   org, forwarded to the Worker with the stored session (`/api/cloud/orgs/:id/*`). The session token never leaves the companion.
2. **The relay link** (`services/phoneLink.ts`): signed in, the computer is paired in the account's personal org and dials the relay.
   Dorks Cloud reaches it only through the link, and only as this computer's owner (`remoteLocalAllowed` in `services/team.ts`
   checks the cloud's signed identity token on each relayed request).
3. **Local access for cloud sessions** (`services/local.ts`, [local access](local-access.md)): a session's request to run a command
   or read a file here, under this computer's switches (Agents can ask, Always allow).
4. **Local sessions' boxes** (`services/macBoxes.ts`, [local sessions](local-dorks.md)): the Worker creates, pauses, resumes and
   deletes a local session's box here through the relay; each box is a folder and one bridge process with the s2 transport.

Runtime: Bun (`bun:sqlite`, `Bun.serve`), compiled with `bun build --compile` into one sidecar binary per target, with the bridge
bundle embedded (`snapshot/embedded.bun.ts`). The code under `apps/server/src` is runtime-neutral except `main.ts`: the SQLite
adapter picks `bun:sqlite` under Bun and `node:sqlite` under Node 24, so the unit tests run under Vitest on Node. The process is a
stack of Effect Layers (`server.ts`, `listeners.ts`, `main.ts`): config, database and hub, the app, the UI listener and the relay
link. SIGTERM, SIGINT and the parent watch (`DORKS_PARENT_PID`) close it in reverse. The database keeps every table older releases
made (`migrations.ts` is append-only); the companion uses `settings`, `meta` and `mac_boxes`.

Configuration: [env.md](env.md). On start the server prints one JSON line for its supervisor, `{"ready":true,"ui":"http://127.0.0.1:4747"}`.

### Companion API (loopback HTTP)

Auth: `Authorization: Bearer <owner token>` on everything but `GET /api/health` (`/api/live` also accepts `?access_token=`). A
request whose `Host` is not loopback is refused (DNS rebinding); CORS allows only `DORKS_UI_ORIGINS`. Errors are `{"error": AppError}`
(`packages/shared/src/errors.ts`) with a matching status (`invalid` 400, `forbidden` 401, `not_found` 404, `conflict` 409,
`limit`/`rate_limited` 429, `not_configured` 412, other 500).

| Method and path | Body / query | Result |
|---|---|---|
| `GET /api/health` | no auth | `{ok: true}` |
| `GET /api/settings` | | The client's `Settings` (`packages/client/src/types.ts`): `localAlwaysAllow`, and fixed values for the fields every server answers with |
| `PUT /api/settings` | `{localAlwaysAllow}` | `{}`; any other field is `invalid` |
| `GET /api/live` | | Server-Sent Events: `{"t":"hello","now"}` on connect, `{"t":"settings"}` when this computer's settings, local access, link or account change; a `: ping` comment every 20 s |
| `GET /api/cloud` | | `{cloudUrl, user}`: the signed-in account, or null |
| `POST /api/cloud/sign-in` | | `{url}`: the site's sign-in page with a one-time `state`, for the default browser |
| `POST /api/cloud/sign-in/finish` | `{code, state}` | `{cloudUrl, user}`, from the `dorks://auth` link. Then links the computer to the account |
| `DELETE /api/cloud/session` | | `{}`: signs out and unpairs the computer |
| `GET /api/cloud/places` | | `{orgs}`: the account's orgs, personal first |
| `POST /api/cloud/orgs` | `{name}` | A new team |
| `GET/PATCH /api/cloud/account`, `PUT/DELETE /api/cloud/account/avatar`, `DELETE /api/cloud/account/sessions[/:id]`, `PUT/DELETE /api/cloud/orgs/:id/logo` | | Settings › Account and the org's logo |
| `GET/POST /api/cloud/auth/organization/:action` | | Better Auth's organization endpoints on an allowlist (members, invitations, roles, leave, rename, delete) |
| `* /api/cloud/orgs/:id/*`, `GET /cloud/orgs/:id/images/:image` | | An org's API (`api/*`), realtime tokens (`realtime/*`), `entitlements` and `billing/*`, forwarded to the Worker; shared images without a token (the image id is the capability) |
| `GET /api/phone` | | `{cloudUrl, paired, macId, name, link, pairing}`: the relay link (Settings › This computer) |
| `GET /api/local-access` | | `{enabled, sessions: []}` |
| `PUT /api/local-access` | `{enabled}` | `{}`. Off also turns Always allow off and refuses every request |
| `DELETE /api/local-access/sessions` | | `{}`. Sessions are allowed in their own chats, on Dorks Cloud: none are kept here |
| `POST /api/local-access/remote` | `{kind, command?, cwd?, path?, reason, timeoutSeconds?, allowed?, always?}` | Relay, owner only: `{status: "ask"}`, or a run `{runId, status, ...}` ([local access](local-access.md)) |
| `GET /api/local-access/remote/:runId` | `?waitMs=` | Relay, owner only: the run, once settled or after at most 8 s |
| `POST /api/mac-boxes`, `POST /api/mac-boxes/:id/resume\|pause`, `DELETE /api/mac-boxes/:id` | `{id, env}` on create | Relay, owner only: a local session's box ([local sessions](local-dorks.md)) |

Through the relay only the last five rows are reachable, and only for the account that paired the computer.

### Security model

- Loopback only, a bearer owner token, CORS limited to configured origins, `Host` checked against DNS rebinding.
- The relay is trusted with nothing: each relayed request carries the cloud's identity token, checked against its JWKS
  (`lib/jwt.ts`), its org against the one the computer is linked in, and its user against the computer's owner.
- At rest: the account session, the relay's Mac token and each box's bridge secret are AES-GCM encrypted (`packages/core/src/crypto.ts`;
  the additional data in `apps/server/src/lib/aad.ts` binds each to its purpose); `secrets.json` is mode 600.
- A command a session runs here gets the owner's login shell and PATH without the companion's own variables, a time limit that kills
  its process group, and nothing outlives the companion. File reads never reach the data directory.

### Build and test

```sh
pnpm --filter @dorks/server test         # vp test (Vitest) on Node 24 (node:sqlite), in-memory database, fake clock and network
pnpm --filter @dorks/server typecheck
pnpm --filter @dorks/server build        # bun build --compile -> apps/server/dist/dorks-server-<target triple> (+ dorks-server for the host); `--all` for both macOS targets
```

## Live updates

### `GET /api/live` (Server-Sent Events)

The companion's stream and, for an org, the same messages from s2 (below). One stream per client. Messages are `data: <json>\n\n`; a `: ping` comment every 20 s keeps proxies open. They are **invalidations** (refetch the thing named), except a transcript's, which carries its rows. A client drops a stream that stays silent for 45 s (no message, no ping) and dials again; the `hello` that follows resyncs it.

| Message | Meaning |
|---|---|
| `{"t":"hello","now":<ms>}` | sent on connect; refetch everything you show |
| `{"t":"dorks"}` | the dork list changed (rows, order or archive state) |
| `{"t":"dork","dorkId"}` | one dork's row changed |
| `{"t":"events","dorkId","seq","events"?}` | the transcript tail is now `seq` (coalesced to at most one message per 50 ms per dork). `events` are the rows that changed, from the first one any change in the window wrote (a grown message or a new row) to the tail, as `GET events?after=` serves them: fold them in when they continue what you hold, else (and when `events` is absent: over 200 rows or 256 KB) refetch `events?after=<your last seq - 1>` |
| `{"t":"subscriptions","dorkId"}` | PR subscriptions changed |
| `{"t":"settings"}` | settings or secret names changed |
| `{"t":"snapshot"}` | the base-snapshot build changed (a step, a result); refetch `GET /api/snapshot` |
| `{"t":"builds"}` | the build list changed; refetch `GET /api/builds` |
| `{"t":"build","buildId"}` | one build, its runs, drafts or a run's log changed; refetch it, its runs and an open log |
| `{"t":"automations"}` | an automation, its runs or a watched repository changed; refetch the automations and run histories you show |

`packages/client` wraps this (`useDorks`, `useDork`, `useDorkEvents`, `useSettings`), replacing `@dorks/convex/client` and `convex/react`. An open chat folds the pushed rows in as they arrive, so a running turn costs it no reads (a browser allows 6 connections a host, and a read per streamed token queued behind slower ones). `DorksClient.start()` holds the stream and returns its release: it stays open while anything holds it (the screen's `DorksProvider`, the cloud place watching the home server while it resolves), so one part of the app letting go never closes it under another.

**Writes show at once.** A change to a dork (archive and restore, rename, delete, mark read, mode, model) and a PR merge are optimistic: the client patches the reads it has cached (the lists, the dork, the PR), sends the request, then reads them again. A patch is applied over every read that lands while it is pending, so a read the server answered before the write cannot put the old row back, and it is dropped once a read that started after the server confirmed it lands (a merge's row: once the poller has recorded it). A refused write takes its patch back and rejects, for the UI to say why. Reads also start before their screen: the app's first reads go out with the settings the connection gate waits for, a chat's row and newest page load when the pointer rests on its sidebar row, and a chat opened from the sidebar shows its row while its own read is in flight. A read less than 2 s old is not fetched again for a new subscriber, and the first `hello` of a stream does not refetch what was read since it opened. A read (GET) that has not answered in 30 s fails and is retried like any failed read, and a cloud org's token routes and s2 tail check give up after 15 s: without a bound, one request a stalled relay or a half-open socket never answered held back every later refresh of the same data. A cloud org opens without waiting on Dorks Cloud for the places: the org picked last time is remembered per home server, as the places listed it (only an org the Worker runs, or this Mac), and the places read again right after.

### Cloud orgs (s2)

A cloud workspace on either plan runs on the dorks-cloud Worker, which holds no stream open (see the [read-token routes](../apps/cloud/src/realtime/routes.ts)). The app resolves it in `apps/web/src/lib/place.ts` (`resolveTarget`) and points the client at `<home>/api/cloud/orgs/:id`: the home server forwards `api/*` to the Worker's `/v1/orgs/:id/api/*` (REST, unchanged) and `realtime/*` to `/v1/realtime/orgs/:id/*`. With `cloud` set, `@dorks/client` (`cloud-live.ts`, `s2.ts`) reads s2 instead of `/api/live`:

- **Org feed** (`POST realtime/live-token`): the same messages as `/api/live`, a local `hello` when the read opens and again after a failure.
- **An open transcript** (`POST realtime/sessions/:id/read-token`): the session's `events` stream carries the `ClientEvent`s themselves. The newest page and the read token load in parallel. The page carries the S2 cursor of its snapshot, before any unfinished multipart record, and the live read starts there. Older Workers fall back to a tail check and a REST catch-up. Reads resume after drops, refresh the token at least every 10 minutes, and send the stream's `s2-encryption-key`. A dial that has no response headers within 15 s is retried. S2 sends a `ping` on idle connections, so a read that hears nothing for 45 s reconnects. A read that ends backs off before retrying. Reads also reconnect when the network comes back or the app is shown after 10 s in the background (`reconnectAll`).
- **The session list**: the org runtime publishes only `{t: "dork", dorkId}`, so for a cloud org that also reads the lists again (once per 750 ms burst). A new session's first message is in its transcript only once the agent reads it, after the box starts: the client shows it meanwhile (`EventsFeed.show`).

`pnpm dev:mock` lists such an org when `MOCK_ORG_RUNTIME` names a dorks-cloud Worker, an org on it and a member's token (`packages/client/src/mock-cloud.ts`).

## Session API

The API the web and iPhone apps work with for an org's sessions. It began as this repository's server's; the dorks-cloud Worker now
serves it per org at `/v1/orgs/:id/api/*` (see the [session routes](../apps/cloud/src/runtime/api.ts)),
and the Mac app reaches it through the companion's `/api/cloud/orgs/:id/api/*`. The table is the contract the clients
(`packages/client`) are written against; mentions of the owner's computer, local dorks and the server's own MCP endpoint describe the
retired server.

Auth: a bearer token (SSE also accepts `?access_token=`, since `EventSource` cannot set headers). Bodies and responses are JSON. Errors are `{"error": AppError}` (see `packages/shared/src/errors.ts`) with a matching HTTP status (`invalid` 400, `forbidden` 401, `not_found` 404, `conflict`/`archived`/`deleting` 409, `limit` 429, `not_configured`/`onboarding_incomplete` 412, other 500).

IDs are UUID strings. Times are epoch milliseconds.

**Dork** (the client-visible row; box ids, session ids and secrets are never returned):
`{ id, title, repo, branch, provider: "claude"|"codex"|"opencode"|"antigravity", state, archived, preview?, previews: {port, url, title?}[], prUrl?, codexModel?, codexModelChoices?, model?, effort?, agentModel?, agentEffort?, modelChoices?, buildId, kind, location, parentId, icon?, lastActivityAt, createdAt }`
`location` is `cloud` (a sandbox) or `local` (the owner's computer, [local dorks](local-dorks.md)); a local dork's `previews` are `http://localhost:<port>/` URLs.
`state` is one of `creating | working | idle | sleeping | waking | error`. For Claude, `model`/`effort` are the session's choice (absent: the CLI's default), `agentModel`/`agentEffort` what the agent confirmed it runs (the model from its `system/init` event, the effort the bridge started it with; cleared on a change until confirmed again), and `modelChoices` the `AgentModelChoice[]` the CLI offered this account (its `initialize` answer). `previews` are the dev servers the agent showed (`show_preview` below), oldest first, at most 20; Chat details' Artifacts shows them as running previews and opens one as it appears. The URLs are public hosted ports (no token), cleared when the box is replaced. `mode` is `code` or `nerd` ([modes](modes.md); a nerd plans and runs worker dorks), `parentId` the coordinator that started a worker, else null: [crews](crew.md). `GET /api/dorks/:id` also returns `queue: {id, text, createdAt}[]`, the messages queued for when the current turn ends, oldest first, and `commands: AgentCommand[]`, the slash commands and skills the agent last offered (the list leaves both out).

| Method and path | Body / query | Result |
|---|---|---|
| `GET /api/dorks` | `?archived=true` | `Dork[]`, newest activity first, at most 200 |
| `GET /api/dorks/:id` | | `Dork` or 404 |
| `POST /api/dorks` | `{repo, message, title?, provider?, model?, effort?, buildId?, setup?, mode?, icon?, location?}` (`location`: `cloud` (default) or `local`, which only the local owner may ask for, needs Node.js and the agent's CLI on this computer (`not_configured` otherwise) and ignores `buildId`; a relayed client gets `forbidden`, [local dorks](local-dorks.md); only `mode: "code"`, the default, needs `repo`, [modes](modes.md); `provider` defaults to `claude`; Codex needs Dorks' ChatGPT sign-in; Claude's `model`/`effort` must be in `settings.claudeModels`; Codex's `model` is a model id the ChatGPT plan lists, with an optional `effort` (default `high`), stored as the session's `codexModel`; `buildId` defaults to `settings.defaultBuildId`, and needs a built image unless `setup: true`, a machine-setup session that also needs no `repo`: [builds](builds.md)) | `{id}` |
| `PATCH /api/dorks/:id` | `{title}` | `{}` |
| `GET /api/dorks/:id/properties` | | `DorkProperties` (`packages/shared/src/properties.ts`): the chat header's Properties menu. Not served by the Worker yet; the menu then shows only the chat's people and subscriptions. `workDir` (the worktree on this computer for a local dork, `~/work/<owner>/<name>` in a sandbox), `build`, the MCP servers its agent gets (the built-in `dorks`, then the owner's for its location; `signedOut` ones are held back until a sign-in) |
| `DELETE /api/dorks/:id` | | `{}` (box is destroyed in the background, then rows are purged) |
| `POST /api/dorks/:id/messages` | `{text}` | `{}`. While the agent works the message steers the running turn (Claude reads it at once), behind a lead that has the agent answer it before its next step, even while the bridge waits for that turn to end to restart the agent on a new configuration; otherwise it starts a turn |
| `POST /api/dorks/:id/queue` | `{text}` | `{queued}`. While a turn runs (`creating`, `waking`, `working`) the message waits in the dork's `queue`; each queued message goes out as its own turn when the current one ends, in the queue's order (oldest first unless reordered) (the machine's `release_queue`). A Stop holds the queue until a turn ends again. With no turn running it is sent at once (`queued: false`). At most 20 |
| `PUT /api/dorks/:id/queue` | `{ids}` | `{}`: reorders the queue (the composer's drag handle); ids no longer queued are skipped, a message `ids` leaves out keeps its place after them |
| `DELETE /api/dorks/:id/queue/:queuedId` | | `{}`: removes a queued message (the web app puts its text back in the composer) |
| `POST /api/dorks/:id/queue/:queuedId/send` | | `{}`: sends a queued message now instead. While a turn runs (`working`) it stops that turn (as `interrupt`, without holding the queue) and the message goes out as the next turn, before the rest of the queue; steering it in would leave it unread until the agent's next step. Otherwise it is sent at once |
| `POST /api/dorks/:id/interrupt` | | `{}`. Stops the running turn, and nothing starts after it: a message the agent has not read yet (Claude reads one sent during a long tool call only when the call ends) is taken back from it and sent with the next message, after a lead that says it went unread. What the turn left running in the background (a command started with `run_in_background`, or one a steer moved there) is stopped too, so its end starts no turn |
| `POST /api/dorks/:id/wake` | | `{}`: Wake up, a message's wake without the message (the machine's `wake`): a `sleeping` dork resumes, one in `error` resumes or starts a fresh box, then waits `idle` until its sleep timer. A no-op while awake; error `archived` for an archived dork |
| `POST /api/dorks/:id/sleep` | | `{}`: Stop session, the sleep timer now (the machine's `sleep`): an `idle` cloud dork with nothing in flight pauses; a `working` one is interrupted (shown as Stopped, the queue held, as with `interrupt`) and paused. A no-op otherwise and for a local dork |
| `POST /api/dorks/:id/desktop` | `{theme?: "light"\|"dark"}` | `{url}`: a fresh live view of the dork's computer for an iframe ([computer use](computer-use.md)). Never stored or logged; minted per view because Boat's URL must be opened within 10 minutes. Error `sleeping` (409) unless the dork is `working` or `idle` (this never wakes it), `timeout` (504) while the stream is still starting. |
| `POST /api/dorks/:id/debug-id` | none | `{debugId, expiresAt}`: a new debug ID for the chat (`dbg_` + 32 hex), valid 24 hours. Pasted into another chat, it lets that chat's agent read this one, read-only: [debugging](debugging.md) |
| `POST /api/dorks/:id/read` | none | `{}`; the owner read the chat. A dork is `unread: true` from the end of a turn (working → idle) until this or the owner's next message, on every device |
| `POST /api/dorks/:id/unread` | none | `{}`; Mark unread: the chat is `unread: true` again, on every device, until it is read |
| `POST /api/dorks/:id/archive` | `{archived: boolean}` | `{}` |
| `POST /api/dorks/:id/mode` | `{mode: "code"\|"nerd"}` | `{}`. Switches the session's [mode](modes.md); while the sandbox is up the bridge restarts the agent on the same session with the new mode once the current turn ends. `invalid` for a worker, `conflict` for a nerd with live workers |
| `POST /api/dorks/:id/model` | `{model: string\|null, effort: string\|null}` | `{}`. A model and effort from `modelChoices` (null: the default). Codex's pair is stored as `codexModel`; before a Codex session has reported the plan's list any well-formed id is taken. While the sandbox is up the bridge restarts the agent on the same session (Claude `--resume`, Codex `thread/resume`) once the current turn ends; asleep, the next wake uses it |
| `POST /api/dorks/:id/codex-model` | `{model, effort}` | `{}`. Restarts a Codex session paused because its model was not on the plan, on one of `codexModelChoices` |
| `GET /api/dorks/:id/files` | `?q=&limit=<1..100, default 50>` | `{files: string[], listed, truncated}`: the repository paths that best match `q` (`rankFiles`, `packages/shared/src/mentions.ts`), from the last listing the bridge sent; `listed` is false until it has sent one. The composer's `@` menu ("Mentions" below) |
| `GET /api/repo-files` | `?repo=owner/name&q=&limit=<1..100, default 50>` | `{files, listed, truncated}` like the above, for a session not started yet: the local clone of `repo` (the local owner only), else the last listing of a session in it. The new-session composer's `@` menu |
| `GET /api/dorks/:id/workspace` | | `{roots: WorkspaceRoot[]}` (`packages/shared/src/workspace.ts`): the git checkouts in the sandbox's work directory, the session's own first ("Files" below). Error `sleeping` (409) unless the dork is `working` or `idle` and its bridge is connected (this never wakes it), `timeout` (504) when the bridge does not answer |
| `GET /api/dorks/:id/workspace/tree` | `?root=` | `WorkspaceTree`: a checkout's files (tracked and untracked, not ignored, at most 20000) and their git status |
| `GET /api/dorks/:id/workspace/file` | `?root=&path=` | `WorkspaceFile`: the text and SHA-256 of a file, or only its size when it is binary or over 1 MB |
| `GET /api/dorks/:id/workspace/open` | `?path=` | `OpenedFile` (`packages/shared/src/workspace.ts`): a file the agent linked in a message ("Files" below), read-only: its text, or an image as base64 (`kind: "image"`, `mime`), or only its size when binary or over 700 KB. `path` comes back relative to the session's repository when inside it. Errors as above, `invalid` for a path it refuses |
| `GET /api/dorks/:id/workspace/changes` | | `WorkingChanges` (`packages/shared/src/workspace.ts`): the Changes tab, before and after a pull request (served by the dorks-cloud Worker, `apps/cloud/src/runtime/files.ts`). The session's checkout against `git merge-base HEAD origin/HEAD` (else HEAD), committed or not, untracked files included: each file's stats and, under 128 KB (600 KB in all), its patch; at most 300 files. The web app reads it every 4 s while the agent works and Chat details shows. Errors as above |
| `PUT /api/dorks/:id/workspace/file` | `{root, path, contents, sha?}` | `{sha, size}`: replaces an existing file's text. With `sha` (the version it was edited from) a file changed meanwhile is refused with `conflict` (409); without, it is overwritten |
| `GET /api/dorks/:id/events` | `?before=<seq>&limit=<1..200, default 50>` or `?after=<seq>` | `{events: ClientEvent[], hasMore}`. `before` (or neither) returns newest first; `after` returns ascending, inclusive of `seq > after` |
| `GET /api/dorks/:id/pr?url=` | | `PullRequestView`: one of the session's PRs read live from GitHub as the gh login (state, mergeability, checks, files with patches, comments). `url` picks it (its headline PR or any PR it has a subscription to, ended ones included); without it, the headline (the latest it opened). 404 for any other PR or without one |
| `POST /api/dorks/:id/merge-requests/:requestId` | `{merge: boolean}` | `{status: "merged"\|"queued"\|"declined"\|"failed", reason?}`: the owner answers the agent's request to merge ([autonomy](autonomy.md), "Asking to merge"); Merge merges the commit the agent asked about |
| `POST /api/dorks/:id/pr/merge` | `{method: "squash"\|"merge"\|"rebase", sha?, url?}` | `{merged, sha}`; `sha` pins the reviewed head (409 `conflict` if it moved, or GitHub refuses: conflicts, required checks or reviews) |
| `POST /api/dorks/:id/pr/ready` | `{url?}` | `{}`: marks a draft pull request ready for review (GitHub GraphQL `markPullRequestReadyForReview`); an already ready PR answers `{}`, a closed one 409 `conflict` |
| `POST /api/dorks/:id/pr/update-branch` | `{sha?, url?}` | `{}` (merges the base branch into the PR's branch) |
| `GET /api/dorks/:id/subscriptions` | | `SubscriptionView[]`: live ones, plus ended ones the session opened itself or that were merged or closed (the session's PR history); the bridge gets live ones only |
| `POST /api/dorks/:id/subscriptions` | `{repo, number}` | `{}` (user subscribe; un-stalls and resets the CI budget) |
| `DELETE /api/dorks/:id/subscriptions` | `{repo, number}` | `{}` |
| `POST /api/dorks/:id/subscriptions/resume` | `{repo, number}` | `{}` |
| `GET /api/dorks/:id/comments` | | `CommentView[]` (`packages/shared/src/comments.ts`), oldest first: the owner's comment threads on the session's running previews and the agent's replies ("Preview comments" below) |
| `POST /api/dorks/:id/comments` | `{body, anchor, port}` | `{id}`: a new thread on the preview at `port`, pointing at `anchor` (an element or a passage of text). The agent hears about it as a `notify` turn |
| `POST /api/dorks/:id/comments/:cid/replies` | `{body}` | `{id}`: the owner's reply; it opens a resolved thread again and reaches the agent like a new comment |
| `PATCH /api/dorks/:id/comments/:cid` | `{body?, resolved?}` | `{}`: edits the owner's own comment, or resolves / reopens a thread (its first comment) |
| `DELETE /api/dorks/:id/comments/:cid` | | `{}`: deletes the owner's own comment (a thread's first comment takes its replies with it) |
| `POST /api/dorks/:id/inputs/:requestId` | `{values}` or `{dismiss: true}` | `{}`: the owner's answer to an agent's request for values it uses without reading them ([secure inputs](secure-inputs.md)). Values are stored encrypted and reach only the session's bridge; no response or event carries one |
| `GET /api/settings` | | `{claudeToken, boatKey, github: {configured, login?}, boatOrg, baseSnapshotId, sleepMinutes, commentPolicy, claudeCodeMode, boxProvider, claudeModels, defaultBuildId, local: {available, reason?}, defaultLocation}`: booleans and plain values only, never secrets. `local` says whether this client may start local dorks (never a relayed one), `defaultLocation` where the composer starts (`cloud` for a client that may not). `claudeModels` is the model list a Claude agent last reported (empty before the first session), what a new session can choose from |
| `PUT /api/settings` | any subset of `{boatKey, boatOrg, claudeToken, githubConnected, baseSnapshotId, sleepMinutes, commentPolicy, claudeCodeMode, defaultLocation}` (`defaultLocation`: the local owner only) | `{}`. `claudeCodeMode` (default true) starts new Claude sessions in Code Mode; a dork keeps the value it was created with. Token fields are write-only; an empty string clears one. Provider values are checked before anything is saved: `boatKey`/`boatOrg` with the same check as `POST /api/boat/check`, `githubConnected: true` reads the GitHub CLI's login and checks it with GitHub `GET /user` (a missing or signed-out `gh` is refused too); a refusal is `invalid` (400) with Boat's or GitHub's reason in plain words, and an unreachable provider does not block the save. Saving a non-empty `boatKey` with no base snapshot (in Settings or `BASE_SNAPSHOT_ID`) queues the base-snapshot build; so does the next start, if the process stopped in between. A failed build is never retried by itself |
| `GET /api/github/repos` | `?fresh=1` reads `gh` and GitHub again | `{login, orgs, repos, auth: {state, source, missingScopes}}`: the GitHub CLI login's user (null when not connected), its organizations' logins, and the non-archived `owner/name` repositories it can see (300 most recently pushed, then a page of each organization's). `auth.state` is `ok`, `not_connected`, `gh_missing`, `gh_logged_out`, `rejected` or `unreachable`; `missingScopes` names any of `repo`, `read:org`, `workflow` the token lacks. Cached for two minutes, dropped on connect and disconnect; a problem answers empty lists. Feeds the repository picker and the sidebar's owner switcher |
| `POST /api/boat/check` | `{boatKey?, boatOrg?}` (the saved ones when omitted) | `{status: "ok"\|"invalid"\|"needs_org"\|"credit_required"\|"unreachable", message}`: asks Boat's `GET /limits` with that key (a free trial or `canStart: false` is `credit_required`), or `GET /sandboxes?limit=1` when the key lacks `account.read`; nothing is saved. Error `not_configured` (412) with no key at all |
| `GET /api/snapshot` | | the base-snapshot build status, see "Base snapshot" |
| `POST /api/snapshot/build` | `{force?: boolean}` | `202` and the same status. Starts "Prepare Boat" unless a build is running, or the snapshot is already built from this app's bridge and in use (and `force` is not set). Error `not_configured` (412) without a Boat key |
| `GET /api/secrets` | | sorted names `string[]` |
| `PUT /api/secrets/:name` | `{value}` | `{}` (`^[A-Z][A-Z0-9_]{0,63}$`, 16 KB max) |
| `DELETE /api/secrets/:name` | | `{}` |
| `GET /api/mcp-servers` | | `McpServerView[]` sorted by name: `{name, transport, url, command, args, headerNames, envNames, oauth, createdAt}`, never header or env values |
| `PUT /api/mcp-servers/:name` | `{transport: "http", url, headers?, requireOAuth?, localOnly?}` or `{transport: "stdio", command, args?, env?}` | `{oauth}`: `signed_out` when the server asks for a sign-in. Adds or replaces. `requireOAuth: true` rejects a save if sign-in discovery fails. `localOnly: true` restricts a loopback HTTP server to local sessions. A `null` header/env value keeps the saved one. Restarts awake agents once their turn ends. See [MCP servers](mcp.md) |
| `DELETE /api/mcp-servers/:name` | | `{}` |
| `POST /api/mcp-servers/:name/oauth` | `{base}` | `{url}`: the sign-in page of a server that asks for OAuth; the browser comes back to `GET /oauth/mcp/callback` (no token). See [MCP servers](mcp.md#oauth) |
| `DELETE /api/mcp-servers/:name/oauth` | | `{}`. Signs out: forgets the tokens |
| `GET /api/skills` | | `SkillView[]` sorted by name: `{name, description, source: {repo, ref, path}, sha, url, fileCount, bytes, installedAt, updatedAt}`. See [skills](skills.md) |
| `POST /api/skills/resolve` | `{source}` | `SkillResolution`: `{repo, ref, sha, skills: {name, description, path, fileCount, bytes, installed}[], requested}`. `source` is what the owner pasted: `owner/repo`, a github.com URL or an `npx skills add` command. Reads GitHub as the gh login; nothing is saved |
| `POST /api/skills` | `{source, skills: string[]}` | `{installed}`. Downloads the source again and saves the named skills (all of them when it holds one); a skill of the same name is replaced. Awake Claude agents sync without a restart |
| `POST /api/skills/:name/update` | | `{updated}`: downloads the skill again from its repository and ref |
| `DELETE /api/skills/:name` | | `{}` |
| `GET/POST /api/builds`, `GET/PATCH/DELETE /api/builds/:id`, `PUT /api/builds/:id/default`, `PUT/DELETE /api/builds/:id/vars/:name`, `GET/POST /api/builds/:id/runs`, `GET /api/builds/:id/runs/:runId/log`, `POST /api/builds/:id/runs/:runId/cancel`, `POST /api/builds/:id/drafts/:draftId/approve\|reject` | | Builds: named machine setups, see [builds](builds.md) ("UI and API") |
| `GET/POST /api/automations`, `GET/PATCH/DELETE /api/automations/:id`, `GET/POST /api/automations/:id/runs` | | Automations: instructions an agent runs on a schedule or on repository events, each run a session; see [automations](automations.md) |

`ClientEvent` and `SubscriptionView` are the zod types in `packages/shared`. A `ship` event carries the whole `ShipView` of a merged PR's ship each time it changes; clients keep the latest per `ship.id` ([shipping](shipping.md)). A `turn_complete` carries `outcome` (`done`, `stopped` after the user's Stop, `failed`) and, for a `done` turn, `finalMessageId`: the turn's final answer, the last assistant message with no tool call after it, named by the server from the agent's stream. Clients fold the agent's work between two user messages (every turn there; a user message sent mid-turn closes the group in front of it) behind one checkpoint, "Worked for 2m 14s" (from `durationMs`), that opens its whole history, and show each turn's final answer under it, then the group's cards (ships, verifications, previews) one at a time; they never infer the final answer from position. Turns stored before these fields existed have neither. Every agent session is told this (`infra/bridge/src/guidance.ts`, as Claude's `--append-system-prompt` and Codex's `developerInstructions`), so it writes a self-contained final answer. The event log is append-only; a growing assistant message keeps **one** row whose text grows in place (same `seq`), so a client that tails must re-read from its last known `seq` inclusive.

## Bridge protocol

The bridge (`infra/bridge`) runs the agent in its box and talks to the Worker: its transcript and commands go through s2, and it calls
the Worker over HTTPS ("Transport" below). It listens on no port: nothing dials a box.

**Ops** (bridge to Worker, the `rpc` call below): `{op, args}`, answered with the result or an `AppError`. The Worker handles
these calls in [`apps/cloud/src/runtime/bridge.ts`](../apps/cloud/src/runtime/bridge.ts).

| op | args | result |
|---|---|---|
| `configure` | | the `configure` `ToBridge` frame (Claude token, shared and build variables, GitHub token, repo or `null` for a setup session, resume session) or `null` if refused. **The only place secrets are decrypted**; they exist only in this response, never stored in a command row |
| `gh_token` | | `{token}` or `null`: a current GitHub token for the box. The bridge asks again every five minutes, at once after GitHub refuses the token it holds (git's credential `erase`), and before handing git or gh a token that GitHub no longer accepts (it asks GitHub at most every 15 s) |
| `subscribe_pr` | `{repo, number, source: "auto"\|"agent"}` | `{}` (idempotent) |
| `unsubscribe_pr` | `{repo, number}` | `{}` |
| `subscriptions` | | The session's `SubscriptionView[]`. The bridge reads it when it connects and after each `subscribe_pr` or `unsubscribe_pr`, so the agent's SessionStart and Stop hooks (which describe them) never wait for it |
| `build` | `{action: "get"\|"draft"\|"run"\|"logs"\|"submit", ...}` | The agent's `machine_*` MCP tools ([builds](builds.md), "Agent tooling"), scoped to this dork's build. Never returns a secret value |
| `local` | `{action: "request"\|"wait", ...}` | The agent's `local_run`/`local_read`/`local_wait` tools: ask to run a command or read a file on the owner's computer, and wait for the answer and the result. Nothing runs unless the owner allowed the session (or every session): [local access](local-access.md) |
| `crew` | `{tool, args}` | The `dork_*` peer tools for cloud sessions on the caller's build ([crews](crew.md), "Threads"). The Worker serves create, list, get, read, send and wait |
| `codex_token` | | `{accessToken, accountId, planType}`: a fresh ChatGPT access token for a Codex dork, after Codex on the owner's computer refreshed Dorks' sign-in. Errors `not_configured` (no ChatGPT sign-in) |
| `debug` | `{action: "inspect"\|"logs"\|"transcript", debugId?, ...}` | The agent's `debug_inspect`/`debug_logs`/`debug_transcript` tools: this dork's (or, with a live debug ID, another dork's) state, private diagnostics log, sandbox seen from the provider and transcript, scrubbed of secrets. Errors `forbidden` (unknown or expired debug ID): [debugging](debugging.md) |
| `mcp_token` | `{name, stale?}` | `{authorization, expiresAt}`: a current access token for an OAuth MCP server, refreshed when about to expire or when `stale` (the token the server just refused) is still the saved one. Errors `not_configured` (not signed in, or the grant is gone) |
| `skill` | `{name}` | `{name, digest, files: {path, data (base64), exec?}[]}`: one of the owner's skills, fetched when `configure` lists a digest the box does not have ([skills](skills.md)) |
| `show_preview` | `{port, title?, localhost?, via?}` | `{port, url, title?}`. The agent's `preview_show` MCP tool (bridge RPC `preview.show`). The box provider hosts the port (Boat `POST /host`, public; see [Boat](boat.md#hosted-ports)) and the URL is stored in the dork's `previews` (one per port, the newest replaces). `via` is the bridge's preview proxy in front of `port` (below, "Preview proxy"): the provider then hosts `via`, on loopback, and the preview is still listed under `port`; an older bridge sends none and its port is hosted directly. Errors `invalid` (bad or reserved port), `sleeping` (no box), `not_configured`, `failed` |
| `feedback` | the `feedback_send` arguments ([feedback](feedback.md)) | Files the report as an issue in `DORKS_FEEDBACK_REPO` (default `handlemotion/dorks`) with the owner's GitHub login, scrubbed of the dork's secrets. Answers `{url, number}`. Errors `invalid`, `rate_limited` (5 an hour per dork), `not_configured` (GitHub not connected), `github_error` |
| `comment` | `{action: "list" \| "reply" \| "resolve", id?, body?, all?}` | The comment_* MCP tools ("Preview comments"): `list` answers `{text}`, the open threads (all with `all`) as the agent reads them; `reply` and `resolve` write as the agent. Errors `invalid`, `not_found` |
| `ship` | `{action: "verify", repo, number, ok, note}` | `{text}`. The agent's `ship_verify` MCP tool: its check of a merged PR's live deployment, recorded on the session's ship that waits for one ([shipping](shipping.md), "The agent"). Errors `invalid`, `not_found` (no ship waiting) |


**Calls** (Worker to bridge, the Files tab): `{"t":"call","id":<n>,"op":"fs.roots"|"fs.tree"|"fs.read"|"fs.write"|"fs.open","args":{...}}`, answered by `{"t":"ret","id":<n>,"ok":true,"result":...}` or `{"t":"ret","id":<n>,"ok":false,"error":{code,message}}` (`invalid`, `not_found`, `conflict`, else `failed`).

`push` frames, `ToBridge`, `FromBridge` and `CommandFrame` are the zod types in `packages/shared/src/bridge.ts`. For Claude, `configure` carries `model`/`effort` when chosen; the bridge sends the CLI an `initialize` control request and relays its model list as an `agent_models` frame (`{models: AgentModelChoice[], effort}`), and passes the `model` of `system/init` through. `configure` lists the owner's skills as `skills: {name, digest}[]`; the bridge writes changed ones into `~/.claude/skills` before it starts the agent, and a change to them alone never restarts it ([skills](skills.md)). On a build with services, `configure` carries them as `services: BuildService[]`, what the agent's `service_start` can start ([services](services.md)). A `configure` whose model or effort changed restarts the CLI on the same session after the current turn. Codex signs in with Dorks' own ChatGPT sign-in when there is one (`configure` carries `codexAuth`, a current access token; the `codex_token` rpc returns a fresh one, [Boat](boat.md)); `codex_issue` becomes an error event, `agent_models` carries the plan's models with their efforts (as for Claude), and `codex_models` lists the usable ones when the chosen model is not on the plan. While a dork's title is still its first message (`title_source = 'message'`), `configure` carries that message as `nameFrom`: the bridge asks a light model beside the agent (Haiku through `claude -p`, or a `luna`/mini Codex model on a side thread) for a 5–7 word name and sends a `title` frame; the Worker applies it only over the placeholder, never over a name the user typed.


### Agents

Every agent speaks Claude Code's stream-json to the bridge's core; the other adapters translate (`infra/bridge/src/codex.ts`, `opencode.ts`,
`antigravity.ts`, `devin.ts`). Antigravity and Devin run as their CLIs' Agent Client Protocol servers (`agy acp`, `devin acp`; `acp.ts`):
`session/prompt` per turn, a second one to steer, `session/cancel` to stop. Codex runs as `codex app-server` (JSON-RPC on stdio), one thread per dork:

| | Claude Code | Codex |
|---|---|---|
| Steering | the user's message goes in with `priority: "now"` and a human origin: read at once in the running turn (running commands move to the background, an answer being written is cut short); a PR notification is read at the next tool call; a Stop cancels one not read yet (`cancel_queued`) and ends the background tasks (`stop_task`) | `turn/steer` into the running turn (a turn that ended as it was sent gets the message as the next turn, unless a Stop takes it back) |
| Queue, notifications | the server's queue and `notify` go out at turn boundaries | the same |
| Done gates (verify, ship, brevity) | `Stop` hook | the bridge calls `hook.stop` on `turn/completed`; the judge is the plan's lightest model on an ephemeral thread |
| PR follow-up | `PostToolUse` hook | every finished `commandExecution` |
| Briefing | `SessionStart` hook | a `<system-reminder>` input item on the first turn after a start, resume or compaction |
| Instructions | `--append-system-prompt` | the thread's `developerInstructions` (final answer, skills, crew role, computer) |
| MCP servers | `--mcp-config` | `dorks` on `-c`, the owner's as `thread/start` config; Boat's `computer` from `~/.codex/config.toml` |
| Skills | `~/.claude/skills` | the same folder as a skills root; `/skill` messages invoke one |
| Images | image blocks | `image` inputs (data URLs) |
| Tool calls | as they are | mapped onto Claude's names (`Bash`, `Edit`/`Write` with the diff, `WebSearch`, `mcp__server__tool`, the plan as `TodoWrite`) |
| Secure inputs | `PreToolUse` fills a secure-input reference in a tool's input ([secure inputs](secure-inputs.md)) | not available: Codex cannot rewrite a tool's input from outside |

Devin runs Cognition's `devin acp` over ACP v1 on stdio. The bridge opens or loads a session, translates text,
images, plans and tool updates, and publishes the session's models, thinking levels and slash commands. A user message
or PR notification can join a running turn when the CLI advertises concurrent prompts. The bridge waits for every
prompt response before it applies the done gates once. Cancellation uses `session/cancel`.

Devin receives Dorks' MCP server and the workspace servers in `session/new` or `session/load`. Its native
SessionStart, PreToolUse and PostToolUse hooks call the same bridge hooks as Claude Code. The bridge applies Stop
at the ACP prompt boundary and uses a separate summarizer session for titles and verification. Standing instructions
and synced skills use Devin's native config directory inside the session state directory. See the [Devin ACP command
reference](https://docs.devin.ai/cli/reference/commands#devin-acp) and [hook reference](https://docs.devin.ai/cli/extensibility/hooks/lifecycle-hooks).

A local Devin session uses the owner's existing CLI login. In the cloud a Devin login is always one person's own, saved in their personal workspace: Connections (there, or under Your subscriptions in a team) starts Devin's native browser authentication in a disposable Boat sandbox, and a team session uses its starter's ([boat](boat.md), "Team and personal subscriptions"). The Worker validates the pasted loopback callback against the pending attempt and retrieves the resulting CLI credentials through Boat's file API. The dialog also supports importing `credentials.toml`. The workspace encrypts the saved login and returns it only in a Devin cloud bridge's `configure`.
The bridge installs the pinned CLI in its state directory if the sandbox has no Devin CLI and writes the
credential file with mode 0600. A new base snapshot or rebuilt custom image needs the Devin-capable bridge.

All harnesses use the Dorks MCP `ask_user` tool for clarification. A call publishes a question card through the existing
tool transcript and returns immediately. Cards contain multiple-choice questions. Agents ask open-ended questions in chat. The user can choose an option, skip a question, or reply
directly in chat. Card submissions carry their reference and question text in an ordinary chat message. A direct reply settles
the latest open card.

### Final answers (yapgate)

A finished turn shows the user only its final answer, so every agent is told to write it for someone who saw nothing else: the outcome first, then what changed, how it was checked and what needs the user, briefly (`FINAL_ANSWER_GUIDANCE`, `infra/bridge/src/guidance.ts`). When any harness’s answer still runs past `YAPGATE.words` (150 words outside code blocks), the bridge attempts to condense it in a separate model session (`oneShot`), the same mechanism it uses to name the dork (`infra/bridge/src/condense.ts`): `S2Transport` reports each turn's final answer once (`onFinalAnswer`), and an accepted rewrite goes back as a `condensed` frame, which the bridge writes to the transcript as `answer_condensed {messageId, text}` and sends as the session's preview. A rewrite is thrown away when it is not at most three quarters as long, or drops an image, a fenced code block or a GitHub PR, issue or commit link. The agent's own text stays in the transcript and in its context; the web app shows the condensed text first with **Show full answer** under it (`AgentText`, `apps/web/src/components/ChatBlock.tsx`). A crew worker's answers are not condensed: their reader is the coordinator.

### Transport (`S2Transport`)

Every box (a Boat sandbox, or a local session's box on the Mac) runs the bridge with `DORKS_WORKER_URL` (and `DORKS_TRANSPORT=s2`, its only transport): nothing dials it, and it listens on no port. It appends the session's transcript to s2 and tails its commands there, and calls the stateless Worker (`apps/cloud/src/runtime` and `apps/cloud/src/realtime`) over HTTPS for the rest (`infra/bridge/src/s2/`). Every call is `POST <worker>/v1/bridge/<dorkId>/<op>` with `authorization: DorksBridge <ts>.<proof>`, `proof = HMAC-SHA256(secret, "bridge|" + ts + "|" + METHOD + " " + path + " " + sha256hex(body))` (`httpProof`/`checkHttpProof` in `packages/shared/src/bridgeProof.ts`, 60 s of clock skew). Refusals are AppError bodies; `forbidden` stops the bridge, `sleeping` exits it.

| op | body | answer |
|---|---|---|
| `connect` | `{}` | `{basin, basinUrl?, streams: {events, commands}, token, tokenExpiresAt, fence, encryptionKey}`: fences `events` with a fresh token (the previous bridge's appends then get 412 and it exits), issues an s2 token for the session's prefix (append, read, check-tail; 1 h) and appends a `fetch_configure` command. The bridge's `afterBridgeSeq` is the last bseq in the stream |
| `token` | `{}` | `{token, expiresAt}`: a fresh s2 token, asked for 5 minutes before expiry and whenever s2 refuses one |
| `state` | `{frames}` | `{}`. The `push` frames other than events (`ready`, `ack`, `agent_exited`, `flushed`, `title`, `agent_models`, ...) plus what the server derives from the stream: `{t: "session", sessionId, model?}`, `turn_started`, `turn_idle`, `{t: "preview", text}`. Sent after the events before them are durable. `{frames: []}` is the heartbeat |
| `rpc` | `{op, args}` | `{result}`: the ops and shapes of "Ops" above (`configure`, `gh_token`, `subscribe_pr`, `skill`, ...) |

The bridge normalizes the agent's lines into client events itself (`@dorks/core/normalize`, plus the turn's `finalMessageId` and `stopped`) and appends them as s2 records with a fence and `match_seq_num` for exactly-once appends. `packages/shared/src/s2Records.ts` defines the record layout used by the bridge and clients and read by the Worker. A `commands` record's id is the cid (for messages also the frame's `id`) and its body a `CommandFrame`, `{t: "call", id, op, args}` (answered by a `ret` record in `events`) or `{t: "subscriptions", views}`. The bridge acks a command by appending its echo to `events`, the commit point; acks may come out of order, so every record carries the cursor (`c`, the first unacked command) and the cids acked past it (`a`). A restarted bridge delivers again what was not acked and skips duplicate cids. `pnpm --filter @dorks/bridge test s2` covers this against an in-memory s2; `test/s2-live.test.ts` runs the built bridge on a real s2 basin with real Claude, including two `kill -9`s.

### Mentions

The composer offers a menu above the box (`apps/web/src/components/ComposerMenu.tsx`): `/` as a message's first word lists the agent's skills and commands, `/` later in the message lists its skills only (a command runs only as the first word), `@` after a space (or at the start) lists the other chats on the build and searches the repository's files. Picking one writes `/name ` or `@path ` into the text; nothing else changes about the message, and the agent reads both as it would in a terminal.

- **Commands** come from Claude Code's `initialize` answer (`commands`: name, description, argument hint; skills included, their source at the end of the description, `(user)` or `(project)`). The bridge relays them as `agent_commands` and the Worker keeps them on the session. Before a session has reported any, and for a new session, the menu lists the owner's installed skills. Other agents get no `/` menu.
- **Files**: the bridge lists the working tree with `git ls-files --cached --others --exclude-standard` when the agent starts and every 15 s (`infra/bridge/src/files.ts`), and sends `files` only when the listing changed, at most 5000 paths in 180 KB (`truncated` past that). The Worker keeps the last listing per session, so the menu works while the box sleeps, and answers searches with `GET /api/dorks/:id/files`.
- **Chats**: `@` also lists the other live chats on the session's build (the ones its agent reaches with the `dork_*` tools, [crews](crew.md), "Threads"), above the files. Picking one writes `@[title](dork:id)`; the user bubble shows it as a link to that chat.
- **Codex** gets a `skill` input item for each of its skills named with `/` anywhere in a message, and the first turn waits for its skill list, so the first message can name one.

### Files

Chat details' **Files** tab (`apps/web/src/components/chat-details/Files.tsx`) browses and edits the repositories checked out in the sandbox: Pierre's editor (`@pierre/diffs`, `File` in an edit session) on the left, Pierre's file tree (`@pierre/trees`) on the right under a chooser of the checkouts. Nothing is stored by the Worker; each read is a `call` to the bridge (`infra/bridge/src/workspace.ts`), only while the box is awake.

- **Checkouts**: every git repository in the work directory, at its top or one or two levels down (`owner/name`, where the bridge clones the session's repository and a build's), so one the agent cloned beside it shows too. Each is named after its GitHub `origin`, with its branch.
- **Paths** are checked by shape (`validWorkspacePath`: relative, no `..`, nothing in `.git`) on the server and the bridge, then resolved through symlinks by the bridge, which refuses anything outside the checkout or in a `.git`. Only existing files are written, in place, so their owner and mode stay the agent user's.
- **Linked files**: a markdown link in an agent's message whose target is a path, not a URL (`[fill-doppler.md](docs/operations/fill-doppler.md)`, `[card.png](/tmp/card.png)`), is drawn as a file (`FileLink`, the link blue with a file icon); inline code never is. A click opens it in its own Chat details tab (`file:<path>`, `chat-details/FileView.tsx`) through `fs.open`: a relative path is the session's repository's, an absolute one must resolve, symlinks and all, inside the work directory or the temp directory, and the bridge refuses `.git`, its own state and socket directories, and secret-looking names (`.env` but not `.env.example`, keys, `credentials`, `.ssh`, `.aws`…). Markdown shows rendered, other text highlighted, images as images, up to 700 KB (a cloud box answers in one s2 record). The agents are told to link files this way (`FINAL_ANSWER_GUIDANCE`, `infra/bridge/src/guidance.ts`).
- **Saves** carry the SHA-256 of the version that was opened; when the agent changed the file meanwhile the save is a `conflict`, and the tab offers Reload or Overwrite. The tree is listed again every 15 s while the tab shows.

### Preview proxy

A preview is not hosted straight from the agent's dev server. On `preview.show` the bridge starts a small reverse proxy for that port (`infra/bridge/src/preview-proxy.ts`), on `127.0.0.1` and a free port, and sends that port as `via`. The proxy:

- adds `<script src="/__dorks/overlay.js">` early in the `<head>` of every HTML page loaded as a document or frame (those requests drop `Accept-Encoding`, so the page comes back uncompressed). The overlay (`infra/bridge/overlay/overlay.ts`, React Grab's primitives, bundled into the bridge by `scripts/build.mjs`) does nothing unless the page is framed. Framed, it runs the element picker inside the page and answers its parent window over `postMessage` (the protocol is at the top of `overlay.ts`: picking elements and text, comment anchor positions, area capture, the page's path). That is how Chat details' preview picker (`apps/web/src/components/PreviewBrowser.tsx`) works on a page from another origin;
- drops `X-Frame-Options` and CSP `frame-ancestors`, so the page loads in the app's frame;
- makes each request look local: `Host` is `localhost:<port>`, an `Origin` or `Referer` on the public host is rewritten to it, `X-Forwarded-*` and `Forwarded` are dropped, and a redirect to the dev server's own origin is made relative. Dev servers that check hosts or origins (Vite's `allowedHosts`, Next's dev origins and server actions) then need no setting;
- passes WebSocket upgrades (HMR) through with the same header rewrite, and every other request and response unchanged. With nothing on the port it answers 502 with a short page.

The proxies' ports are kept in `<state dir>/previews.json`: a hosted URL survives a pause, but every process stops, so the bridge listens on the same ports again when it starts. If a proxy cannot start, the bridge hosts the port directly, as before (no picker).

## Out of scope here

See [desktop](desktop.md) for the Tauri shell and [Worker setup](../apps/cloud/README.md) for the Worker bindings and local development.
