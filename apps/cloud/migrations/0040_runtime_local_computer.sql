-- Computer use (src/runtime/local.ts; handlemotion/dorks docs/local-access.md, "Computer use"): a third request kind, `computer`, one
-- Cua Driver call on the starter's Mac. SQLite cannot change a CHECK, so the table is rebuilt with the same columns.
create table runtime_local_requests_next (
  id text primary key,
  session_id text not null,
  org_id text not null,
  user_id text not null,
  mac_id text not null,
  kind text not null check (kind in ('run', 'read', 'computer')),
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
insert into runtime_local_requests_next (id, session_id, org_id, user_id, mac_id, kind, command, cwd, path, reason, timeout_s, status, run_id, exit_code, output, truncated, error, created_at, expires_at, decided_at, decided_by, finished_at)
  select id, session_id, org_id, user_id, mac_id, kind, command, cwd, path, reason, timeout_s, status, run_id, exit_code, output, truncated, error, created_at, expires_at, decided_at, decided_by, finished_at from runtime_local_requests;
drop table runtime_local_requests;
alter table runtime_local_requests_next rename to runtime_local_requests;
create index runtime_local_requests_session_idx on runtime_local_requests (session_id, status);
