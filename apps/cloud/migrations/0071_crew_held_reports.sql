-- Crew reports that need nothing from the coordinator (a worker's turn that only answered PR comments, reviews, a CI failure or a
-- conflict): held here instead of waking the coordinator, and delivered with the next report or note that does wake it
-- (src/runtime/crew.ts, docs/research/usage-limits.md).
create table if not exists crew_held_reports (
  cid text primary key,
  nerd_id text not null,
  text text not null,
  created_at integer not null
);
create index if not exists crew_held_reports_nerd on crew_held_reports (nerd_id, created_at);
-- What started a worker's turn is read from its commands in a time window (crew.ts turnsSince).
create index if not exists runtime_command_outbox_session on runtime_command_outbox (session_id, created_at);
