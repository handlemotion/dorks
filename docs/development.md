# Development

For working on a checkout (yours or a fork). The project does not take outside pull requests; see [CONTRIBUTING.md](../CONTRIBUTING.md).

Sessions run on the dorks-cloud Worker (`handlemotion/dorks-cloud`, its own repository), in development too: run it locally there (`pnpm dev`, `http://localhost:8787`). This repository has the clients, the Mac app's companion server and the bridge. Read [docs/architecture.md](architecture.md) first: it explains the pieces and the wire protocols, and it is the contract between the Worker, the web UI, the bridge, the companion and the desktop shell.

## Layout

| Path | What |
|---|---|
| `apps/server` | The Mac app's companion: Dorks Cloud sign-in, the relay link, local access for cloud sessions and local sessions' boxes. Bun at runtime, tests run on Node. |
| `apps/web` | The UI, a static React SPA. |
| `apps/desktop` | Tauri 2 macOS shell that supervises the companion. `shell.ts` (`@dorks/desktop/shell`) types its contract with the page. |
| `apps/mobile` | The iPhone app (Expo), a second UI for the hosted workspace ([mobile](mobile.md)). |
| `apps/site` | `dorks.build`: the marketing site (Astro, static) and the edge Worker `dorks-site` that serves it and `/docs` ([site notes](../apps/site/AGENTS.md)). The relay is `dorks-cloud` on `api.dorks.build`, in its own repository. |
| `apps/docs` | The public docs (Mintlify) at `dorks.build/docs`, deployed from `main` by `.github/workflows/mintlify.yml`. This `docs/` folder stays the internal contract. |
| `packages/core` | What the bridge and the Dorks Cloud Worker run (the Worker vendors it with `packages/shared`): lifecycle reducer, Boat sandbox and snapshot drivers, secret envelopes, bridge auth, schedules, stream normalizer, notification renderer, skill sources and tarballs, the Sentry watcher, the GitHub client. No root entry: import a module (`@dorks/core/boat`). WebCrypto and `fetch` only; its `test` runs every module in workerd. |
| `packages/client` | Typed client, live stream and React hooks for the UI API, plus an in-memory mock server. |
| `packages/shared` | Wire types shared by the Worker, bridge, companion and clients (zod), published as `@dorks/shared`. |
| `packages/ui` | shadcn-style components used by the web app. |
| `packages/release` | The Mac app's release metadata (`@dorks/release`): repository, tag and asset names, and the changelog with its parser. |
| `infra/bridge` | The agent bridge that runs in each box (a Boat sandbox, or a local session's box on the Mac). |
| `infra/snapshot` | Installer for the Boat base snapshot. |
| `scripts` | `dev.mjs` (the one-command dev loop). |

## Setup

Needs Node 24, pnpm (the version in `package.json`; `corepack enable`), and [Bun](https://bun.sh) to run the companion. The desktop app also needs Rust (see [docs/desktop.md](desktop.md)). No account or secret is needed to install, test or build.

```sh
pnpm install
```

## Dev loop

```sh
pnpm dev                 # the companion server + web with HMR, against a local Worker (http://localhost:8787); prints the URL to open
pnpm dev:web             # only the web app (http://localhost:3000)
pnpm dev:mock            # web plus an in-memory mock server, no Worker needed
pnpm dev:desktop         # the Tauri app (builds the companion and web UI into it)
```

`pnpm dev` runs the companion (`apps/server`) with `DORKS_CLOUD_URL=http://localhost:8787` (set it to use another Worker) and the web
app with its launch URL. Sign in to Dorks Cloud from the app to work on an org's sessions; they run on the Worker. It keeps the
companion's data in `.dev-data` (git-ignored); delete it for a clean start. It uses a fixed, dev-only owner token
(`dev-owner-token`), so no secret or `.env` is needed. Port `0` picks a free port (`DORKS_UI_PORT=0`). Every variable is in
[docs/env.md](env.md). Outside `pnpm dev` the owner token is generated into `<data dir>/secrets.json`.

## Tests

```sh
pnpm check                                       # vp check: format check + Oxlint (`complexity` is an error); config in the root vite.config.ts
pnpm typecheck                                   # every package
pnpm test                                        # every package that has tests
pnpm --filter @dorks/server test                 # the companion (relay admission, local access, account, link), in-memory SQLite
pnpm --filter @dorks/client test                 # the live-feed client logic (SSE, tailing, optimistic send)
pnpm --filter @dorks/bridge test                 # the bridge
```

The JS toolchain is [Vite+](https://viteplus.dev) (`vite-plus`, the `vp` CLI): `vp dev` / `vp build` for the web app, `vp test` (Vitest) for every package's tests, `vp lint` / `vp check` for linting. Import test helpers from `vite-plus/test` and config helpers from `vite-plus`, not `vitest` or `vite` (a lint rule enforces it). `vp fmt` formats code in the house style (Markdown and the vendored shadcn files excepted) and `pnpm check` fails on unformatted files; run `pnpm fmt` before you commit. Its version is pinned once in the `catalog` in `pnpm-workspace.yaml`.

Prefer tests that run the real code path over mocks: the companion's tests run its real API on an in-memory database.

CI (`.github/workflows/ci.yml`) runs lint, typecheck and tests; `desktop.yml` builds the macOS app. It needs no repository secrets, so it runs on forks. Sessions end to end are tested in dorks-cloud (its e2e scripts start this repository's companion as the Mac).

## Companion code: Effect on Hono

- **HTTP**: Hono is the HTTP layer (routing, CORS, owner-token auth, SSE). Each route is an Effect program
  (`apps/server/src/http/route.ts`): it decodes its body with `Schema`, calls services through `AppEnv`, and fails with a typed
  `ApiError` that becomes the `{ error: { code, message } }` answer. A service's `AppFail` maps to `ApiError`; anything else is a
  defect, logged and answered with a generic 500.
- **App wiring** (`server.ts`, `listeners.ts`, `main.ts`): the process is a stack of Layers (config, database and hub, app, the UI
  listener under `Bun.serve`, the relay link). SIGTERM, SIGINT and the parent watch close it in reverse. `createApp` stays the plain
  constructor tests use.

## Rules

- Never print, log or commit secret values. Refer to variables by name; do not paste tokens into issues.
- Keep `docs/architecture.md` in step with API changes, and make them additive where you can: the web client, the bridge, the Worker and the desktop shell all read it.
- Never put a secret behind a `VITE_` prefix.
- Branch from `main`. Small commits, with a message that says why.
- Keep functions under Oxlint's `complexity` limit (20, `pnpm lint`): split branchy code into named helpers or handler maps rather than disabling the rule.
