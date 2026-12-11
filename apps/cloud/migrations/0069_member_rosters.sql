-- The model roster (docs/roster.md): per member, which models their dorks run on and pick for their workers. One JSON roster per
-- member (packages/shared roster.ts parseRoster), across workspaces: what is available follows each workspace's connections when read.
create table member_rosters (
  user_id text primary key,
  roster text not null,
  updated_at integer not null
);

-- The kind of task the roster picked a session's model for (orchestrator, code, review, ...); null: not picked from a roster.
alter table runtime_sessions add column roster_role text;
