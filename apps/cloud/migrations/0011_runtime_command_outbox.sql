-- Commands for a session's bridge (a user message, an interrupt) written in the same batch as the transition that accepts them
-- (src/runtime/lifecycle.ts), then appended to the session's s2 command stream. A refused transition writes no row, so nothing
-- reaches the bridge; an append that failed is sent again by the minute cron (the bridge dedupes by cid).
create table runtime_command_outbox (
  cid text primary key,
  session_id text not null,
  org_id text not null,
  body text not null,
  by text not null,
  created_at integer not null,
  sent_at integer
);
create index runtime_command_outbox_unsent_idx on runtime_command_outbox (created_at) where sent_at is null;
