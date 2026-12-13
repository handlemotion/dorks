-- Every member has a dork (handlemotion/dorks docs/modes.md, "Base dork"): the personal profile, for workers started without one, is
-- gone. Each member's top-level workers move under their primary dork (else their oldest live one). Members with no live dork get a
-- base dork from the Worker the next time their app lists dorks (src/runtime/baseDork.ts), which moves their workers then.
-- Idempotent: it only touches workers that still have no dork, and only when their starter has a live dork to take them.
update runtime_sessions
set parent_id = coalesce(
    (select p.dork_id from member_primary_dorks p join runtime_sessions d on d.id = p.dork_id
     where p.org_id = runtime_sessions.org_id and p.user_id = runtime_sessions.created_by and d.archived = 0 and d.deleting = 0),
    (select d.id from runtime_sessions d
     where d.org_id = runtime_sessions.org_id and d.created_by = runtime_sessions.created_by and d.mode = 'nerd' and d.parent_id is null
       and d.archived = 0 and d.deleting = 0
     order by d.created_at, d.id limit 1)
  ),
  version = version + 1
where parent_id is null and mode != 'nerd' and deleting = 0 and created_by is not null
  and exists (
    select 1 from runtime_sessions d
    where d.org_id = runtime_sessions.org_id and d.created_by = runtime_sessions.created_by and d.mode = 'nerd' and d.parent_id is null
      and d.archived = 0 and d.deleting = 0
  );
