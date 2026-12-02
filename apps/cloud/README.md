# Dorks Cloud Worker

The Worker owns accounts, organizations, session state, permissions and sandbox orchestration. It runs on Cloudflare Workers with
D1, Queues, Durable Objects, R2, Images and Email Service. Session commands and transcripts use s2. The bridge runs the agent inside
the org's Boat sandbox or on its paired Mac. See [architecture](../../docs/architecture.md).

## Run locally

From the repository root, install the workspace and create local secrets. Use separate random values for auth, org-secret encryption
and bridge authentication. Keep the keys stable for as long as you keep the local database.

```sh
pnpm install --frozen-lockfile
cd apps/cloud
(umask 077; sed \
  -e "s|^BETTER_AUTH_SECRET=.*|BETTER_AUTH_SECRET=$(openssl rand -base64 32)|" \
  -e "s|^ORG_SECRETS_KEK=.*|ORG_SECRETS_KEK=$(openssl rand -base64 32)|" \
  -e "s|^BRIDGE_SECRET_KEY=.*|BRIDGE_SECRET_KEY=$(openssl rand -base64 32)|" \
  .dev.vars.example > .dev.vars)
pnpm db:migrate:local
pnpm dev
```

Run the site and the Mac companion/web UI from the repository root in separate terminals. Use `localhost` consistently so the
browser can send the local authentication cookie. The site's sign-in uses the local Worker. Enter the email code from the Worker's
local log. The desktop app can accept the `dorks://auth` link. In a web-only dev session, pass its `code` and `state` to the loopback
companion's [sign-in finish endpoint](../../docs/architecture.md#companion-api-loopback-http) with the dev owner token.

```sh
PUBLIC_CLOUD_URL=http://localhost:8787 pnpm --filter @dorks/site dev --port 4321
DORKS_CLOUD_URL=http://localhost:8787 DORKS_SITE_URL=http://localhost:4321 pnpm dev
```

For sessions, set `S2_BASIN` and `S2_ACCESS_TOKEN` to your own s2 basin and a token that can manage its streams and issue scoped
tokens. For an encrypted basin, also set a persistent random `S2_ENCRYPTION_KEK`. Set `S2_EVENTS_RETENTION_DAYS` to a retention
period your plan supports. Then connect the org's Boat account and agent credentials. Set the org's `BOAT_SNAPSHOT` to a snapshot
with this checkout's bridge. See [building a base snapshot](../../infra/snapshot/README.md#building-one-by-hand). To run a Boat
sandbox against a local Worker, the sandbox must be able to reach it. Use a reachable HTTPS origin and set `BETTER_AUTH_URL`
to that origin. Keep the Worker and sign-in site on the same site for browser-cookie authentication.

## Deploy your own Worker

Use a deployment-specific Wrangler config with your account's D1 database ID, queue, R2 bucket, Email Service sender and Worker
domain. Keep the binding names and migration history. Set `BETTER_AUTH_URL` to that Worker's HTTPS origin and `DORKS_WEB_ORIGIN`
to your sign-in site's exact origin. Build the site with `PUBLIC_CLOUD_URL` pointing to the Worker. Set the companion's
`DORKS_CLOUD_URL` and `DORKS_SITE_URL` to those origins. The iPhone dev app accepts `EXPO_PUBLIC_CLOUD_URL`. Store deployment
secrets in Doppler and sync them to the Worker. Apply pending D1 migrations before deploying. Keep migrations compatible with the
currently running Worker.

Set local-only flags (`DEV`, `DEV_PASSWORD_SIGNIN`, `DEV_PLAN`) only for local development. The example's fake Boat endpoint
and credentials are for smoke tests. For hosted runs, configure a snapshot in the org or set `BOAT_BASE_SHARE` on your Worker
to offer your own base snapshot to its orgs.

Dorks' hosted service uses its private deployment configuration and workflow.

## Checks

From `apps/cloud`, run `pnpm typecheck` and `pnpm test`. For HTTP checks, start a fresh local Worker with
`pnpm dev --test-scheduled` after applying migrations. Then run `pnpm smoke`, `pnpm smoke:automations` and `pnpm smoke:handoff`.
These checks use a local database and the development credentials in `.dev.vars.example`.
