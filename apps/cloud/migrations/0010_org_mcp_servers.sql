-- An org's MCP servers (Customize; docs/org-runtime.md, phase 10): every cloud session's agent gets them through the bridge's
-- configure, next to the built-in dorks server. Header and env values (and a URL that carries a key) are sealed in one envelope per
-- server under the org's secrets key (src/runtime/secrets.ts sealOrg); `secret_names` lists their names for the views.
create table org_mcp_servers (
  org_id text not null,
  name text not null,
  transport text not null,
  url text,
  command text,
  args text not null default '[]',
  secret_names text not null,
  secrets_enc text not null,
  updated_by text,
  created_at integer not null,
  updated_at integer not null,
  primary key (org_id, name)
);
