-- Durable Worker-side waits (src/runtime/waits.ts, docs/autonomy.md "Waiting without staying awake"):
-- lets a worker sleep for free until a timer fires, a Run Cloud iOS build finishes, or a peer worker ends its turn.
-- One row per wait, claimed by deleting it before waking the worker so each wait wakes at most once.
create table runtime_waits (
  id text primary key,
  session_id text not null,
  org_id text not null,
  -- 'timer' | 'simulator_build' | 'dork'
  kind text not null,
  -- Dedupe target per session+kind: timer id, Run Cloud buildId, or peer worker session id.
  target text not null,
  -- Short human-readable label shown in the UI and SessionStart context.
  label text not null,
  -- What the worker said it will do next, given back to it when it wakes.
  note text,
  -- For 'timer': when to wake. For others: give-up deadline.
  due_at integer not null,
  created_at integer not null,
  checked_at integer not null
);
create unique index runtime_waits_session_target on runtime_waits (session_id, kind, target);
create index runtime_waits_due on runtime_waits (kind, due_at);
create index runtime_waits_target on runtime_waits (kind, target);
create index runtime_waits_session on runtime_waits (session_id);
