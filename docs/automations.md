# Automations

Code: dorks-cloud `src/automations/` (`store.ts` definitions, runs and schedules; `webhook.ts` GitHub events; `sentry.ts` the Sentry
watcher; `routes.ts` the API), `packages/core/src/schedule.ts` (time zones) and `packages/core/src/sentryWatch.ts` (Sentry), both
imported unchanged by the Worker; `apps/web/src/routes/_conn/_app/automations.tsx` (the pages), `apps/web/src/components/automations/`
(the trigger editor and templates). Wire types: `packages/shared/src/automations.ts`.

An **automation** is instructions an agent runs on its own: on a schedule, when something happens in a repository, or when Sentry sees
trouble (a new error, an error storm, a failing uptime or cron monitor). Every run starts an ordinary session with the instructions,
then a short note on what started it. Nothing about the session is special: it shows in the sidebar, sleeps, wakes, opens pull
requests and is archived like any other. Automations run on the Worker, per org, and need a paid plan (Dorks Teams or Dorks Cloud):
on another plan the API answers `plan_required` and no run starts.

## Triggers

An automation has one to ten triggers; any of them starts a run. Each names the repository the session starts in.

| Trigger | Fires | The agent is told |
|---|---|---|
| Schedule (`every`: `hour`, `day`, `weekdays`, `week` with `day`; `time` `HH:MM`; an IANA `timezone`; `repo`; optional `branch`) | At the wall-clock time in its zone, daylight saving included | The schedule, and the branch to start from |
| `pr_opened` | A pull request opened | The PR's number, title, author, URL, branch and base |
| `pr_pushed` | New commits on an open pull request (its head changed) | Same |
| `pr_merged` | A pull request merged | Same |
| `issue_opened` | An issue opened (pull requests left out) | The issue and its text, quoted as the author's, not the owner's |
| `comment` | A conversation comment on an issue or pull request | The comment, quoted the same way |
| `sentry_issue` (`project`, optional `org` and `environment`) | A new unresolved issue in the Sentry project (monitor issues left out) | The issue, its link, level, and its latest event in short (exception, in-app frames, request, release), quoted as untrusted |
| `sentry_spike` (also `threshold`, default 100) | An unresolved issue with at least `threshold` events in the last hour: an error storm that may mean downtime | Same, with the count |
| `sentry_monitor` | An uptime or cron monitor's issue becomes unresolved: a new failure, or one that came back | Same |

