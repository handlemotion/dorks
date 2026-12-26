# Dorks Cloud Worker

The Worker owns accounts, organizations, worker state, permissions and sandbox orchestration. It runs on Cloudflare Workers with
D1, Queues, Durable Objects, R2, Images and Email Service. Worker commands and transcripts use s2. The bridge runs the agent inside
the org's Boat sandbox or on its paired Mac. See [architecture](../../docs/architecture.md).

## Run locally

From the repository root, run `pnpm install --frozen-lockfile` and `pnpm dev`. This creates `apps/cloud/.dev.vars` with local keys
if absent, applies the D1 migrations and starts the Worker, sign-in site, companion and web app. Keep the keys stable for as long
as you keep the local database. Use `pnpm dev:cloud` after this setup if you only need the Worker.

Use `localhost` consistently so the browser can send the local authentication cookie. Enter the email code from the Worker's
local log. The desktop app can accept the `dorks://auth` link. In a web-only dev session, pass its `code` and `state` to the loopback
companion's [sign-in finish endpoint](../../docs/architecture.md#companion-api-loopback-http) with the dev owner token.

For workers, set `S2_BASIN` and `S2_ACCESS_TOKEN` to your own s2 basin and a token that can manage its streams and issue scoped
tokens. For an encrypted basin, also set a persistent random `S2_ENCRYPTION_KEK`. Set `S2_EVENTS_RETENTION_DAYS` to a retention
period your plan supports. Then connect the org's Boat account and agent credentials. Set the org's `BOAT_SNAPSHOT` to a dorks base
snapshot; the Worker installs its own bridge (built by `wrangler.jsonc`'s build command) over the box's before starting it. See [building a base snapshot](../../infra/snapshot/README.md#building-one-by-hand). To run a Boat
sandbox against a local Worker, the sandbox must be able to reach it. Use a reachable HTTPS origin and set `BETTER_AUTH_URL`
to that origin. Keep the Worker and sign-in site on the same site for browser-cookie authentication.

## Deploy your own Worker

Use a deployment-specific Wrangler config with your account's D1 database ID, queue, R2 buckets (`dorks-cloud-avatars` and
`dorks-cloud-nerd-state`), Email Service sender, Cloudflare Containers (`NerdContainer`) and Worker domain. Create the
`dorks-cloud-nerd-state` R2 bucket (`wrangler r2 bucket create dorks-cloud-nerd-state`) before the first deploy so coordinator
dorks can persist session state across sleep/wake; `wrangler deploy` builds and pushes `container/Dockerfile` automatically
(Docker is required for container builds, while `--dry-run` skips them). Keep the binding names and migration history. Set
`BETTER_AUTH_URL` to that Worker's HTTPS origin and `DORKS_WEB_ORIGIN` to your sign-in site's exact origin. Build the site with
`PUBLIC_CLOUD_URL` pointing to the Worker. Set the companion's `DORKS_CLOUD_URL` and `DORKS_SITE_URL` to those origins. The
iPhone dev app accepts `EXPO_PUBLIC_CLOUD_URL`. Store deployment secrets in Doppler and sync them to the Worker. Apply pending
D1 migrations before deploying. Keep migrations compatible with the currently running Worker.

Set local-only flags (`DEV`, `DEV_PASSWORD_SIGNIN`, `DEV_PLAN`) only for local development. The example's fake Boat endpoint
and credentials are for smoke tests. For hosted runs, configure a snapshot in the org or set `BOAT_BASE_SHARE` on your Worker
to offer your own base snapshot to its orgs.

## Production release

The Cloudflare Workers Builds trigger for `api.dorks.build` runs `pnpm run deploy` from the workspace root on `main`.
The release command finds the existing D1 database by name, applies its migrations, and uploads the Worker while preserving
its live Cloudflare variables and secrets. Run `pnpm run deploy --dry-run` to verify the generated production configuration
and bundle without contacting the account or applying migrations.

Run `pnpm run deploy --verify` to exercise the generated release bundle locally. The command bundles with the production configuration, prints the bundle's SHA-256, applies migrations to a fresh local D1 database, and starts that bundle in workerd without rebundling. Use the URL Wrangler prints to verify the behavior that changed. The service uses the example development variables and local bindings. It doesn't access the production database, queues, buckets or Cloudflare deployment. A separate production build still packages its own artifact.

Doppler's GitHub integration supplies `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and `DOPPLER_TOKEN_WORKER` to the
`production` environment on this repository. **Cloud: sync secrets** runs automatically on merges to `main` (waiting for
the Cloudflare build to finish first) and can also be dispatched manually when changing Worker secrets in Doppler.
It checks the existing names and verifies the keys used to encrypt data and sign requests before synchronizing.
The workflow requires a successful Cloudflare build for the selected revision.

Dictation included with Dorks Teams needs `DICTATION_ELEVENLABS_API_KEY` (an ElevenLabs key restricted to Speech to Text) and, for apps
from before ElevenLabs, `DICTATION_GOOGLE_API_KEY` (a Gemini API key): add them to Doppler and run the sync. Without either there is no dictation on Dorks' account
([docs/dictation.md](../../docs/dictation.md#deploying)).

Prepare a new Boat base from a checkout of the public revision with `pnpm --filter @dorks/cloud run snapshot:prepare <output-file>`.
The command verifies the new snapshot and writes its name and share code to a private file outside the repository. Add those
values to Doppler as `CLOUD_BOAT_SNAPSHOT` and `BOAT_BASE_SHARE`, then run the sync. Earlier snapshots and shares remain available.
A box always runs the deployed Worker's bridge (`src/runtime/bridgeAsset.ts`, uploaded when the box's differs), so a new base is
needed for new tools in the image, not for bridge changes; one with the current bridge only saves that upload.

## Checks

From `apps/cloud`, run `pnpm typecheck` and `pnpm test`. For HTTP checks, start a fresh local Worker with
`pnpm dev --test-scheduled` after applying migrations. Then run `pnpm smoke`, `pnpm smoke:automations` and `pnpm smoke:handoff`.
These checks use a local database and the development credentials in `.dev.vars.example`.
