# Routines (automations)

Code: dorks-cloud `src/automations/` (`store.ts` definitions, runs and schedules; `webhook.ts` GitHub events; `sentry.ts` the Sentry
watcher; `standing.ts` waking a dork and its limits; `jobTools.ts` the dork's job_* tools; `routes.ts` the API), `packages/core/src/schedule.ts`
(time zones) and `packages/core/src/sentryWatch.ts` (Sentry), both imported unchanged by the Worker. In the app: the routine card
(`apps/web/src/components/RoutineCard.tsx`) and the dork's Details (`DorkProfile.tsx`). Wire types: `packages/shared/src/automations.ts`;
what the dork is told about routines, beside the job_* tools' descriptions: `packages/shared/src/routines.ts`.

A **routine** is instructions a dork runs on its own: on a schedule, when something happens in a repository, or when Sentry sees
trouble (a new error, an error storm, a failing uptime or cron monitor). Every routine belongs to one dork (`dork_id`), and each run
wakes that dork with the instructions and what woke it. The dork does the work itself and starts a worker only for a repository
change that ends in a PR. The dork manages its routines from chat with its job_* tools; the owner sees them in the dork's Details,
where each can be paused, resumed or deleted. There is no Automations page any more: `/settings/automations` and `/automations`
open the routine's dork (`?automation=<id>`), or the dorks home. The table, the API paths and the types keep the older name,
automations. Routines run on the Worker, per org, and need a paid plan (Dorks Teams or Dorks Cloud): on another plan the API answers
`plan_required` and no run starts.

A routine with no dork is a leftover from before routines in an org that had no dork yet (see [Migration](#migration)): each of its
runs starts an ordinary worker with the instructions, then a short note on what started it, until a dork adopts it.

## Triggers

A routine has one to ten triggers; any of them starts a run. A repository event names its repository; a schedule or Sentry
trigger may name one for context.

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
the same issue while its worker for it works, nor within an hour. A project the token cannot read is shown on its automations, and
so is the Sentry plugin missing or holding no token.

`GET /v1/orgs/:org/api/sentry/projects` lists `{projects: [{org, slug, name, platform}]}`, every project of every organization the
token sees, for the trigger editor (`not_configured` until the Sentry plugin is saved).

## Routines and their dork

A routine's run hands its dork the instructions as a `notify` turn, the path crew reports and PR notifications take
([autonomy](autonomy.md)). It is held for the dork's turn boundary and wakes the dork if it sleeps. The turn is a
`<dorks-event source="job">` envelope that names the routine, the trigger (`Schedule: Every day at 09:00`, `Pull request opened in
acme/app: #12 …`) and the time, in the schedule's zone or UTC, then the run's usual context, the instructions, and
`ROUTINE_TURN_GUIDANCE`: do it yourself, hand a repository change to a worker, write only what is worth the owner's attention, and end
with `(pass)` when nothing is. The run is recorded in the history, linked to the dork, and the dork's chat shows "Woken by the job …".
A routine's schedules and Sentry triggers may leave out the repository, since the dork works where it needs to.

**The dork suggests, the owner adds.** `job_create` never sets a routine up silently: it saves the routine as **suggested**
(`suggested = 1`, paused, no next time) and puts a card in the chat (a `routine_suggested` event) with its name, when it runs, and
**Add** and **Dismiss**. Add (`POST …/automations/:id/decision {add: true}`) turns it on, its schedules counting from then; Dismiss
deletes it. Either way a `routine_decision` event closes the card (`added`, `dismissed`, or `withdrawn` when the dork deleted the
suggestion first). A dork cannot add its own suggestion: `job_update` keeps it paused. The owner turning it on in the API adds it too.

The dork manages every routine it owns, including the ones the owner set up before routines (`made_by` says who made it, for the
record): `job_update` changes, pauses or resumes one, `job_delete` deletes one. Each change is a notice in its chat.

| Tool | What it does |
|---|---|
| `job_list` | The caller's routines: id, name, triggers in words, suggested or paused, next time, instructions, who made it, and the last 24 hours' wakes and unprompted messages |
| `job_create {name, instructions, triggers}` | Suggests a routine for the caller: a card with Add and Dismiss; it runs only once added |
| `job_update {id, name?, instructions?, triggers?, enabled?}` | One of the caller's routines; `enabled: false` pauses it, `true` resumes it (not a suggestion) |
| `job_delete {id}` | One of the caller's routines, with its run history (not its wakes) |

The tools are MCP tools of the `dorks` server (`infra/bridge/src/mcp.ts`), forwarded to the Worker as the bridge op `job`; their
descriptions and `ROUTINE_GUIDANCE` (in the server's instructions) come from `packages/shared/src/routines.ts`. The Worker scopes
every call to the calling dork: a dork never sees, changes or targets another dork's routines, and never sets model, effort or build.

**Proactivity.** A dork that nobody reads, or that talks too much, is fenced:

| Limit | Value | Past it |
|---|---|---|
| Owner silence | `ROUTINE_SILENCE_DAYS` (14) without a message or card answer from the owner (`owner_said_at`) | The routine pauses at its next run, the run is skipped with the reason, and the chat says so. Run now still runs |
| Unprompted messages | `MAX_UNPROMPTED_PER_DAY` (6) in 24 hours, counted since the owner last wrote | Routine wakes are skipped with the reason until the owner writes or the day frees up |
| Wakes per dork in 24 hours | 48 (`MAX_JOB_WAKES_PER_DAY`), Run now not limited but counted | The run is recorded as skipped, with the reason |
| Routines per dork / per org | 20 (`MAX_JOBS_PER_DORK`) / 200 (`MAX_JOBS_PER_ORG`) | `job_create` and the API refuse with `limit` |
| Runs per hour | 20, as for every automation | Recorded as skipped |

An unprompted message is a turn a routine's wake started (`runtime_sessions.turn_by = 'job'`) that ends in a reply, kept in
`dork_unprompted` (migration 0062). It is approximate on purpose: a wake queued during the owner's own turn marks that turn too, which
only errs toward quiet. A turn whose reply is only `(pass)` or `NOTHING NEW` is no message: the bridge's `turn_idle` says `quiet`, the
Worker leaves `replied_at` alone, the chat is not marked unread, and nothing counts.

Each wake is also kept in `job_wakes` (migration 0060), and the daily wake cap counts those, not the runs: deleting and recreating
routines does not reset it. A run that could not reach its dork is not a wake. A pull request on the dork's own branch never wakes
its routine (the "own pull requests" guard below). A dork that is archived or deleted when a run comes fails the run with that
reason and pauses the routine; an archived dork's routine can be saved only paused.

## Migration

Migration 0062 gives every automation without a dork to its org's **primary dork**: the oldest top-level dork (`mode = 'nerd'`, no
parent) not being deleted, an unarchived one first (`primaryDork` in `store.ts`, until a stored `primary_dork_id` exists). Routines a
dork made already belong to it. Nothing else changes: triggers, instructions, model, effort, build, the switch, the next time, runs
and history all stay. A name the primary already uses gets the automation's id after it. The platform's own automations (`system`,
such as the prod-like refresh) stay without a dork. An org with no dork yet keeps its automations as they were, starting workers;
the first listing after it has a dork adopts them (`adoptOrphans`), and an automation created through the API with no `dorkId` goes
to the primary dork. The migration also starts `owner_said_at` from each dork's last activity, so no routine pauses because of it.

## Guards

Automations act without the owner watching, so they are fenced (`matches` in `webhook.ts`, `startRun` in `store.ts`):

- **Public repositories:** anyone can open an issue or comment there, and the agent reads that text. On a public repository only events
  by listed `authors` start runs. The API view lists such repositories (`publicRepos`).
- **Own comments:** comments by the App's bot or by the org's connected GitHub login never start a `comment` run.
- **Own pull requests:** a pull request on a branch one of the automation's own workers works on never starts a run of it. For a
  routine that includes its dork's branch, whether or not it has run yet.
- **Own pushes:** a push to a pull request the automation ran on in the last 10 minutes, or whose worker is still working, is skipped.
- **Hourly cap:** past 20 runs in an hour, further automatic runs are recorded as skipped.
- Untrusted text (issue bodies, comments; Sentry titles, culprits and event digests, which carry the app's error data) is quoted to the
  agent, at most 2,000 characters (3,000 for Sentry), and labelled as not the owner's.

## Data model

[Migrations](../apps/cloud/migrations) own the storage layout. [Shared schemas](../packages/shared/src/automations.ts) own the trigger shapes and limits.
A routine's `dork_id` is on the automation and on each of its runs. Names are unique per dork (0059). Who made it is `made_by`, and a
dork's wakes are in `job_wakes` (0060). `suggested`, `runtime_sessions.owner_said_at` and `turn_by`, and `dork_unprompted` are 0062.
Deleting a routine deletes its run history, not its wakes. The workers it started stay.

## API

The [Worker routes](../apps/cloud/src/automations/routes.ts) define the API, under the org's API on the Worker
(`/v1/orgs/:org/api/automations*`), for `@dorks/client`. The org feed invalidates the client's automation view when definitions or
runs change. Members read. Owners and admins create, edit, delete and Run now; so does the member who started the routine's dork,
which is how its Details pause and delete and its card adds or dismisses (`POST …/:id/decision {add}`).

The mock server (`pnpm dev:mock`) keeps routines in memory, supports Run now, and its dorks suggest a routine named from the ask ("Morning PR check"
for pull requests, else "Morning reminder"), its card after their reply, when told "remind me" or "every morning"; schedules and events need the Worker. It lists three made-up projects while a
`sentry` plugin is saved (it has one to start with).
