-- The Verification on the build (src/prodlike/previewEnvSpec.ts): what a session's verification_run starts and replays, and the
-- app's database variable. Outside the spec hash: nothing in it runs at build time. Renamed from builds.twin (0030, already applied in
-- production, so it stays as it shipped); the old column is left in place, unread.
alter table builds add column preview_env text;
update builds set preview_env = twin where twin is not null;
