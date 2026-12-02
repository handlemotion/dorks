-- The repository's files for the composer's `@` menu (src/runtime/files.ts): the bridge's latest `files` frame (a `git ls-files`
-- listing, at most 5000 paths and 180 KB), kept per session so the menu works while the box sleeps, as apps/server's dork_files.
create table runtime_session_files (
  session_id text primary key,
  paths text not null,
  truncated integer not null,
  updated_at integer not null
);
