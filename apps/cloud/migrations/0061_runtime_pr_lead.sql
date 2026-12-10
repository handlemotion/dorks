-- One chat per PR leads it (src/runtime/prStore.ts, LEADS): only the lead's subscription wakes its agent, about the PR and its ship.
-- Other chats following it watch: they see its state, nothing about it reaches their agent. The chat that opened the PR leads it;
-- a later follower watches unless it asks to lead. When the lead is archived or unsubscribes, the watchers hear about the PR again.
alter table runtime_pr_subscriptions add column lead integer not null default 1;

-- A coordinator following a PR one of its workers follows watches it: the worker owns its PR.
update runtime_pr_subscriptions set lead = 0
where exists (
  select 1 from runtime_pr_subscriptions o join runtime_sessions w on w.id = o.session_id
  where o.repo = runtime_pr_subscriptions.repo and o.number = runtime_pr_subscriptions.number
    and o.org_id = runtime_pr_subscriptions.org_id and w.parent_id = runtime_pr_subscriptions.session_id
);
