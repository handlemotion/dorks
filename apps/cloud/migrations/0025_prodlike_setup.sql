-- Prod-like testing, v1 (docs/prod-like-testing.md, "Setup"): Connect Neon, pick production, and the scrubbed parent Dorks builds and
-- refreshes in the owner's own Neon account. The box side (org_data_sources, session_db_branches) is 0022's.

-- One row per org that connected Neon. token_enc is sealed under the org's key (sealOrg, purpose prodlike-neon): JSON
-- {method: "oauth", access, refresh, expiresAt} or {method: "api_key", apiKey}. source is JSON without any credential:
-- {kind: "neon", projectId, branchId, database} or {kind: "url", projectId, database} (the project Dorks made to hold the copy), the
-- URL sealed apart (purpose prodlike-source-url). salt_enc: the per-org salt the masks hash with. columns: what the last build found
-- (with sampled counts, never values); rules: the masking rules in force (JSON Rule[]), rules_by null while they are the defaults.
-- parent: JSON {branchId, name, buildId, builtAt}; retired: earlier parents still to delete (Neon refuses while boxes branch from them).
create table org_prodlike (
  org_id text primary key,
  token_enc text,
  neon_org_id text,
  connected_by text,
  connected_at integer,
  source text,
  source_url_enc text,
  salt_enc text not null,
  columns text,
  rules text,
  rules_by text,
  rules_at integer,
  parent text,
  retired text not null default '[]',
  -- connect: the owner's own Neon (token_enc). hosted: Dorks runs it, one Neon project per org in Dorks' Neon organization
  -- (DORKS_NEON_API_KEY), in `region`; the source is then the production read URL, given once in a platform-custody input.
  mode text not null default 'connect',
  region text,
  -- What the setup agent drafted in the build (machine_draft twin: envVar, orm, migrations, evidence) and the owner approved.
  twin text,
  -- The hosted project's last consumption reading from Neon (JSON), for twin_usage deltas.
  usage_snapshot text,
  updated_at integer not null
);

-- Usage of hosted Twin Engine projects (src/prodlike/setup.ts twinSweep), recorded hourly from Neon's consumption counters, the way
-- usage_records records sandbox minutes: idempotent per (org, key), priced with TWIN_PRICING (src/entitlements.ts), reported_at for a meter.
create table twin_usage (
  org_id text not null,
  idempotency_key text not null,
  project_id text not null,
  compute_seconds integer not null,
  storage_byte_hours integer not null,
  cents real not null,
  recorded_at integer not null,
  reported_at integer,
  primary key (org_id, idempotency_key)
);

-- The Twin Engine draft a setup agent wrote (machine_draft twin), approved with the rest of the draft.
alter table build_drafts add column twin text;

-- Platform custody (docs/prod-like-testing.md, "Credentials"): a request whose value never reaches the bridge. 'twin_url': the
-- production read URL, moved straight into org_prodlike when answered; no runtime_input_values row is ever written for it.
alter table runtime_input_requests add column custody text;

-- Neon's OAuth round trip: the PKCE verifier stays here, the browser carries only the state. Deleted when used or expired.
create table prodlike_oauth_states (
  state text primary key,
  org_id text not null,
  user_id text not null,
  verifier text not null,
  return_to text,
  expires_at integer not null
);

-- Builds of the scrubbed parent: at setup, on demand, and by the refresh automation (automation_run_id: its run, which shows the outcome).
-- state: queued, running, ready, failed. stats: JSON BuildStats.
create table prodlike_builds (
  id text primary key,
  org_id text not null,
  state text not null,
  trigger text not null,
  by text,
  automation_run_id text,
  branch_id text,
  branch_name text,
  stats text,
  error text,
  created_at integer not null,
  started_at integer,
  finished_at integer
);
create index prodlike_builds_org on prodlike_builds (org_id, created_at);

-- An automation the platform runs itself instead of starting a session: 'prodlike_refresh' rebuilds the scrubbed parent.
alter table automations add column system text;
