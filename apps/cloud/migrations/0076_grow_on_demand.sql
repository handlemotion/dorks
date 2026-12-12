-- Grow on demand (src/runtime/resize.ts, handlemotion/dorks docs/resize.md): a worker's box starts on its build's size, moves to a
-- bigger one when it runs short of memory and goes back when it sleeps. grow_on_demand: on (1, the default) or off for the build's
-- boxes. max_machine_type: the largest size they may reach; null: one size above machine_type.
alter table builds add column grow_on_demand integer not null default 1;
alter table builds add column max_machine_type text;
-- machine_size: the size the session's box is on now (null before its first box, and on a Mac). resizing: a resize under way, as
-- JSON {direction, from, to, since, reason, checkpointed?, resumed?}; the chat shows it as one quiet line. Cleared when the bridge
-- is ready on the new machine, or when the resize is called off.
alter table runtime_sessions add column machine_size text;
alter table runtime_sessions add column resizing text;
-- theseus' own state (packages/core/src/theseus/store.ts StateStore): one JSON document per sandbox ('sandbox:<box id>': the resize
-- in progress, the history its per-day budget and cooldown are counted from) and a lease per sandbox ('lease:<box id>').
create table runtime_resize_state (
  key text primary key,
  value text not null,
  updated_at integer not null
);
-- The time a session's box ran on each size: open (ended_at null) while it runs, closed when it is paused, resized or deleted. The
-- worker's machine usage (time and Boat cost per size) is summed from these.
create table runtime_machine_spans (
  id text primary key,
  org_id text not null,
  session_id text not null,
  box_id text not null,
  size text not null,
  started_at integer not null,
  ended_at integer
);
create index runtime_machine_spans_session on runtime_machine_spans (session_id, started_at);
create index runtime_machine_spans_open on runtime_machine_spans (ended_at, session_id);
