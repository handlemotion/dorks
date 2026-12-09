-- Standing jobs (handlemotion/dorks docs/automations.md, "Standing jobs").
-- `made_by`: who made the automation, 'owner' through the API or 'dork' with the dork's job_create. A dork may change or delete only
-- the jobs it made. Jobs made before this column are the owner's.
alter table automations add column made_by text not null default 'owner';

-- Each time a job woke its dork, for the daily cap (MAX_JOB_WAKES_PER_DAY). Kept apart from automation_runs, which go with their
-- job, so deleting and recreating jobs does not reset the count. `id` is the run's; rows older than a day are pruned as wakes come.
create table job_wakes (
  id text primary key,
  org_id text not null,
  dork_id text not null,
  created_at integer not null
);
create index job_wakes_dork on job_wakes (dork_id, created_at);
create index job_wakes_created on job_wakes (created_at);

-- The last day's wakes so far, from the runs that counted them until now.
insert into job_wakes (id, org_id, dork_id, created_at)
select r.id, a.org_id, r.dork_id, r.created_at from automation_runs r join automations a on a.id = r.automation_id
where a.dork_id is not null and r.dork_id = a.dork_id and r.status = 'started' and r.created_at > (unixepoch() - 86400) * 1000;
