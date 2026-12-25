-- A worker sleeping until a GitHub Actions run ends (src/runtime/runWaits.ts, docs/autonomy.md "Waiting for a run"): one row per run it
-- waits for, deleted by whoever wakes it (the workflow_run webhook or the minute cron), so it is woken once.
create table runtime_run_waits (
  session_id text not null,
  org_id text not null,
  repo text not null,
  run_id integer not null,
  -- What the worker said it will do next, given back to it when it wakes.
  note text,
  created_at integer not null,
  checked_at integer not null,
  primary key (session_id, repo, run_id)
);
create index runtime_run_waits_run on runtime_run_waits (repo, run_id);
create index runtime_run_waits_checked on runtime_run_waits (checked_at);
