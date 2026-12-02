-- When the minute cron last read a followed PR from GitHub (src/runtime/github.ts prTick): the catch-up for what no webhook said,
-- such as a push to the base branch that made the PR conflict. Null until its first read.
alter table runtime_pr_subscriptions add column checked_at integer;
