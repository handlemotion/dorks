-- Mac workers (Namespace macOS VMs) and iOS simulators (Limrun) for Linux workers (docs/mac-workers.md). Both bill by the minute, so
-- each one that runs is a row here: open (ended_at null) while it runs, closed when the VM is destroyed or the lease released. The
-- rows are the member caps (concurrency, monthly minutes), the usage view, and the sweep that releases what outlived its worker.
create table runtime_usage (
  id text primary key,
  org_id text not null,
  -- The member it runs for (the worker's account_user_id, else its starter): caps and usage are per member.
  user_id text,
  session_id text not null,
  -- 'mac' (a Mac worker's VM) or 'simulator' (a Limrun lease)
  kind text not null,
  -- 'byo' (the workspace's own Namespace or Limrun account) or 'dorks-hosted' (Dorks' account, behind a flag)
  billing text not null,
  -- ns:<instance id> for a Mac, the Limrun instance id for a simulator
  resource_id text not null,
  usd_per_minute real not null,
  started_at integer not null,
  ended_at integer,
  -- Past this the provider has ended it on its own (Namespace's deadline, Limrun's hard timeout); the sweep closes the row.
  expires_at integer not null
);
create index runtime_usage_open on runtime_usage (ended_at, expires_at);
create index runtime_usage_member on runtime_usage (user_id, kind, started_at);
create index runtime_usage_session on runtime_usage (session_id, kind, ended_at);
create index runtime_usage_resource on runtime_usage (resource_id);

-- A Mac worker's box on its way up (requesting, booting, installing, starting): the app shows it while the worker is creating.
alter table runtime_sessions add column box_stage text;
