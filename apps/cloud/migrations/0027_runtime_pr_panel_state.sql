-- The PR panel for cloud sessions (src/runtime/github.ts, src/runtime/pullRequest.ts): a subscription keeps the PR's last known
-- state from the GitHub App's webhooks and the panel's reads, and outlives its PR (marked merged or closed, status ended) so the
-- panel and the sidebar still show how it ended. Defaults are what a subscription without news shows.
alter table runtime_pr_subscriptions add column state text not null default 'open';
alter table runtime_pr_subscriptions add column status text not null default 'active';
alter table runtime_pr_subscriptions add column ci text not null default 'unknown';
alter table runtime_pr_subscriptions add column review text not null default 'none';
alter table runtime_pr_subscriptions add column mergeable integer;
alter table runtime_pr_subscriptions add column title text;
alter table runtime_pr_subscriptions add column head_ref text;
alter table runtime_pr_subscriptions add column base_ref text;
alter table runtime_pr_subscriptions add column head_sha text;
alter table runtime_pr_subscriptions add column merged_at integer;
alter table runtime_pr_subscriptions add column updated_at integer;

-- Secure inputs: when the Worker itself wrote a request's outcome (input_response) to the transcript, through the bridge's note
-- command (src/runtime/chatCards.ts). A wait then returns no event of its own, so the outcome is written once.
alter table runtime_input_requests add column noted_at integer;
