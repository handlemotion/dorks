-- The monthly allowance for production-like testing on Dorks Teams (src/prodlike/limits.ts, PLAN_CONFIG.teams.prodlike): what boxes send to Dorks' Sentry
-- project is metered hourly per org, so it can be shown and enforced. Nothing here is billed.

-- Which org a box environment belongs to: written by configure when it hands the box Dorks' DSN, so the hourly reading attributes
-- spans even after the session is gone.
create table prodlike_trace_boxes (
  box text primary key,
  org_id text not null,
  created_at integer not null
);
create index prodlike_trace_boxes_org on prodlike_trace_boxes (org_id);

-- Spans and errors an org's boxes sent in one UTC hour (hour = floor(epoch ms / 3,600,000)).
create table prodlike_trace_usage (
  org_id text not null,
  hour integer not null,
  spans integer not null,
  errors integer not null,
  recorded_at integer not null,
  primary key (org_id, hour)
);

-- The hours the sweep has read (one row each), so a failed reading is retried on the next tick and none is read twice.
create table prodlike_trace_hours (
  hour integer primary key,
  recorded_at integer not null
);
