-- Previews and ship cards for cloud sessions (src/runtime/previews.ts, src/runtime/ships.ts), as apps/server keeps them on the dork
-- (previews) and in its ships table (handlemotion/dorks docs/shipping.md).

-- A session's hosted ports (the bridge's show_preview): one per dev server port, for the box that hosted it. Only rows of the session's
-- current box are shown; a new box's record deletes the old box's rows.
create table runtime_previews (
  session_id text not null,
  port integer not null,
  url text not null,
  title text,
  box_id text not null,
  created_at integer not null,
  primary key (session_id, port)
);

-- What a session's merged PR set off on the base branch (a ship): stages and status as JSON, `poll` what the last read kept (ETags,
-- bodies, ancestry), `agent` the agent's part (deployed / ship_failed notified, its verify). `rev` makes each save a compare-and-set.
create table runtime_ships (
  id integer primary key autoincrement,
  session_id text not null,
  org_id text not null,
  repo text not null,
  number integer not null,
  url text not null,
  title text,
  base_ref text not null,
  sha text not null,
  status text not null,
  stages text not null default '[]',
  poll text,
  agent text,
  rev integer not null default 0,
  started_at integer not null,
  ended_at integer,
  unique (session_id, repo, number)
);
create index runtime_ships_open_idx on runtime_ships (repo, ended_at);
