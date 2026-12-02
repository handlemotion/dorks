-- Automations for cloud orgs (src/automations, the same shapes as handlemotion/dorks docs/automations.md, so the app's automations
-- UI works unchanged through the UI API) and the Dorks GitHub App (src/github). Times are epoch milliseconds.

-- One row per automation. `triggers` is JSON (AutomationTrigger[]). `sched_from` is the time its schedules were last evaluated
-- from; `next_fire_at` the next schedule time after it (null: paused, or no schedule), which the minute cron reads.
create table automations (
  id text primary key,
  org_id text not null,
  mode text not null default 'code',
  name text not null,
  enabled integer not null,
  triggers text not null,
  instructions text not null,
  model text,
  effort text,
  build_id text,
  sched_from integer not null,
  next_fire_at integer,
  created_at integer not null,
  updated_at integer not null
);
create unique index automations_org_name on automations (org_id, lower(name));
create index automations_due on automations (next_fire_at) where next_fire_at is not null;

-- One row per run. `event_key` dedupes an event per automation (a webhook redelivered, a schedule time claimed twice);
-- `dork_id` is the runtime session it started (runtime_sessions.id) and outlives it. `run_by`: JSON {id, name} for Run now.
create table automation_runs (
  id text primary key,
  automation_id text not null references automations (id) on delete cascade,
  source text not null,
  event_key text,
  summary text not null,
  url text,
  repo text,
  number integer,
  dork_id text,
  run_by text,
  status text not null check (status in ('started', 'failed', 'skipped')),
  error text,
  created_at integer not null
);
create unique index automation_runs_key on automation_runs (automation_id, event_key) where event_key is not null;
create index automation_runs_recent on automation_runs (automation_id, created_at);

-- What the GitHub App's webhooks told us about each repository an org's automations watch: whether it is private.
create table automation_repos (
  org_id text not null,
  repo text not null,
  private integer,
  updated_at integer not null,
  primary key (org_id, repo)
);

-- Installations of the Dorks GitHub App, linked to an org by a member who proved (OAuth during install) that they can see the
-- installation. One installation (a GitHub account) may serve several orgs; tokens are minted per use and never stored.
create table github_installations (
  installation_id integer not null,
  org_id text not null,
  account_login text not null,
  account_type text,
  suspended_at integer,
  linked_by text,
  created_at integer not null,
  primary key (installation_id, org_id)
);
create index github_installations_org on github_installations (org_id, account_login);
