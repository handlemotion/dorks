-- Preview comments for cloud sessions (src/runtime/comments.ts): apps/server's preview_comments, per session. A person's comment
-- waits (notified = 0) for the `comments_notify` timer (runtime_timers, plus a 5 s Queue message), which folds everything waiting
-- into one notify command for the agent; the agent answers through the bridge's `comment` op.
create table runtime_comments (
  id text primary key,
  session_id text not null,
  org_id text not null,
  parent_id text,
  author text not null,
  body text not null,
  anchor text,
  port integer,
  resolved_at integer,
  resolved_by text,
  created_at integer not null,
  edited_at integer,
  written_by text,
  notified integer not null default 0
);
create index runtime_comments_session_idx on runtime_comments (session_id, created_at);
