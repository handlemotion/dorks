# Development

For working on a checkout (yours or a fork). The project does not take outside pull requests; see [CONTRIBUTING.md](../CONTRIBUTING.md).

Dorks workspaces are hosted. The development server can run an isolated local workspace for testing. Read [docs/architecture.md](architecture.md) first: it explains the pieces and the wire protocols, and it is the contract between the server, the web UI, the bridge and the desktop shell.

## Layout

| Path | What |
|---|---|
| `apps/server` | The local server: SQLite, lifecycle machine, timers, Boat driver, GitHub poller, UI API, bridge socket. Bun at runtime, tests run on Node. |
| `apps/web` | The UI, a static React SPA. |
| `apps/desktop` | Tauri 2 macOS shell that supervises the server. `shell.ts` (`@dorks/desktop/shell`) types its contract with the page. |
| `apps/mobile` | The iPhone app (Expo), a second UI for the hosted workspace ([mobile](mobile.md)). |
| `apps/site` | `dorks.build`: the marketing site (Astro, static) and the edge Worker `dorks-site` that serves it and `/docs` ([site notes](../apps/site/AGENTS.md)). The relay is `dorks-cloud` on `api.dorks.build`, in its own repository. |
| `apps/docs` | The public docs (Mintlify) at `dorks.build/docs`, deployed from `main` by `.github/workflows/mintlify.yml`. This `docs/` folder stays the internal contract. |
| `packages/core` | What the server and the Dorks Cloud Worker both run (the Worker vendors it with `packages/shared`): lifecycle reducer, Boat sandbox and snapshot drivers, secret envelopes, bridge auth, schedules, stream normalizer, notification renderer, skill sources and tarballs, the Sentry watcher, the GitHub client. No root entry: import a module (`@dorks/core/boat`). WebCrypto and `fetch` only; its `test` runs every module in workerd. |
| `packages/client` | Typed client, live stream and React hooks for the UI API, plus an in-memory mock server. |
| `packages/shared` | Wire types shared by the server, bridge and clients (zod), published as `@dorks/shared`. |
| `packages/ui` | shadcn-style components used by the web app. |
| `packages/release` | The Mac app's release metadata (`@dorks/release`): repository, tag and asset names, and the changelog with its parser. |
| `infra/bridge` | The agent bridge that runs inside each Boat sandbox. |
| `infra/snapshot` | Installer for the Boat base snapshot. |
| `infra/bridge-sim` | Local sandbox simulator: runs one bridge process per simulated sandbox (`BOX_PROVIDER=sim`). |
| `scripts` | `dev.mjs` (the one-command dev loop) and `e2e.mjs` (the e2e runner). |

## Setup

