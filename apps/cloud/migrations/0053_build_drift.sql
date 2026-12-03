-- Setup files (lockfiles, toolchain pins, container files) changed by pull requests merged into a branch a build clones, since its
-- image was made (src/runtime/buildDrift.ts): {files: ["<owner/name>: <path>", …], prs: ["<owner/name>#<n>", …]}. drift_at is the latest
-- such merge; an image run that started after it clears both.
alter table builds add column drift text;
alter table builds add column drift_at integer;
-- Rebuild the image by itself when it drifts (1, the default) or leave it to the owner (0). refresh_at: when the cron last tried.
alter table builds add column auto_refresh integer not null default 1;
alter table builds add column refresh_at integer;
