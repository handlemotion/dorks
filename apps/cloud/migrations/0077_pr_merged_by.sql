-- Who merged a followed pull request (src/runtime/prState.ts): a member's name for a merge made in Dorks, else the GitHub login from
-- the webhook or the read. The chat's merge card shows it with the time (packages/shared/src/mergeCard.ts).
alter table runtime_pr_subscriptions add column merged_by text;
