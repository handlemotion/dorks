# Automations

Code: dorks-cloud `src/automations/` (`store.ts` definitions, runs and schedules; `webhook.ts` GitHub events; `sentry.ts` the Sentry
watcher; `standing.ts` and `jobTools.ts` standing jobs; `routes.ts` the API), `packages/core/src/schedule.ts` (time zones) and `packages/core/src/sentryWatch.ts` (Sentry), both
imported unchanged by the Worker; `apps/web/src/routes/_conn/settings/automations.tsx` (the pages, in Settings), `apps/web/src/components/automations/`
(the trigger editor and templates). Wire types: `packages/shared/src/automations.ts`.

An **automation** is instructions an agent runs on its own: on a schedule, when something happens in a repository, or when Sentry sees
trouble (a new error, an error storm, a failing uptime or cron monitor). Every run starts an ordinary session with the instructions,
then a short note on what started it, unless the automation is a [standing job](#standing-jobs), which wakes an existing dork instead. Nothing about the session is special: it shows in the sidebar, sleeps, wakes, opens pull
requests and is archived like any other. Automations run on the Worker, per org, and need a paid plan (Dorks Teams or Dorks Cloud):
on another plan the API answers `plan_required` and no run starts.

## Triggers

An automation has one to ten triggers; any of them starts a run. Each names the repository the session starts in.

Trigger fields and defaults live in the [shared schemas](../packages/shared/src/automations.ts). Repository and
Sentry payloads are untrusted context for the agent.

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

## Standing jobs

A **standing job** is an automation with a target dork (`dork_id`, a session of the same org). Its runs start no session: each one
hands the dork the job's instructions as a `notify` turn, the path crew reports and PR notifications take ([autonomy](autonomy.md)).
It is held for the dork's turn boundary and wakes the dork if it sleeps. The turn is a `<dorks-event source="job">` envelope that
names the job, the trigger (`Schedule: Every day at 09:00`, `Pull request opened in acme/app: #12 …`) and the time, in the schedule's
zone or UTC, then the run's usual context and the instructions. The dork decides whether the user needs to hear anything, and ends
its turn with one short line when nothing does.

The run is recorded in the history as usual, linked to the dork, and the dork's chat shows "Woken by the job …". Triggers are the
same as any automation's. A job's schedules and Sentry triggers may leave out the repository, since the dork already works in its
own. Owners and admins set the target through the API (`dorkId` on create or edit). The dork manages its own jobs with tools.

Each job records who made it (`made_by`): the owner through the API, or the dork with `job_create`. The dork may change and delete
only the jobs it made. `job_list` shows the owner's jobs too, marked as set up by the owner, and `job_update` and `job_delete` refuse
them (`forbidden`) with a message telling the dork to ask the owner (`ask_user`). A wake from an owner's job says the same. The
owner's API keeps full control of every job, whoever made it, and an owner's edit does not change who made it. Jobs made before
this rule count as the owner's.

| Tool | What it does |
|---|---|
| `job_list` | The caller's jobs: id, name, triggers in words, next time, instructions, which ones the owner set up, and how many wakes the last 24 hours used |
| `job_create {name, instructions, triggers, enabled?}` | A job that wakes the caller, made by the dork; triggers in the automation shapes |
| `job_update {id, name?, instructions?, triggers?, enabled?}` | One of the jobs the caller made; `enabled: false` pauses it. The owner's are refused |
| `job_delete {id}` | One of the jobs the caller made, with its run history (not its wakes). The owner's are refused |

The tools are MCP tools of the `dorks` server (`infra/bridge/src/mcp.ts`), forwarded to the Worker as the bridge op `job`. The Worker
scopes every call to the calling session: a dork never sees, changes or targets another dork's jobs, and never sets model, effort
or build. Every job a dork creates, changes or deletes is a notice in its chat naming the job and its triggers, so the owner sees it.

| Limit | Value | Past it |
|---|---|---|
| Jobs per dork | 20 (`MAX_JOBS_PER_DORK`) | `job_create` and the API refuse with `limit` |
| Jobs per org | 200 (`MAX_JOBS_PER_ORG`) | `job_create` and the API refuse with `limit` |
| Job wakes per dork in 24 hours | 48 (`MAX_JOB_WAKES_PER_DAY`), Run now not limited but counted | The run is recorded as skipped, with the reason |
| Runs per hour, the plan | As for every automation | As for every automation |

Jobs do not count toward the org's 50 automations (`MAX_AUTOMATIONS`), which counts only automations that start sessions, and
automations do not count toward the job caps. Turning an automation into a job (setting `dorkId`), or a job back into an
automation, checks the cap it moves into; moving a job to another dork checks only that dork's.

Each wake is also kept in `job_wakes` (migration 0060: the run's id, org, dork and time), and the daily cap counts those, not the
runs. A job's runs go when the job is deleted; its wakes stay until they are a day old, so deleting and recreating jobs does not
reset a dork's count. A run that could not reach its dork is not a wake.

A dork's turn whose reply is only `(pass)` or `NOTHING NEW` (the text after its last tool call, trimmed, exactly as the app's thread
reads it) does not mark the chat unread: the bridge's `turn_idle` says `quiet` and the Worker leaves `replied_at` alone. The
reply stays in the transcript, where the app draws nothing for it. Every other turn, including a failed or stopped one, marks the
chat unread as before.

A pull request on the dork's own branch never wakes its job, even before the job's first run (the "own pull requests" guard below).

A dork that is archived or deleted when a run comes fails the run with that reason and pauses the job. Run now says so where the
owner clicked. An archived dork's job can be saved only paused. A Sentry trigger of a job waits out only the hourly cooldown, not
the dork's other work.

## Guards

Automations act without the owner watching, so they are fenced (`matches` in `webhook.ts`, `startRun` in `store.ts`):

- **Public repositories:** anyone can open an issue or comment there, and the agent reads that text. On a public repository only events
  by listed `authors` start runs. The page says so on an automation that would otherwise listen to anyone.
- **Own comments:** comments by the App's bot or by the org's connected GitHub login never start a `comment` run.
- **Own pull requests:** a pull request on a branch one of the automation's own sessions works on never starts a run of it. For a
  standing job that includes its dork's branch, whether or not the job has run yet.
- **Own pushes:** a push to a pull request the automation ran on in the last 10 minutes, or whose session is still working, is skipped.
- **Hourly cap:** past 20 runs in an hour, further automatic runs are recorded as skipped.
- Untrusted text (issue bodies, comments; Sentry titles, culprits and event digests, which carry the app's error data) is quoted to the
  agent, at most 2,000 characters (3,000 for Sentry), and labelled as not the owner's.

## Data model

[Migrations](../apps/cloud/migrations) own the storage layout. [Shared schemas](../packages/shared/src/automations.ts) own the trigger shapes and limits.
A standing job's `dork_id` is on the automation and on each of its runs. Names are unique per target (0059). Who made a job is `made_by`, and a dork's wakes are in `job_wakes` (0060). Deleting an automation deletes its run history, not its wakes. The sessions it started stay.

## UI and API

`/settings/automations` lists automations (status, triggers, last run) and templates; `?automation=new[&template=<id>]` creates one;
`?automation=<id>` is one page: the Active switch beside its title, Run now, Save and Delete (in •••) in the header, then status facts,
the name, triggers as sentences with inline choices, instructions with the model and machine sessions use, and the run history last,
each run linking to its session and to the PR, issue or comment.

The [Worker routes](../apps/cloud/src/automations/routes.ts) define the API. The org feed invalidates the client's
automation view when definitions or runs change.

Members read; owners and admins create, edit, delete and Run now. The paths are under the org's API on the Worker
(`/v1/orgs/:org/api/automations*`), so `@dorks/client` and the page work unchanged.

The mock server (`pnpm dev:mock`) keeps automations in memory and supports Run now; schedules and events need the Worker. It lists
three made-up projects while a `sentry` plugin is saved (it has one to start with).
