-- Prod-like testing, v0 (docs/prod-like-testing.md): an org's data source and each session's database branch.

-- One data source per org: where boxes branch their database from. The credential (a Neon API key with branching rights, or the
-- owner's connection string for pg_template) is sealed under the org's key (sealOrg, purpose data-source); it is never in
-- org_secrets, so configure never hands it to an agent. config is JSON without any credential.
create table org_data_sources (
  org_id text primary key,
  provider text not null,
  config text not null,
  env_var text not null default 'DATABASE_URL',
  credential_enc text not null,
  enabled integer not null default 1,
  updated_by text,
  updated_at integer not null
);

-- One branch per session, made beside its first box and deleted with the session. state: creating, ready, failed (the session
-- falls back to local testing; configure tries again). url_enc is the box's own connection string, sealed (purpose data-branch|<id>).
create table session_db_branches (
  session_id text primary key,
  org_id text not null,
  provider text not null,
  ref text,
  url_enc text,
  state text not null,
  error text,
  create_ms integer,
  created_at integer not null,
  updated_at integer not null
);
create index session_db_branches_org_idx on session_db_branches (org_id);
