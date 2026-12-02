-- Debug IDs (src/runtime/debugging.ts, handlemotion/dorks docs/debugging.md): a member copies one from a session's menu and pastes
-- it into another session of the same org, whose agent may then read this one, read-only, until it expires. Only the SHA-256 of the
-- ID is kept.
create table runtime_debug_ids (
  hash text primary key,
  session_id text not null,
  org_id text not null,
  created_by text,
  expires_at integer not null,
  created_at integer not null
);
create index runtime_debug_ids_expires_idx on runtime_debug_ids (expires_at);
