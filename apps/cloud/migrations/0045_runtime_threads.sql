-- Threads (src/runtime/crew.ts; handlemotion/dorks docs/crew.md, "Threads"): which session started a session with dork_create, and the
-- notes threads leave each other, kept for their hourly caps.
alter table runtime_sessions add column started_by_session text;
create index runtime_sessions_started_by_idx on runtime_sessions (started_by_session, created_at) where started_by_session is not null;
create table runtime_thread_notes (
  id text primary key,
  org_id text not null,
  from_session text not null,
  to_session text not null,
  created_at integer not null
);
create index runtime_thread_notes_from_idx on runtime_thread_notes (from_session, created_at);
