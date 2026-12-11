-- Finished workers (handlemotion/dorks docs/crew.md, "Finished workers"): how long a member's dorks wait before they mark a quiet worker
-- done is one setting for the member, across all their dorks and workspaces (Settings › General), no longer one per dork.
-- null: the default (24 hours); 0: never. runtime_sessions.auto_resolve_hours (0068) is no longer read.
create table member_settings (
  user_id text primary key,
  auto_resolve_hours integer,
  updated_at integer not null
);
-- Existing members: the value their dorks held most often, the newest dork's on a tie. A dork left on the default held none and does
-- not count, so a member who never changed it keeps the default.
insert or ignore into member_settings (user_id, auto_resolve_hours, updated_at)
select created_by, auto_resolve_hours, last_at from (
  select created_by, auto_resolve_hours, max(created_at) as last_at,
    row_number() over (partition by created_by order by count(*) desc, max(created_at) desc) as pick
  from runtime_sessions
  where mode = 'nerd' and parent_id is null and created_by is not null and auto_resolve_hours is not null and deleting = 0
  group by created_by, auto_resolve_hours
) where pick = 1;
