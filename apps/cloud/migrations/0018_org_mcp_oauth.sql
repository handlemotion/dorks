-- MCP OAuth sign-in for an org's remote servers (Customize; src/runtime/mcpOAuth.ts, handlemotion/dorks docs/mcp.md "OAuth").
-- `oauth`: null for a server that needs no sign-in, 'signed_out' when it asked for one and holds no tokens, 'signed_in' once an owner
-- or admin signed in. The client registration and tokens are sealed in secrets_enc with the server's other values.
-- `refresh_lease`/`refresh_until`: one token refresh at a time per server across isolates (refresh tokens may rotate, and a second use
-- of the old one can revoke the grant): a refresher takes the lease with a compare-and-set, and it lapses at refresh_until.
alter table org_mcp_servers add column oauth text;
alter table org_mcp_servers add column refresh_lease text;
alter table org_mcp_servers add column refresh_until integer;
-- Sign-ins waiting for their callback (at most ten minutes). Keyed by the SHA-256 of the random `state` (the callback's capability), so
-- a D1 dump holds no usable state; the PKCE verifier is sealed under the org's key. The callback consumes its row (delete ... returning).
create table org_mcp_oauth_pending (
  state_hash text primary key,
  org_id text not null,
  name text not null,
  verifier_enc text not null,
  expires_at integer not null
);
create index org_mcp_oauth_pending_org on org_mcp_oauth_pending (org_id);
