create table candidate_verifications (
  id text primary key,
  session_id text not null,
  org_id text not null,
  repo text,
  sha text not null,
  draft integer not null,
  state text not null check (state in ('starting', 'running', 'done', 'blocked')),
  branch_name text,
  steps text not null,
  report text,
  check_url text,
  created_at integer not null,
  updated_at integer not null
);
create unique index candidate_verifications_active
  on candidate_verifications(session_id) where state in ('starting', 'running');
create index candidate_verifications_session on candidate_verifications(session_id, created_at);
