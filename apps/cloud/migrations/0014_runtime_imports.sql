-- "Move to cloud" (handlemotion/dorks docs/move-to-cloud.md; src/runtime/imports.ts): a team org's Mac uploads its sessions,
-- transcripts, automations, MCP servers, skills and shared variables; the commit makes the Worker the org's runtime.

-- One import: its ECDH private key (sealed under the org's key; secrets in the manifest are sealed to its public half), the
-- manifest (everything but transcripts; transcripts go straight into the sessions' s2 streams), and its outcome.
create table runtime_imports (
  id text primary key,
  org_id text not null,
  created_by text not null,
  mac_id text,
  status text not null,
  key_kid text not null,
  private_jwk_enc text not null,
  manifest text,
  result text,
  created_at integer not null,
  expires_at integer not null,
  committed_at integer
);
create index runtime_imports_org_idx on runtime_imports (org_id, status);
create index runtime_imports_expiry_idx on runtime_imports (expires_at) where status = 'open';

-- An org's skills (the Mac's skills folder, as stored there: gzipped JSON of the files, base64), kept for the bridge's skill rpc.
create table org_skills (
  org_id text not null,
  name text not null,
  description text not null,
  repo text not null,
  ref text,
  path text not null,
  sha text not null,
  digest text not null,
  file_count integer not null,
  bytes integer not null,
  files text not null,
  installed_at integer not null,
  updated_at integer not null,
  primary key (org_id, name)
);

-- The chats' images (transcripts name them dorks-image:<id>, so they keep their ids), served to members at
-- /v1/orgs/:orgId/api/images/:id. Uploaded during an import (import_id): served only once that import is committed.
create table org_images (
  org_id text not null,
  id text not null,
  dork_id text,
  import_id text,
  mime text not null,
  bytes integer not null,
  data blob not null,
  created_at integer not null,
  primary key (org_id, id)
);
create index org_images_import_idx on org_images (import_id);