Needs Node 24, pnpm (the version in `package.json`; `corepack enable`), and [Bun](https://bun.sh) to run the server. The desktop app also needs Rust (see [docs/desktop.md](desktop.md)). No account or secret is needed to install, test or build.

```sh
pnpm install
```

## Dev loop

```sh
pnpm dev                 # real server with simulated sandboxes + web with HMR; prints the URL to open
pnpm dev:server          # only the server and the sandbox simulator
pnpm dev:web             # only the web app (http://localhost:3000)
pnpm dev:mock            # web plus an in-memory mock server, no real server needed
pnpm dev:desktop         # the Tauri app (builds the real server and web UI into it)
```

`pnpm dev` seeds missing settings with dummy credentials and prepares a simulated snapshot, so you can open the printed URL and create a chat immediately (`acme/demo`). Replies are simulated, including when the real bridge uses the fake Claude CLI; this does not call an AI provider or GitHub. The composer supports text, image attachments (the + button, paste or drop; Claude receives them as images), agent selection and, for Claude, the model and effort the agent reports (the fake CLI and the sim offer fake models).

`pnpm dev` keeps its data in `.dev-data` (git-ignored); delete it for a clean start. It uses fixed, dev-only values for the owner token (`dev-owner-token`) and sandbox host key, so no secret or `.env` is needed. `BRIDGE_IMPL=real pnpm dev` runs the real in-box bridge with a fake Claude CLI instead of the sim bridge. Port `0` picks a free port (`DORKS_UI_PORT=0`). Every variable is in [docs/env.md](env.md).

Outside `pnpm dev` the server's owner token is generated into `<data dir>/secrets.json`. Real Boat sandboxes need nothing extra on this machine: the server dials out to each box's bridge, so there is no inbound port or public URL to set up.

## Tests

```sh
pnpm check                                       # vp check: format check + Oxlint (`complexity` is an error); config in the root vite.config.ts
pnpm typecheck                                   # every package
pnpm test                                        # every package that has tests
pnpm --filter @dorks/server test                 # the server (lifecycle, machine, bridge socket), in-memory SQLite
pnpm --filter @dorks/client test                 # the live-feed client logic (SSE, tailing, optimistic send)
pnpm --filter @dorks/bridge test                 # the bridge
pnpm e2e                                         # builds the compiled server, runs its e2e twice (sim bridge, real bridge) incl. a secret scan; needs Bun
```

The JS toolchain is [Vite+](https://viteplus.dev) (`vite-plus`, the `vp` CLI): `vp dev` / `vp build` for the web app, `vp test` (Vitest) for every package's tests, `vp lint` / `vp check` for linting. Import test helpers from `vite-plus/test` and config helpers from `vite-plus`, not `vitest` or `vite` (a lint rule enforces it). `vp fmt` formats code in the house style (Markdown and the vendored shadcn files excepted) and `pnpm check` fails on unformatted files; run `pnpm fmt` before you commit. Its version is pinned once in the `catalog` in `pnpm-workspace.yaml`.

Prefer tests that run the real code path over mocks: the server tests use the real lifecycle driver on an in-memory database.

CI (`.github/workflows/ci.yml`) runs lint, typecheck and tests and the server e2e against the compiled binary; `desktop.yml` builds the macOS app. It needs no repository secrets, so it runs on forks. If you add an environment variable the e2e needs, set a throwaway value in the workflow.

## Server code: Effect on Hono

The server is moving to [Effect](https://effect.website) (v4). New server code is written in Effect, and code you rework moves over:

- **HTTP**: Hono stays the HTTP layer (routing, CORS, owner-token auth, SSE). Each UI API route is an Effect program
  (`apps/server/src/http/route.ts`): it decodes its body with `Schema`, calls services through `AppEnv`, and fails with a typed
  `ApiError` that becomes the `{ error: { code, message } }` answer. A service's `AppFail` maps to `ApiError`; anything else is a
  defect, logged and answered with a generic 500.
- **Boat driver** (`packages/core/src/boatHttp.ts`, `packages/core/src/boat.ts`, `packages/core/src/boatSnapshots.ts`): one `BoatError`, schema-decoded responses, and shared
  `pollUntil` / `retryWhile` loops. The drivers keep their Promise interfaces (`packages/core/src/box.ts`, `packages/core/src/snapshot.ts`) by running the
  effects at that edge.
- **GitHub client and PR poller** (`packages/core/src/github.ts`, `services/poller.ts`): one `GithubError` with a `reason` (`rate_limited`,
  `not_visible`, `auth`, `http`, `network`, `timeout`, `invalid_response`) and schema-decoded responses. `pollOnce` and
  `createIssueComment` keep Promise forms for the jobs that call them.
- **Scheduler** (`lifecycle/scheduler.ts`): the timer loop is one fiber woken by a `Latch`; jobs run as fibers in a `FiberSet`.
- **Build jobs** (`services/snapshot.ts`, `services/buildRuns.ts`): each attempt is one Effect. What it holds is scoped to it: the
  build sandbox (`Effect.acquireRelease`), a detached command (`acquireUseRelease`, killed unless it exited) and a saved image whose
  build was deleted meanwhile (a finalizer), so cleanup runs however the attempt ends. A cancelled run's fiber is interrupted. The
  jobs call the driver's Effect form (`snapshotOps` in `packages/core/src/snapshot.ts`: Boat's own, else the Promise calls wrapped); interrupting
  a Boat call aborts its request.
- **Jobs** (`lifecycle/jobs.ts`): each job is an `Effect<void, JobStepError>` that the scheduler forks straight into its `FiberSet`.
  A failed step (a provider call, the database) is a `JobStepError`; box jobs turn it into `op_failed`, and one that escapes is
  logged. Services not yet on Effect are called through the `promise` step helper. `Scheduler.shutdown` stops the loop, drains
  jobs for up to 5 s, then interrupts the rest.
- **App wiring** (`server.ts`, `listeners.ts`, `main.ts`): the process is a stack of Layers (config, database and hub, app, the UI
  listener under `Bun.serve`, the bridge links, the scheduler). SIGTERM, SIGINT and the parent watch close it in reverse: scheduler and
  jobs, listeners, database. `createApp` stays the plain constructor tests use.
- **Bridge socket** (`http/bridgeWs.ts`, `services/bridge.ts`): a `BridgeSession` is a `Scope` of fibers closed with the socket (auth
  timer, a reader over an inbox `Queue`, a writer draining the outbox `Queue`, a snapshot publisher woken by a `Latch`); each rpc is
  its own fiber, started in arrival order. A refused rpc is a typed `BridgeError` (its `AppError` is the `res` error), a frame that
  ends the socket is a `Hangup` with its close code. Frame shapes stay the zod types of `packages/shared`; `decodePush` applies the
  per-call limits and parses with them. `http/bridgeLinks.ts` dials each awake box's bridge and drives it from the socket's callbacks (`open` / `onMessage` / `close`).

`Effect.runPromise` rejects with the original error, so `instanceof` checks on `BoatError`, `BoxNotFoundError` and `GithubError` keep working
across the edge.

## Rules

- Never print, log or commit secret values. Refer to variables by name; do not paste tokens into issues.
- Keep `docs/architecture.md` in step with API changes, and make them additive where you can: the web client, the bridge and the desktop shell all read it.
- Never put a secret behind a `VITE_` prefix.
- Branch from `main`. Small commits, with a message that says why.
- Keep functions under Oxlint's `complexity` limit (20, `pnpm lint`): split branchy code into named helpers or handler maps rather than disabling the rule.

## Real Claude, no Boat

To see real Claude Code work through the whole stack without a Boat account, run the real bridge locally with the real CLI:

```sh
BRIDGE_IMPL=real CLAUDE_BIN="$(command -v claude)" DORKS_E2E_ROOT=/tmp/de pnpm dev
```

Then put a real `claudeToken` in place of the dummy one with `PUT /api/settings` (from a script, never echoed). Repos come from a local
git remote (`acme/demo`), so pushes stay on this machine and `gh` is not signed in. Keep `DORKS_E2E_ROOT` short: the bridge's unix socket
lives under it and the path limit is about 108 characters. As root (a CI or cloud container), the CLI refuses `bypassPermissions`: create
an unprivileged user and add `CLAUDE_RUN_AS=<user>`, which the sim host passes to the bridge (privilege separation, as in
[infra/bridge/README.md](../infra/bridge/README.md)).

## Live chat from the web UI

To test the legacy server runtime against Boat, start it outside `pnpm dev` (which selects the simulator):

```sh
DORKS_DATA_DIR="$PWD/.context/live-data" DORKS_UI_PORT=4747 bun run apps/server/src/main.ts
pnpm dev:web
```

Open the development launch URL with `?server=http://127.0.0.1:4747&token=<URL-encoded development owner token>`.
Use a throwaway owner token configured for that server and keep the launch URL private. Vite dev removes the credentials from the
address bar and keeps them for the current browser tab. Complete onboarding:

- Boat API key (and organization id if needed), with snapshot/sandbox permissions; see [Boat](boat.md). Saving it builds the base snapshot.
- Claude token from `claude setup-token`, or Dorks' Sign in with ChatGPT for Codex.
- A GitHub CLI login with access to the test repository (or `GH_TOKEN` in the server's environment); see [GitHub](github.md).

Wait for Prepare Boat to finish, choose a real `owner/repo`, and send a small task. Check that text streams, a follow-up gets a
reply, Stop interrupts, reload preserves the transcript, and a message after idle sleep wakes the sandbox. Tokens from a Doppler
project/config can be submitted to `PUT /api/settings` by a local script without printing them; Dorks does not read Doppler token
variables itself. Deployment credentials are optional and go in Settings → Secrets only if the task needs them.
