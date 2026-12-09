-- Standing jobs (handlemotion/dorks docs/automations.md, "Standing jobs"): an automation with a target dork wakes that session with
-- a message instead of starting a new one. `dork_id` is the runtime session (runtime_sessions.id) its runs deliver to; null: each run
-- starts a session, as before. A job's runs record the same id in automation_runs.dork_id.
alter table automations add column dork_id text;
create index automations_dork on automations (dork_id) where dork_id is not null;

-- Names are unique per target, so two dorks may each keep a job called "Morning check".
drop index automations_org_name;
create unique index automations_org_name on automations (org_id, coalesce(dork_id, ''), lower(name));
