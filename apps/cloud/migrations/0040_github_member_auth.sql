-- GitHub App user authorization for a personal workspace. Only the workspace owner can use its grant.
create table github_member_auth (
  org_id text primary key references "organization" (id) on delete cascade,
  user_id text not null references "user" (id) on delete cascade,
  login text not null,
  grant_enc text not null,
  refresh_until integer not null default 0
);

-- A refresh may rotate a credential after configure only for the same GitHub account.
alter table runtime_sessions add column github_user_id integer;
