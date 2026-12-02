-- Builds for cloud orgs (handlemotion/dorks docs/builds.md; docs/org-runtime.md phase 10): named machine setups whose image is a Boat
-- saved snapshot layered on the org's base snapshot. apps/server's migration 7 tables, per org (no foreign keys, as the rest of the
-- runtime: an org's rows go with it, src/runtime/cleanup.ts). Times are epoch milliseconds.

-- The definition. The spec (machine size, setup script, repos, services, names of build-time variables) decides the image; spec_hash
-- is its hash, approved_hash the spec an owner or admin last approved. image_vars is a keyed hash (HMAC, never a plain hash) of the
-- build-time values the image was built with; image_base the base snapshot it was layered on. Both mark it stale when they change.
create table builds (
  id text primary key,
  org_id text not null,
  name text not null,
  machine_type text not null default 'default',
  setup_script text not null default '',
  repos text not null default '[]',
  services text not null default '[]',
  rev integer not null default 1,
  spec_hash text not null,
  approved_hash text,
  image text,
  image_hash text,
  image_base text,
  image_vars text,
  image_at integer,
  -- Which Boat account holds the image: 'teams' (the org's own key) or 'cloud' (Dorks' account, the org's cloud credit key).
  image_provider text,
  created_at integer not null,
  updated_at integer not null
);
create unique index builds_org_name_idx on builds (org_id, lower(name));

-- Values are org-key envelopes (src/runtime/secrets.ts sealOrg, purpose build-var|<build>|<name>). value_enc NULL: an agent asked for
-- it and nobody has filled it in.
create table build_vars (
  build_id text not null,
  name text not null,
  value_enc text,
  secret integer not null,
  build_time integer not null default 0,
  primary key (build_id, name)
);

-- One execution of a spec: 'image' saves the build's snapshot, 'trial' only runs the setup. A run is a chain of Queue messages
-- (src/runtime/buildRuns.ts); the step, the sandbox, the detached setup command and the attach offsets are here, so the next message
-- (or the cron, once beat_at is old) carries on where the last stopped. log: the redacted tail (256 KB), log_bytes: all written.
create table build_runs (
  id text primary key,
  org_id text not null,
  build_id text not null,
  dork_id text,
  kind text not null check (kind in ('image', 'trial')),
  spec text not null,
  spec_hash text not null,
  started_by text not null,
  -- The Boat account the run's sandbox is on ('teams' or 'cloud'), so a plan switch mid-run still cleans it up with the right key.
  provider text not null,
  status text not null check (status in ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  step text,
  error text,
  attempt integer not null default 1,
  sandbox_id text,
  process_id integer,
  command_id text,
  out_offset integer not null default 0,
  err_offset integer not null default 0,
  -- The secret scan, a detached command too (it can take minutes on a lazily loaded disk): its process and when it started.
  scan_pid integer,
  scan_at integer,
  save_started integer not null default 0,
  exit_code integer,
  log text not null default '',
  log_bytes integer not null default 0,
  beat_at integer,
  started_at integer,
  finished_at integer,
  created_at integer not null
);
create index build_runs_build_idx on build_runs (build_id, created_at);
create index build_runs_active_idx on build_runs (org_id, status) where status in ('queued', 'running');

-- An agent's proposed change to its session's build, one per (build, session).
create table build_drafts (
  id text primary key,
  build_id text not null,
  dork_id text not null,
  base_rev integer not null,
  spec text not null,
  vars text not null default '[]',
  note text,
  status text not null check (status in ('editing', 'submitted', 'approved', 'rejected')),
  updated_at integer not null,
  unique (build_id, dork_id)
);

-- The build an org's new sessions start on when they name none.
create table build_defaults (
  org_id text primary key,
  build_id text not null
);

-- Saved snapshots of deleted builds still to delete at Boat. An org's deletion waits for its own (they need its Boat key).
create table build_forgets (
  image text primary key,
  org_id text not null,
  provider text not null,
  created_at integer not null,
  sent_at integer
);
