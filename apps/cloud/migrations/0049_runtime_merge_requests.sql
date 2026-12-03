-- Asking to merge (src/runtime/mergeRequests.ts, docs/autonomy.md "Asking to merge"): the agent's pr_merge_request, the Merge / Not
-- now card it shows, and how it ended. `sha` is the head the card merges, so a later push is never merged unseen.
create table runtime_merge_requests (
  id text primary key,
  session_id text not null,
  org_id text not null,
  repo text not null,
  number integer not null,
  url text not null,
  title text not null,
  sha text not null,
  note text,
  -- pending | merging | merged | queued | declined | failed | replaced
  status text not null,
  reason text,
  created_at integer not null,
  decided_at integer,
  decided_by text
);
create index runtime_merge_requests_session on runtime_merge_requests (session_id, status);
