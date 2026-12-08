-- The GitHub stack a followed PR is in (gh stack; GET /repos/{owner}/{repo}/stacks/{number}), from the PR's REST read: its number in the
-- repository and the PR's position in it (1 is the bottom, on the stack's base). Null: not in a stack. Stacks are GitHub's, never
-- inferred from branch names: a PR opened on another PR's branch by hand is not one.
alter table runtime_pr_subscriptions add column stack_number integer;
alter table runtime_pr_subscriptions add column stack_position integer;
