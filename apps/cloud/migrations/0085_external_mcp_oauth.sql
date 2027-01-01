-- External MCP server OAuth 2.1 state (src/mcp/oauth.ts): dynamic clients, single-use authorization codes, workspace-scoped
-- grants, and hashed access/refresh tokens. Every external MCP caller acts as a member in one chosen workspace.
create table mcp_oauth_clients (
  client_id text primary key,
  client_name text not null,
  redirect_uris text not null,
  token_endpoint_auth_method text not null default 'none',
  created_at integer not null
);

create table mcp_oauth_codes (
  code_hash text primary key,
  client_id text not null,
  client_name text not null,
  user_id text not null references "user"(id) on delete cascade,
  org_id text not null references "organization"(id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  resource text not null,
  scope text not null,
  expires_at integer not null,
  used_at integer,
  created_at integer not null
);
create index mcp_oauth_codes_exp_idx on mcp_oauth_codes (expires_at);

create table mcp_oauth_grants (
  id text primary key,
  client_id text not null,
  client_name text not null,
  user_id text not null references "user"(id) on delete cascade,
  org_id text not null references "organization"(id) on delete cascade,
  resource text not null,
  scope text not null,
  created_at integer not null,
  revoked_at integer
);
create index mcp_oauth_grants_user_idx on mcp_oauth_grants (user_id, org_id, revoked_at);

create table mcp_oauth_tokens (
  token_hash text primary key,
  grant_id text not null references mcp_oauth_grants(id) on delete cascade,
  kind text not null,
  expires_at integer not null,
  used_at integer,
  created_at integer not null
);
create index mcp_oauth_tokens_grant_idx on mcp_oauth_tokens (grant_id, kind);
