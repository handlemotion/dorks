-- A team's members choose, per agent with a shared subscription (Claude Code, Codex), whether their sessions use the team's or their
-- own (src/runtime/agentAccounts.ts). No row: the team's when it has one, else the member's own.
create table member_agent_accounts (
  org_id text not null references "organization"(id) on delete cascade,
  user_id text not null,
  agent text not null,
  source text not null,
  updated_at integer not null,
  primary key (org_id, user_id, agent)
);
-- The member whose own subscriptions a session may use: its starter (or the starter of the session that started it). Null for an
-- automation's session, which uses the team's.
alter table runtime_sessions add column account_user_id text;
-- A member's own sign-in, started from a team's Settings, runs its sandbox on that team's Boat (their personal workspace may have
-- none) and saves into their personal workspace: the Boat each attempt's sandbox is on. Null: the sign-in's own workspace.
alter table codex_sign_ins add column boat_org text;
alter table antigravity_sign_ins add column boat_org text;
alter table devin_sign_ins add column boat_org text;
