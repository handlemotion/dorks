-- Per-session actions of cloud sessions (handlemotion/dorks apps/server's dork routes): the message queue, read state, the agent's
-- commands and model lists, fast mode. Additive only.

-- Messages a member queued for when the agent's current turn ends (POST /dorks/:id/queue), oldest first. The lifecycle releases one
-- at each turn boundary (core/machine.ts release_queue) as a user_message command, in the same batch that deletes it here.
create table runtime_queued_messages (
  id text primary key,
  session_id text not null,
  org_id text not null,
  text text not null,
  by_id text,
  by_name text,
  created_at integer not null
);
create index runtime_queued_messages_session_idx on runtime_queued_messages (session_id, created_at);

-- A Stop while messages were queued holds the queue until the stopped turn ends (apps/server's queueHold).
alter table runtime_sessions add column queue_hold integer not null default 0;
-- When the agent last finished a turn, and when a member last read the chat: unread while replied_at > read_at.
alter table runtime_sessions add column replied_at integer;
alter table runtime_sessions add column read_at integer;
-- The bridge's agent_commands (the composer's / menu), agent_models (the model menu) and codex_models (a Codex model the plan lacks), JSON.
alter table runtime_sessions add column agent_commands text;
alter table runtime_sessions add column model_choices text;
alter table runtime_sessions add column agent_effort text;
alter table runtime_sessions add column codex_model_choices text;
-- Claude's fast mode (POST /dorks/:id/model {fast}).
alter table runtime_sessions add column fast integer not null default 0;
