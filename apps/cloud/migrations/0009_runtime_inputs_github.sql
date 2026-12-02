-- Secure inputs (src/runtime/inputs.ts) and PR subscriptions (src/runtime/github.ts) for cloud sessions.

-- An agent's request for values it must use but never read: a card in the chat, answered by the session's starter or an org
-- owner/admin. Expiry is lazy (expires_at, checked on read). No values here.
create table runtime_input_requests (
  id text primary key,
  session_id text not null,
  org_id text not null,
  title text not null,
  description text,
  fields text not null,
  status text not null,
  created_at integer not null,
  expires_at integer not null,
  decided_at integer,
  decided_by text
);
create index runtime_input_requests_session_idx on runtime_input_requests (session_id, status);

-- The values, one per name per session (asking again under a name replaces it), sealed under the org's key
-- (src/runtime/secrets.ts) with the org, session and name as additional data. Only the session's bridge gets them back.
create table runtime_input_values (
  session_id text not null,
  name text not null,
  request_id text not null,
  value_enc text not null,
  updated_at integer not null,
  primary key (session_id, name)
);

-- PRs a session follows (the bridge's subscribe_pr): GitHub App webhooks about them become notify commands for the session.
create table runtime_pr_subscriptions (
  session_id text not null,
  org_id text not null,
  repo text not null,
  number integer not null,
  source text not null,
  created_at integer not null,
  primary key (session_id, repo, number)
);
create index runtime_pr_subscriptions_pr_idx on runtime_pr_subscriptions (repo, number);
