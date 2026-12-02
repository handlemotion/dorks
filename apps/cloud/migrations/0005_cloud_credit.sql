-- Cloud credit: sandboxes on Dorks' own Boat account for orgs on the cloud plan (src/cloud-credit, docs/cloud-credit.md).
-- Times are epoch milliseconds. No foreign key to organization: when an org is deleted, the minute sweep finds its account
-- orphaned and deletes what it holds on Boat first.

-- One per org that has used cloud credit: its Boat environment and the key scoped to it (sealed).
create table cloud_credit_accounts (
  org_id text primary key,
  boat_env_id text not null,
  boat_env_name text not null,
  -- null once the org left the cloud plan (the key is revoked; the environment stays for a return)
  boat_key_id text,
  boat_key_sealed text,
  -- Metered seconds not yet a whole minute
  carry_seconds integer not null default 0,
  meter_lock integer,
  created_at integer not null,
  updated_at integer not null
);

-- The sandboxes an org's key created, and how far each has been metered.
create table cloud_sandboxes (
  sandbox_id text primary key,
  org_id text not null,
  first_seen_at integer not null,
  metered_until integer,
  gone_at integer
);
create index cloud_sandboxes_org_idx on cloud_sandboxes (org_id) where gone_at is null;

-- Whole metered minutes, one row per sweep that found any; id is the idempotency key given to billing's recordUsage.
create table cloud_usage (
  id text primary key,
  org_id text not null,
  window_start integer not null,
  window_end integer not null,
  seconds integer not null,
  minutes integer not null,
  created_at integer not null,
  reported_at integer
);
create index cloud_usage_org_idx on cloud_usage (org_id, created_at);
create index cloud_usage_unreported_idx on cloud_usage (reported_at) where reported_at is null;
