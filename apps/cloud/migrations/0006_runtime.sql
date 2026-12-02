-- The org runtime (docs/org-runtime.md): the sessions of teams and cloud orgs, run by this Worker. A session's events live in
-- s2 (src/realtime), not here. Times are epoch milliseconds. No foreign keys: an org's rows go when its sessions are deleted.

-- One row per session, with its lifecycle state (core/machine.ts). `version` and `last_op` make each transition a
-- compare-and-set (src/runtime/lifecycle.ts); `op_gen` numbers box operations so a superseded one's result is ignored.
create table runtime_sessions (
  id text primary key,
  org_id text not null,
  title text not null,
  provider text not null default 'claude',
  mode text not null default 'code',
  repo text,
  branch text,
  model text,
  effort text,
  build_id text,
  created_by text,
  created_by_name text,
  state text not null,
  archived integer not null default 0,
  deleting integer not null default 0,
  queued integer not null default 0,
  box_id text,
  op_gen integer not null default 0,
  preview text,
  last_error text,
  version integer not null default 0,
  last_op text,
  created_at integer not null,
  last_activity_at integer not null
);
create index runtime_sessions_org_idx on runtime_sessions (org_id, last_activity_at);

-- Durable timers (sleep, watchdog), fired by the minute cron, claimed by deleting the row at the deadline that was read.
create table runtime_timers (
  session_id text not null,
  name text not null,
  due_at integer not null,
  primary key (session_id, name)
);
create index runtime_timers_due_idx on runtime_timers (due_at);

-- Box jobs (Boat calls), written in the same batch as the transition that asked for them and sent to the Queue after it; the
-- cron sends again any not done within 15 minutes. `gen` is the session's op_gen when asked; `box_id` the box it acts on.
create table runtime_jobs (
  id text primary key,
  session_id text not null,
  kind text not null,
  gen integer not null,
  box_id text,
  created_at integer not null,
  sent_at integer,
  done_at integer,
  error text
);
create index runtime_jobs_pending_idx on runtime_jobs (created_at) where done_at is null;

-- An org's secrets for its sessions (the Claude token, a Teams org's Boat key, CLI secrets): AES-GCM envelopes (core/crypto.ts)
-- under a per-org key derived from the Worker secret ORG_SECRETS_KEK, the org and the name bound as additional data.
create table org_secrets (
  org_id text not null,
  name text not null,
  value_enc text not null,
  updated_by text,
  updated_at integer not null,
  primary key (org_id, name)
);
