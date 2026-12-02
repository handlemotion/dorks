-- Code Mode for a cloud org (the app's Settings › Sessions switch): whether new Claude sessions start with Claude Code's experimental
-- Code Mode. Off unless an owner or admin turns it on; a session keeps what it started with.
create table org_runtime_settings (
  org_id text primary key,
  claude_code_mode integer not null default 0,
  updated_at integer not null
);
alter table runtime_sessions add column code_mode integer not null default 0;
