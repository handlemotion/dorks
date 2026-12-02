-- Local access for cloud sessions (src/runtime/local.ts; handlemotion/dorks docs/local-access.md, "Cloud sessions"): the agent asks to
-- run a command or read a file on the computer of the person who started the session. The request, its answer and its result live
-- here; the run itself happens on that person's Mac (mac_id), reached through its relay, where it is `run_id`. Times are epoch ms.
create table runtime_local_requests (
  id text primary key,
  session_id text not null,
  org_id text not null,
  user_id text not null,
  mac_id text not null,
  kind text not null check (kind in ('run', 'read')),
  command text,
  cwd text,
  path text,
  reason text not null,
  timeout_s integer not null,
  status text not null check (status in ('pending', 'running', 'denied', 'expired', 'done', 'failed')),
  run_id text,
  exit_code integer,
  output text,
  truncated integer not null default 0,
  error text,
  created_at integer not null,
  expires_at integer not null,
  decided_at integer,
  decided_by text,
  finished_at integer
);
create index runtime_local_requests_session_idx on runtime_local_requests (session_id, status);

-- The starter allowed this session to use their computer (Allow for this session): its later requests run without asking.
alter table runtime_sessions add column local_allowed_at integer;
