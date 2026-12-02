-- The Twin Engine on the build (src/prodlike/twinSpec.ts): what a session's prodlike_run starts and replays, and the app's database
-- variable. Outside the spec hash: nothing in it runs at build time.
alter table builds add column twin text;

-- An A/B run's own database branches (src/prodlike/gate.ts): one fresh branch of the scrubbed parent per half, deleted when the run
-- reports, aborts or goes stale. {base: ref, head: ref} once made.
alter table prodlike_runs add column branches text;
-- A run of uncommitted changes: compared and kept, never posted as a check.
alter table prodlike_runs add column draft integer not null default 0;
