-- Agents' feedback_send reports (src/runtime/feedback.ts): one row per issue filed, for the per-session hourly limit.
create table runtime_feedback (
  id integer primary key autoincrement,
  org_id text not null,
  session_id text not null,
  issue_url text not null,
  created_at integer not null
);
create index runtime_feedback_session on runtime_feedback (session_id, created_at);
