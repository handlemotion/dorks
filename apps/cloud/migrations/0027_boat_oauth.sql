-- Connect Boat (src/runtime/boatAuth.ts): a Dorks Teams org signs in with Boat's OAuth instead of pasting an API key. The tokens are
-- the org secret BOAT_OAUTH (org_secrets); this table only holds a sign-in between Connect Boat and Boat's callback: the random
-- state (the capability), who started it, the PKCE verifier and where to send them back. Used once, kept 15 minutes.
create table boat_oauth_states (
  state text primary key,
  org_id text not null,
  user_id text not null,
  verifier text not null,
  return_to text,
  expires_at integer not null
);
create index boat_oauth_states_org on boat_oauth_states (org_id);

-- The one Worker refreshing an org's Boat token right now. Boat rotates the refresh token and treats two refreshes with the same one as
-- a replay that revokes Dorks' grant, so a refresh needs this lease (held until `until`, 15 s); the others wait for its new token.
create table boat_oauth_refresh (
  org_id text primary key,
  holder text not null,
  until integer not null
);
