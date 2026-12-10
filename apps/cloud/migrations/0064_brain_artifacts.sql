-- A pi dork's artifacts (src/runtime/brainArtifacts.ts): the documents and tables its brain saved with artifact_save. Each shows as a
-- card in the dork's thread and in Details › Artifacts. Deleted with the session (jobs.ts destroy).
create table brain_artifacts (
  id text primary key,
  org_id text not null,
  session_id text not null,
  -- The artifact_save call that made it: a rerun of the call after an eviction finds this row instead of saving a second one.
  call_key text not null,
  title text not null,
  kind text not null check (kind in ('doc', 'table')),
  content text not null,
  created_at integer not null,
  unique (session_id, call_key)
);
create index brain_artifacts_session on brain_artifacts (session_id, created_at);
