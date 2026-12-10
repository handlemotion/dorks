-- A dork configures itself from chat (src/runtime/selfConfig.ts, docs/self-config.md).
-- The owner's standing instructions for one dork: appended to its guidance at configure. NULL: none.
alter table runtime_sessions add column instructions text;

-- What a dork changed about itself, newest shown first in its Details: applied at once (its name, face, instructions), or asked first on
-- an approval card (a model change, the team's skills and MCP servers) and how that ended. `payload` is what applying it does; a
-- connection's header and variable values are sealed in `payload_enc`, never kept in the clear.
create table runtime_self_changes (
  id text primary key,
  session_id text not null,
  org_id text not null,
  -- name | face | instructions | model | skill | connection
  kind text not null,
  summary text not null,
  detail text,
  reason text,
  payload text,
  payload_enc text,
  -- applied | pending | allowed | always | denied | failed | replaced
  status text not null,
  error text,
  created_at integer not null,
  decided_at integer,
  decided_by text
);
create index runtime_self_changes_session on runtime_self_changes (session_id, created_at);

-- Always allow on an approval card: this dork may make this kind of change without asking again.
create table runtime_self_rules (
  session_id text not null,
  kind text not null,
  created_by text,
  created_at integer not null,
  primary key (session_id, kind)
);
