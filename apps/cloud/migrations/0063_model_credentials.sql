-- Each member's own model credential for their dorks' brains (src/runtime/modelCredentials.ts, docs/model-credentials.md): an API key
-- or an OpenRouter key from its PKCE sign-in, sealed under a key derived for the member. One provider is active: the one a dork thinks with.
create table user_model_credentials (
  user_id text not null,
  provider text not null,
  value_enc text not null,
  active integer not null default 0,
  created_at integer not null,
  updated_at integer not null,
  primary key (user_id, provider)
);

-- A connect card's OpenRouter sign-in in flight: the single-use state in the callback's path, the PKCE verifier, and the card it answers.
create table model_oauth_states (
  state text primary key,
  user_id text not null,
  session_id text not null,
  request_id text not null,
  verifier text not null,
  expires_at integer not null
);
