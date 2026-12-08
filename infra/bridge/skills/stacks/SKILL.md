# Stacks

A stack is GitHub's own object: an ordered set of PRs, bottom first, that GitHub reviews, rebases and merges together. Use one when PRs depend on each other, or when two of your PRs touch the same lines. `gh stack` (the github/gh-stack extension) is on every Dorks machine. The first `gh stack` installs it if a machine lacks it.

## Never chain PRs by hand

`gh pr create --base <another PR's branch>` makes a hand chain. GitHub does not know about it, so nothing merges the PRs together. The Dorks panel cannot show it as a stack, and merging the top PR only lands it in the branch below. Dorks refuses that command and tells you the `gh stack` command to run instead. A stack's bottom PR targets `main` (or the repo's trunk) like any other PR.

## Open a stack

Branches already exist, bottom to top. This pushes them, opens the missing PRs with chained bases, and links them:

```sh
gh stack link --open feature-a feature-b feature-c
```

`link` also takes PR numbers or URLs (`gh stack link 41 42`). A stack number as the first argument appends to that stack (`gh stack link 7 48`).

Starting fresh, with local tracking:

```sh
gh stack init feature-a            # branch off the trunk
# commit
gh stack add feature-b             # a branch on top
# commit
gh stack submit --auto --open      # push, open PRs, link the stack
```

Without `--open`, `submit --auto` and `link` open drafts. Dorks adds `--open` for you unless drafts were requested.

## Two of your PRs conflict

Dorks says so once, when a PR opens or a push makes it clash with another open PR of yours on the same base. Stack them instead of keeping them separate: rebase the later branch on the earlier one and link them.

```sh
git checkout feature-b && git rebase feature-a   # resolve conflicts once
gh stack link --open feature-a feature-b
```

If the two changes are really independent, change one so they no longer touch the same lines.

## Keep it up to date

- `gh stack view --json`: the stack, its PRs and which need a rebase.
- `gh stack sync`: fetch, cascade-rebase onto the trunk, force-push with lease, and relink.
- `gh stack rebase` (`--continue`, `--abort`): the same rebase, resolving conflicts by hand.
- `gh stack push`: push every branch of the stack.
- `gh stack unstack <n>`: remove the stack on GitHub. The PRs stay open.

## Merge

Merge only when the user said to. `gh stack merge <pr> --yes --squash` merges that PR and every open PR below it into the trunk, all or nothing. The Dorks panel's "Merge stack" does the same. Merging the top PR on its own does not merge the PRs below it.

## The API, when the CLI cannot do it

All paths are under `/repos/{owner}/{repo}`. Call them with `gh api`.

- `GET pulls/{n}`: a stacked PR has `stack: {number, position, size}`, where position 1 is the bottom.
- `GET stacks?pull_request={n}`: the stack a PR is in.
- `GET stacks/{number}`: its `pull_requests`, bottom first, merged ones included.
- `stacks/{number}/add` and `stacks/{number}/unstack`: what `gh stack link` and `gh stack unstack` call.
- `PUT pulls/{n}/merge-async`: the stack merge behind `gh stack merge`.
