# Dorks Cloud: plans, teams and identity

Dorks Cloud ([`apps/cloud`](../apps/cloud/README.md)) holds accounts, organizations and their workers: its Worker runs every worker
([architecture](architecture.md)). This page covers plans, roles and the identity tokens the Mac app's companion checks. The relay
protocol is in [mobile](mobile.md).

## Plans

Entitlements belong to a Better Auth **organization** (an org). Every user gets a personal org on sign-up, so a person on their own
is simply an org with one member.

| Plan (id) | Price | What it is |
|---|---|---|
| **Dorks Free** (`local`) | Free, no subscription | One member. Run workers in the cloud on your own Boat account. Bring your own AI and GitHub accounts. |
| **Dorks Teams** (`teams`) | $10/month or $96/year per org | Adds members, shared chats and real-time presence, hosted automations, and Verification with a monthly allowance for production-like testing. |

Each organization has a hosted workspace with its own workers and settings. Upgrading to Teams adds collaboration and Verification.
A downgrade keeps the owner’s hosted workspace and BYOB sandboxes, and suspends teammate access and Teams features.

`planOf` (`packages/shared/src/plans.ts`) reads the plan ids `free` as `local`, and `collab` and `cloud` as `teams`, in identity tokens and
`GET /v1/orgs` alike.

