-- Status-only PR updates (ready, silent approvals, merges and closes) held while a session is idle instead of waking it to reply.
-- Delivered once on the next real wake (user message or actionable notify) via `frame.held`; `delivered_at` keeps the cid as an
-- idempotency key so repeated reads (standingReady, panel merge + webhook) never re-queue an already-delivered update.
create table if not exists runtime_held_events (
  cid text primary key,
  session_id text not null,
  text text not null,
  created_at integer not null,
  delivered_at integer
);
create index if not exists runtime_held_events_session on runtime_held_events (session_id, delivered_at, created_at);
