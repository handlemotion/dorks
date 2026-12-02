-- Antigravity for cloud orgs (src/runtime/antigravity.ts): the Google sign-in in flight (one per org; its Boat sandbox runs agy's
-- own sign-in until the person pastes the address their browser ended on), and the models the org's account offers.
create table antigravity_sign_ins (
  org_id text primary key,
  attempt text not null,
  -- installing (the sandbox is starting) | signing_in (Google's link is out) | failed
  state text not null,
  -- teams | cloud: the Boat account the sandbox is on
  provider text,
  sandbox_id text,
  url text,
  error text,
  started_by text,
  started_at integer not null
);

create table antigravity_models (
  org_id text primary key,
  -- [{model, name}] as `agy models` lists them
  models text not null,
  updated_at integer not null
);
