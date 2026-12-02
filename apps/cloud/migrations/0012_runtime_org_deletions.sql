-- Orgs deleted while they had runtime sessions (src/runtime/cleanup.ts): their sessions' destroy jobs still need the org's Boat key,
-- so the org's secrets are deleted by the minute cron only once its last session is gone; then this row goes too.
create table runtime_org_deletions (
  org_id text primary key,
  created_at integer not null
);
