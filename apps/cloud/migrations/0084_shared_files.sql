-- Files a dork gave the user with file_share (src/runtime/sharedFiles.ts): the bytes are in R2 (NERD_STATE, chat-files/<org>/<id>), this
-- row says whose they are. They go with their session; a worker's pass to the dork that started it, whose thread shows them too.
create table org_files (
  org_id text not null,
  id text not null,
  dork_id text not null,
  name text not null,
  bytes integer not null,
  created_at integer not null,
  primary key (org_id, id)
);
create index org_files_dork_idx on org_files (org_id, dork_id, created_at);
