-- A member's primary dork (handlemotion/dorks docs/modes.md, "Primary dork"): the one dork per member and workspace that home opens,
-- that messages first and coordinates the rest. Set at first run (the member's first dork) and by Make primary. A row whose dork is
-- archived or deleted is passed over (src/runtime/primaryDork.ts falls back to the member's oldest live dork and stores it).
create table member_primary_dorks (
  org_id text not null references "organization"(id) on delete cascade,
  user_id text not null,
  dork_id text not null,
  updated_at integer not null,
  primary key (org_id, user_id)
);
-- Existing members: their oldest live dork (a top-level nerd they started).
insert or ignore into member_primary_dorks (org_id, user_id, dork_id, updated_at)
select s.org_id, s.created_by, s.id, s.created_at from runtime_sessions s
where s.mode = 'nerd' and s.parent_id is null and s.archived = 0 and s.deleting = 0 and s.created_by is not null
  and not exists (
    select 1 from runtime_sessions o
    where o.org_id = s.org_id and o.created_by = s.created_by and o.mode = 'nerd' and o.parent_id is null and o.archived = 0 and o.deleting = 0
      and (o.created_at < s.created_at or (o.created_at = s.created_at and o.id < s.id))
  );
