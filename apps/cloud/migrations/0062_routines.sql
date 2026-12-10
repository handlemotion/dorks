-- Routines (handlemotion/dorks docs/automations.md): every automation belongs to a dork now, which manages it from chat (its job_*
-- tools) and shows it in its Details. The Automations settings page is gone.

-- `suggested`: a dork made it with job_create and the owner has not added it yet (the routine card's Add or Dismiss). It stays paused
-- (enabled = 0) until added; Dismiss deletes it.
alter table automations add column suggested integer not null default 0;

-- When the owner last wrote to the dork (a message, or an answer on one of its cards): routines pause after ROUTINE_SILENCE_DAYS
-- without one. Started from the last activity, so no routine pauses because of this migration.
alter table runtime_sessions add column owner_said_at integer;
update runtime_sessions set owner_said_at = last_activity_at;
-- What started the dork's current turn: 'owner', or 'job' for a routine's wake. A turn a routine started that ends in a reply is an
-- unprompted message (dork_unprompted).
alter table runtime_sessions add column turn_by text;

-- Each unprompted message a dork sent, for the daily cap (MAX_UNPROMPTED_PER_DAY). Pruned as new ones come.
create table dork_unprompted (
  id text primary key,
  org_id text not null,
  dork_id text not null,
  created_at integer not null
);
create index dork_unprompted_dork on dork_unprompted (dork_id, created_at);

-- Every automation with no dork moves to its org's primary dork: the oldest top-level dork (no parent) that is not being deleted, an
-- unarchived one first. Routines a dork made already belong to it. System automations (the platform's own work, such as the
-- prod-like refresh) stay as they are, and so do automations in an org with no dork yet: they keep starting sessions, and the first
-- listing after the org has a dork adopts them (store.ts, adoptOrphans). Nothing else changes: triggers, instructions, model, effort,
-- build, runs and history all stay. A name already used by one of the primary's routines gets the automation's id after it.
-- D1 allows no temp tables: a scratch table, dropped at the end.
create table routine_owner_0062 as
select a.id as automation_id,
  (select s.id from runtime_sessions s
    where s.org_id = a.org_id and s.mode = 'nerd' and s.parent_id is null and s.deleting = 0
    order by s.archived, s.created_at, s.id limit 1) as dork_id
from automations a
where a.dork_id is null and a.system is null;

update automations
set name = substr(name, 1, 50) || ' (' || substr(id, 1, 6) || ')'
where id in (select o.automation_id from routine_owner_0062 o where o.dork_id is not null)
  and exists (
    select 1 from automations b
    where b.org_id = automations.org_id and b.id != automations.id and lower(b.name) = lower(automations.name)
      and (b.dork_id = (select o.dork_id from routine_owner_0062 o where o.automation_id = automations.id)
        or b.id in (select o2.automation_id from routine_owner_0062 o2 where o2.dork_id = (select o.dork_id from routine_owner_0062 o where o.automation_id = automations.id)))
  );

update automations
set dork_id = (select o.dork_id from routine_owner_0062 o where o.automation_id = automations.id)
where id in (select o.automation_id from routine_owner_0062 o where o.dork_id is not null);

drop table routine_owner_0062;