GitHub triggers take `authors`: only events by these logins (the PR's or issue's author, the comment's writer). Empty means anyone.
Sentry triggers take `repo` too: the repository the session works in, the code behind the project.

**Run now** runs it once by hand in the first trigger's repository, whether or not it is active. A refusal is shown where the owner
clicked; a refused automatic run is recorded in the history as failed, with the reason.

## Schedules

Each automation keeps `next_fire_at` and `sched_from`, the time its schedules were last evaluated from. The Worker's minute cron
(`fireDueSchedules`) claims a due automation with a compare-and-set on `sched_from` (two overlapping passes cannot both claim it),
then every schedule whose next time after `sched_from` has passed starts one run (`nextFire`). So a time missed while the cron did not
run starts once, never once per missed time. A run that starts more than 5 minutes after its time says so, in the history and to the
agent. A pass that throws records each run it owed as failed, with the reason. Saving the automation evaluates from the moment of the save.

## Repository events

Repository triggers come from the **Dorks GitHub App**'s webhooks (`POST /v1/github/webhook`, `src/automations/webhook.ts`), on the
accounts the org installed it on. An automation whose repository's owner has no installation shows "Install the Dorks GitHub App on
<owner>". Each event has a key (`pr_pushed:12@<sha>`, `comment:<repo>:<id>`); a run per automation per key at most, so a redelivered
webhook is a no-op and there is no catch-up polling. The payload says whether the repository is private, kept in `automation_repos`
for the page's public-repository note.

## Sentry

Sentry triggers read with the **Sentry plugin**: the `sentry` MCP server that Plugins saves from its catalog (a user auth token with
`org:read`, `project:read` and `event:read`, sent to `mcp.sentry.dev` as `Authorization: Sentry-Bearer <token>`). There is no separate
Sentry connection: the Worker opens that server's sealed values and reads the token from its `Authorization` header (any scheme), or
from a local `@sentry/mcp-server`'s `SENTRY_ACCESS_TOKEN` (with `SENTRY_HOST` for a self-hosted Sentry). A plugin signed in with OAuth
carries a token only the MCP server accepts, so the automation says to connect it with a token. The token is only ever sent to
Sentry; the agent gets the plugin's tools as it gets every plugin's (`mcp__sentry__*`).

The token's organizations come from `GET /api/0/organizations/` on sentry.io (or the self-hosted URL), each with its region
(`links.regionUrl`, so EU organizations read from `de.sentry.io`). A trigger keeps `org`, set by the project picker; a trigger without
one uses the token's only organization (and says to pick the project again when the token sees several). The shared code is
`packages/core/src/sentryWatch.ts` (connection, organizations, watches, events, the run's text), which dorks-cloud imports unchanged.

The minute cron (`sentryWatchTick`) reads each project and environment an active automation watches (`sentry_watch` per org, keyed
`<org>/<project>|<environment>`), from the organization issues list (`GET /organizations/:org/issues/?project=<id>`):

- **New issues:** `is:unresolved`, `sort=new`, the last 24 hours. An issue id not seen before is new; the ids are remembered.
- **Spikes:** `is:unresolved`, `sort=freq`, `statsPeriod=1h`: each issue's `count` is its events in that hour. An issue at or over a
  trigger's threshold fires once; it can fire again only after it has stayed under half the threshold for an hour, so one storm is one run.
- **Monitors:** `is:unresolved issue.category:[cron,uptime]`. An issue that was not on the last read is a failure.

The first read of each list is its baseline: nothing that happened before an automation watched it starts a run. For an event that
will start a run, the watcher reads the issue's latest event and gives the agent a short digest. An automation does not run again for
the same issue while its session for it works, nor within an hour. A project the token cannot read is shown on its automations, and
so is the Sentry plugin missing or holding no token.

`GET /v1/orgs/:org/api/sentry/projects` lists `{projects: [{org, slug, name, platform}]}`, every project of every organization the
token sees, for the trigger editor (`not_configured` until the Sentry plugin is saved).

## Guards

Automations act without the owner watching, so they are fenced (`matches` in `webhook.ts`, `startRun` in `store.ts`):

- **Public repositories:** anyone can open an issue or comment there, and the agent reads that text. On a public repository only events
  by listed `authors` start runs. The page says so on an automation that would otherwise listen to anyone.
- **Own comments:** comments by the App's bot or by the org's connected GitHub login never start a `comment` run.
- **Own pull requests:** a pull request on a branch one of the automation's own sessions works on never starts a run of it.
- **Own pushes:** a push to a pull request the automation ran on in the last 10 minutes, or whose session is still working, is skipped.
- **Hourly cap:** past 20 runs in an hour, further automatic runs are recorded as skipped.
- Untrusted text (issue bodies, comments; Sentry titles, culprits and event digests, which carry the app's error data) is quoted to the
  agent, at most 2,000 characters (3,000 for Sentry), and labelled as not the owner's.

## Data model

D1 (dorks-cloud migration 0007 and later): `automations` (per org: `name`, `enabled`, `triggers` JSON, `instructions`, `model`,
`effort`, `build_id`, `sched_from`, `next_fire_at`), `automation_runs` (`source`, `event_key`, `summary`, `url`, `repo`, `number`,
`dork_id`, `status` `started`/`failed`/`skipped`, `error`; the last 100 per automation are kept), `automation_repos` and
`sentry_watch`. Deleting an automation deletes its runs; the sessions they started stay.

Limits: 50 automations, 10 triggers each, 20 logins per trigger, 20,000 characters of instructions.

## UI and API

`/automations` lists automations (status, triggers, last run) and templates; `?automation=new[&template=<id>]` creates one;
`?automation=<id>` is one page: the Active switch beside its title, Run now, Save and Delete (in •••) in the header, then status facts,
the name, triggers as sentences with inline choices, instructions with the model and machine sessions use, and the run history last,
each run linking to its session and to the PR, issue or comment.

| Method and path | Body | Result |
|---|---|---|
| `GET …/api/automations` | | `AutomationView[]` by name |
| `POST …/api/automations` | `AutomationInput`: `{name, enabled?, triggers, instructions, model?, effort?, buildId?}` | `{id}` |
| `GET …/api/automations/:id` | | `AutomationView`: the definition, `nextRunAt`, `lastRun`, `recentRuns` (7 days), `problems`, `publicRepos` |
| `PATCH …/api/automations/:id` | any of `AutomationInput`, merged over the saved one (`{enabled}` pauses or resumes) | `{}` |
| `DELETE …/api/automations/:id` | | `{}` |
| `GET …/api/automations/:id/runs` | | the last 50 `AutomationRunView`s, newest first, each with its session (`null` once deleted) |
| `POST …/api/automations/:id/runs` | | `AutomationRunView`: Run now |

Live: `{"t":"automations"}` on the org's feed whenever an automation, a run or a watched repository's state changes; refetch what you show.

Members read; owners and admins create, edit, delete and Run now. The paths are under the org's API on the Worker
(`/v1/orgs/:org/api/automations*`), so `@dorks/client` and the page work unchanged.

The mock server (`pnpm dev:mock`) keeps automations in memory and supports Run now; schedules and events need the Worker. It lists
three made-up projects while a `sentry` plugin is saved (it has one to start with).
