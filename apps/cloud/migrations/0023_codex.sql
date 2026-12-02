-- Codex for cloud orgs (src/runtime/codex.ts): the ChatGPT sign-in in flight (one per org; its Boat sandbox runs Codex's own sign-in
-- until the person pastes the address their browser ended on), the models the org's ChatGPT plan offers, and the lease that lets one
-- refresh of the org's sign-in run at a time (the refresh token rotates: two refreshes with the same one would sign the org out).
create table codex_sign_ins (
  org_id text primary key,
  attempt text not null,
  -- installing (the sandbox is starting) | signing_in (OpenAI's link is out) | failed
  state text not null,
  -- teams | cloud: the Boat account the sandbox is on
  provider text,
  sandbox_id text,
  url text,
  error text,
  started_by text,
  started_at integer not null
);

create table codex_models (
  org_id text primary key,
  -- [{model, name, description?, efforts}] as Codex's model/list gives them
  models text not null,
  updated_at integer not null
);

create table codex_refresh (
  org_id text primary key,
  lease text not null,
  until integer not null
);
