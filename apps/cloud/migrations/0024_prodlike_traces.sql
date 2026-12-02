-- Prod-like testing, traces and the PR check (docs/prod-like-testing.md, "Traces" and "Gate").

-- Optional per-org settings for prod-like traces and the PR check; defaults apply without a row (src/prodlike/traces.ts DEFAULTS).
-- No credential: boxes report to Dorks' own Sentry project (Worker secrets). config is JSON: spanBudgetPerBoxHour,
-- tracesSampleRate, writes (load may send non-GET requests), check (post the Dorks / prod-like check run).
create table org_prodlike_settings (
  org_id text primary key,
  config text not null,
  updated_by text,
  updated_at integer not null
);

-- One A/B run of a session's base and head commits on its box (gate.ts). state: running, done. verdict: success, failure, neutral.
-- metrics is the compared table (JSON); check_run_id the GitHub check run posted for head_sha, when the App could post one.
create table prodlike_runs (
  id text primary key,
  session_id text not null,
  org_id text not null,
  repo text,
  base_sha text not null,
  head_sha text not null,
  state text not null,
  verdict text,
  metrics text,
  check_run_id integer,
  check_url text,
  created_at integer not null,
  updated_at integer not null
);
create index prodlike_runs_session_idx on prodlike_runs (session_id, created_at);
create index prodlike_runs_org_idx on prodlike_runs (org_id);
