-- Stored subscription usage snapshots and recent burn history per personal workspace (credentialOrg) and provider.
-- Populated passively by running unmodified agent CLIs (Claude Code rate_limit_event, Antigravity `agy usage --json`)
-- or on-demand via the unmodified `agy` binary in NerdContainer; never via spoofed API calls.
create table if not exists provider_usage_snapshots (
  org_id text not null,
  provider text not null,
  snapshot text not null,
  updated_at integer not null,
  primary key (org_id, provider)
);

create table if not exists provider_usage_history (
  id integer primary key autoincrement,
  org_id text not null,
  provider text not null,
  captured_at integer not null,
  session_used real,
  session_resets_at integer,
  weekly_used real,
  weekly_resets_at integer
);

create index if not exists idx_provider_usage_history_lookup
  on provider_usage_history (org_id, provider, captured_at desc);