**Connecting Boat.** An owner or admin connects the organization's own Boat account with Boat's OAuth ("Sign in with Boat",
[docs.boat.dev/oauth-apps](https://docs.boat.dev/oauth-apps)), from the site's onboarding (Connect Boat) or the app's setup checklist
(Sign in), both through the Worker's `POST /v1/orgs/:orgId/api/boat/sign-in`. The Worker keeps the tokens (the org secret
`BOAT_OAUTH`), refreshes them one at a time per org, and revokes them on disconnect; a pasted API key (`BOAT_API_KEY`) still works
as the fallback. Each organization authorizes separately, and the same Boat account can be used across organizations. The Worker implements it in `apps/cloud/src/runtime/boatAuth.ts`.

**Pricing** (the numbers live in one `PLAN_CONFIG` in dorks-cloud's `src/entitlements.ts`; `GET /v1/billing/plans` serves them):

- **One flat price per org**, monthly ($10) or yearly ($96, two months free), never per seat. The first checkout comes with a
  **14-day free trial** (card required; it converts on its own unless cancelled). Only the org's owner manages billing.
- **Up to 50 members, fair use** (Free has 1). An invitation that would pass it, counting members plus open invitations, gets
  `403 MEMBER_LIMIT_REACHED` (on Free: "Dorks Free is for one person…").
- **Dictation** on Dorks' Google account ([dictation](dictation.md#included-with-dorks-teams)), once the Worker has
  `DICTATION_GOOGLE_API_KEY`. It is included and not metered; a recording runs five minutes at most. A member who saved their own
  Google API key dictates on that instead.
- **A monthly allowance for production-like testing**: 1,000,000 spans and 1,000 error events sent to Dorks' Sentry, and, only when
  Dorks hosts the org's Neon data (hosted mode), 2 GB of data and 20 compute hours. Past a limit, that part **pauses** until the 1st of
  next month (UTC); nothing is billed extra. With the org's own Neon, data is not limited. Usage is read hourly, so it lags up to an
  hour; the setup and traces views carry it as `allowance` (Settings shows it, "This month").
- **Dorks Cloud (the plan) is retired**: old subscriptions read as Teams until they end, and sandboxes always run on the org's own
  Boat account. Dorks never meters or pays for sandboxes.

`GET /v1/orgs/:orgId/entitlements` (members only) answers
`{plan: "local"|"teams", memberLimit, members, orgRuntime, periodEnd, trial: {kind: "teams_days", endsAt} | null,
prodlike: {spans, errors, hostedStorageGb, hostedComputeCuHours}}`, plus fields older apps read, always off: `cloudCredit: false,
includedMinutes: 0, usedMinutes: 0, overage: {enabled: false, capCents: 0, spentCents: 0}, maxConcurrentSandboxes: 0`.

## Workspace routing

The Mac, web and iPhone apps list the account's organizations with `GET /v1/orgs` and run each one on the Worker
(`/v1/orgs/:orgId/api/*`); `resolveTarget` in `apps/web/src/lib/place.ts` picks the org, or the companion itself when signed out
or when the org's `cloudAvailable` is false.

Signed in, the companion links the computer to the relay in the account's personal org (`cloudAccount.linkComputer`). Each time
the link opens it calls `PATCH /v1/mac`, which answers `{macId, name, orgId, kind, pairedBy?}`; the companion keeps the org in
`settings.cloud_org_id` and `pairedBy: {id, name, email}` in `settings.cloud_owner`, and treats that person as the computer's
owner. The relay may only fill these in: once known they change only by pairing again.

## Identity

The cloud signs a short-lived JWT for whoever makes a request: Better Auth's `jwt` plugin, EdDSA (Ed25519), keys published at
`<cloud>/api/auth/jwks`, 10 minutes, `iss` and `aud` both the cloud's URL (`BETTER_AUTH_URL`). Claims:

| Claim | Meaning |
|---|---|
| `sub` | The user's id |
| `name`, `email` | Who they are, for attribution and for the agent |
| `org` | The org the request is for (not the worker's active org) |
| `role` | Their role in that org: `owner`, `admin` or `member` |
| `plan` | The org's plan: `local`, `teams` or `cloud` (`free` and `collab` read as `local` and `teams`) |

The relay puts it in the `x-dorks-actor` header of every request frame it sends a Mac ([mobile](mobile.md), "Link protocol").
`GET /api/auth/token` returns the same token for the worker's active org.

## Roles

The Worker enforces roles on every request (`workspaceRole` and `can` in dorks-cloud `src/teams.ts`):

| Role | May |
|---|---|
| member | Use workers: create them, message, interrupt, archive, delete. Read settings. |
| admin, owner | Everything a member may, plus manage the org's servers and settings (`server: ["manage"]`): settings and secret writes, Boat's sign-in, imports ([move to cloud](move-to-cloud.md)), members and invitations. The owner also manages billing and may delete the org. |

### Attribution

A message carries who sent it as `by: {id, name}` (`messageCommand` in dorks-cloud `src/runtime/lifecycle.ts`), and a
worker keeps `created_by`; the web app shows a teammate's message on the left in an outlined bubble under their picture and name and the starter's initials in the sidebar.
An automation run's messages carry no `by`.

### Presence

Dorks Teams only: a client posts a heartbeat to `POST /v1/realtime/orgs/:orgId/presence` and reads the org's presence
stream from s2 with its live token (dorks-cloud `src/realtime/routes.ts`).

## The companion (`apps/server`)

`services/team.ts` decides who a request is (its **actor**) and `lib/jwt.ts` checks tokens.

- **The local owner** holds the owner token on loopback (the Mac app) and may use every companion route.
- **A relayed request** must carry `x-dorks-actor`. The companion verifies it itself: the signature against the cloud's JWKS (cached,
  fetched again every 10 minutes, or when a token names an unknown key id at most every 30 s, which covers a rotation), `exp` and
  `nbf` (30 s of skew), `iss` and `aud`, and `org` against the computer's org. It never trusts the relay: a forged or replayed header
  from a compromised relay fails the signature or the expiry. A refused token answers 403 `forbidden` with why ("This server belongs
  to another team").
- **What the relay reaches** (`remoteLocalAllowed`): only `/api/local-access/remote*` ([local access](local-access.md)) and
  `/api/mac-boxes*` ([local workers](local-dorks.md)), and only for the account that paired the computer, whatever their role.
  Encoded slashes, dot segments and malformed escapes are refused before routing.

The relay path hands the request to the companion's API with the owner token and records its actor against the `Request` object
itself (`runAs`), so no header a client sends can name an actor.
