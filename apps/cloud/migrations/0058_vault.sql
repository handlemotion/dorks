-- The vault (src/runtime/vault.ts, docs/vault.md): an org's logins, secrets, cards and notes, sealed under the org's key
-- (src/runtime/secrets.ts sealOrg) with the item's id and owner as additional data, so a row moved to another item, another member or
-- the shared scope does not open. `owner_id` null: shared with the org; else personal to that member. `owner_key` is '' for shared
-- items and the owner's id otherwise, so names are unique per scope. `fields` lists the field keys, labels and kinds, never values.
create table vault_items (
  id text primary key,
  org_id text not null,
  owner_id text,
  owner_key text not null,
  name text not null,
  title text not null,
  kind text not null,
  url text,
  fields text not null,
  value_enc text not null,
  created_by text,
  created_at integer not null,
  updated_by text,
  updated_at integer not null,
  last_used_at integer
);
create unique index vault_items_name on vault_items (org_id, owner_key, name);

-- An agent's request to use, save or delete vault items, and the owner's answer: the Allow / Deny card, asked every time. `items` is
-- what the card names (ids, names, titles, kinds, scopes); `payload` a save's item and the session's input names it takes its values
-- from. Never a value. `user_id`: the member whose personal items the session may name (the one who started it).
create table vault_requests (
  id text primary key,
  session_id text not null,
  org_id text not null,
  user_id text,
  action text not null,
  items text not null,
  payload text,
  reason text,
  -- pending | allowed | denied | expired | failed
  status text not null,
  failure text,
  refs text,
  created_at integer not null,
  expires_at integer not null,
  decided_at integer,
  decided_by text
);
create index vault_requests_session on vault_requests (session_id, status);
