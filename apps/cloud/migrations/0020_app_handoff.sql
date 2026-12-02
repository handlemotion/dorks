-- The app handoff (src/app-handoff.ts): a browser signed in on dorks.build gets a one-time code for the desktop app, bound to the
-- user and to the local server's state nonce, valid 60 s; the app redeems it for a session token of its own. Codes are kept only
-- as SHA-256 hashes; a row is used once (used_at) and rows past their expiry are swept on the next issue.
create table app_handoffs (
  code_hash text primary key,
  user_id text not null,
  state text not null,
  created_at integer not null,
  expires_at integer not null,
  used_at integer
);
create index app_handoffs_expires_idx on app_handoffs (expires_at);
