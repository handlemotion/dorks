-- An org's skills installed from GitHub (Customize; src/runtime/skills.ts) next to the ones a Move to cloud imported (0014, src/runtime/
-- imports.ts). A skill may be 8 MB and a D1 row at most 2 MB, so installed skills keep their files (gzipped JSON) in chunks of at most
-- 1 MB here, with `files` empty; an imported skill keeps them in `files` (base64 of the same gzipped JSON). Whichever wrote last wins:
-- `files` when not empty, else the chunks.
alter table org_skills add column chunks integer not null default 0;
create table org_skill_chunks (
  org_id text not null,
  name text not null,
  idx integer not null,
  data blob not null,
  primary key (org_id, name, idx)
);
