# Autonomy

A dork doesn't stop at "task done". It opens PRs, subscribes to them, and keeps working on CI failures, review comments and merge conflicts until each PR is merged, closed or unsubscribed. One chat (one box) can hold any number of PRs across repos and stacks.

Claude Code stays stock. Autonomy is built from the bridge, plus hooks, a `gh` shim and a small `dorks` CLI, and on the dorks-cloud Worker from the Dorks GitHub App's webhooks ([GitHub](github.md)).

## Decisions

| # | Decision |
|---|---|
| 1 | **Repos:** any repo the workspace's GitHub App installation reaches. A starting repo is picked when the first message is sent (`POST /api/dorks {repo}`), and the agent may work in others. A subscription needs a repo the installation reaches. |
| 2 | **Comment authors:** reviews and comments by the App's bot, and in a personal workspace by the owner's authorized login, are the agent's own and wake nobody. Every other author wakes it (`commentPolicy` is `all`; the allowlist in `packages/shared/src/autonomy.ts` is not applied by the Worker). |
| 3 | **Identity:** the dork pushes and comments as the owner's GitHub account in a personal workspace, as the App's bot in a team ([GitHub](github.md)). |
| 4 | **Subscriptions:** a dork auto-subscribes to PRs it creates, and subscribes on its own to other PRs the conversation is about when they relate to its work (the user asks about one or whether to merge it, it checks one's CI). The user can subscribe it to any other PR. Several dorks may follow one PR; each is notified. |
| 5 | **When a PR is ready, the agent asks to merge** with the `pr_merge_request` tool (see "Asking to merge"). When the owner told it in the chat to merge a PR, it merges it itself. |
| 6 | **Workflows:** the token needs workflow write access, so the agent may fix CI configuration. |
| 7 | **CI fixes:** `CI_FIX_MAX_ATTEMPTS = 2` (`packages/shared/src/autonomy.ts`) is the budget the shared types and the notification text carry. The Worker does not count attempts or stall a subscription yet: every CI failure on a followed PR is delivered. |
| 8 | **Validate locally before pushing.** The Stop hook and every CI-failure notification tell the agent to reproduce the failure and run the repo's checks locally before it pushes. |
| 9 | **Merge conflicts and restacks are fixed autonomously.** |
| 10 | **Test against running software.** A change counts as tested only when it ran: a request through a service's recording proxy, or a run of a service without a port, while the working trees were exactly as they are now. A small model reads only the diff since the last tree that passed and sets how much testing it needs (`none`, `local` or `prod_like`) and whether it is visual; it never judges whether testing happened. A visual change also needs a screenshot shared of those exact trees. A change that never ran is sent back once per state of the trees with what to start and exercise ([services](services.md), "Live verification"). |
| 11 | **Tested before the PR.** `gh pr create` or `gh stack submit` (Claude's PreToolUse; the gh shim for Codex), and a `git push` to an open PR's branch (after the fact for agents without a pre-run hook), ask row 10's question about that repository's tree, or the pushed commit's. Each refuses once per state with what to test; the next try goes through. The Stop after a PR is not asked again while the tree is unchanged, since the record is per tree, not per turn ([services](services.md), "Live verification"). |

## Asking to merge

`pr_merge_request { pr, note }` (MCP, `infra/bridge/src/mcp.ts`) sends the bridge op `merge`; the client has the Merge / Not now card and `POST /api/dorks/:id/merge-requests/:requestId`. On the Worker, `apps/cloud/src/runtime/mergeRequests.ts` takes the op (`runtime_merge_requests`): the card is a note command, Merge goes through the PR panel's merge pinned to the head the agent asked about with the repository's first allowed method, and the answer reaches the agent as a `notify` turn. Any workspace member may answer. The owner can also merge from the PR panel (`POST /api/dorks/:id/pr/merge`, dorks-cloud `src/runtime/pullRequest.ts`, pinned to the head commit shown). When the owner says in the chat to merge a PR, the agent merges it itself with `gh pr merge`; it never merges a PR the owner has not told it to merge.

The card follows the pull request, wherever it changed. What it shows is `mergeCardState` (`packages/shared/src/mergeCard.ts`) over the ask as the transcript has it and the PR's live record: the chat's subscription row, which webhooks and reads keep current in D1 and the org feed announces (`subscriptions`). The thread reads that list once and lays it over its merge cards (`withLivePrs`), so no card polls and a card far up the transcript or after a reload shows the same state. The transcript alone is not enough: its `pr_merged` and `merge_decision` events are written by the chat's bridge, so they wait while its box sleeps, and a PR closed without merging writes none. Once it is answered, or its PR merges or closes, the card leaves the thread (`withoutSettledCards`): the event that wakes the agent says it in its own bubble. A bubble only ever sits between two turns; an event that arrives while the agent works shows after that turn, if the agent goes on because of it. A reopened PR asks again while its request is still pending. While it asks, Merge follows `mergeReadiness` (the PR panel's rule), which also holds it back when the head moved past the commit the card asked about. After Not now the owner can still merge from the PR panel. A newer card for the same PR supersedes the older ones (the fold marks them). A PR that merges elsewhere settles the chat's pending or declined requests in `runtime_merge_requests`, and the turn-end push skips "Ready to merge" for a card that asks nothing any more (`settledMerges`, `apps/cloud/src/runtime/push.ts`).

## Fresh screenshots

A screenshot is proof of what the work looks like now, so an old one proves nothing. The bridge notes when each image it shares
goes out (`image.share`, from `screenshot_share`; `infra/bridge/src/fresh-shots.ts`). `screenshot_share` refuses a `path` captured
before the newest uncommitted change in the repository. At the end of a turn, the Stop hook sends the agent back once when its
final answer shows an image (`dorks-image:<id>`) shared before the newest change made in that turn, asking for new screenshots.
Images this bridge did not share are left alone. A turn that made a change the judge called visual and whose answer shows no image
taken since that change is sent back once to show one: the user reviews visual work by looking at it. The same turn is sent back when
its answer links none of the running previews the worker opened in the user's Artifacts (`preview_show`, a UI service, or a
`screenshot_share` page, below): the user also clicks through visual work, and the preview URL is how they reach it.

## Waiting for a run

A worker with nothing left to do but wait for a GitHub Actions run calls `run_wait` with the run's URL and ends its turn (Linux workers;
`infra/bridge/src/mcp.ts`, `apps/cloud/src/runtime/runWaits.ts`). A command that waits in the background instead keeps the turn, the model
and the box going for as long as the run takes. The Worker keeps the wait (`runtime_run_waits`), the box sleeps after its usual idle
minutes, and the App's `workflow_run` webhook wakes the worker with the conclusion and the line it left itself. The minute cron reads
the waited-for runs too, for a webhook that never came, and wakes the worker after 6 hours whatever happened. A run that has already ended
is answered at once. The Stop gates let the waiting turn go; they hold for the turn that finishes the work.

## Stacks

PRs that depend on each other, or that touch the same lines, go in one GitHub stack (`gh stack`), never in a chain made by hand. A hand chain (`gh pr create --base <another PR's branch>`) is invisible to GitHub's stacks: the panel cannot show it as one, and merging its top PR lands only in the branch below. GitHub keeps the stack (`stack` on the PR, `/repos/{o}/{r}/stacks/{n}` for its members), so the panel shows its order, and "Merge stack" merges the PR and every open PR below it at once.

- **On every machine.** The gh shim installs the pinned `github/gh-stack` extension before the first `gh stack` on a machine without it, and adds `--open` to `gh stack submit` and `gh stack link` (both open drafts otherwise) unless drafts were asked for. The SessionStart context names the two commands, and the `stacks` skill (`skill://stacks/SKILL.md`, `infra/bridge/skills/stacks`) has the rest and the API.
- **No hand chains** (`infra/bridge/src/stack-gate.ts`). `gh pr create` whose `--base` is the head branch of an open PR (a followed one, or any open PR `gh pr list --head` finds) and not the trunk is refused every time, with the `gh stack link --open` command that makes it a stack.
- **No conflicting siblings.** Before a PR opens, and after a push to an open PR's branch, `git merge-tree` checks it against the chat's other open PRs on the same base (at most six). A conflict is said once per pair and commit, with the rebase and `gh stack link` to stack them. The PR still opens: the agent may make the two independent instead. Any failure lets the command through.

## Why the bridge is the channel

Claude Code's native push-into-session feature, Channels, can't be used: it is a research preview behind an allowlist, and its development flag is ignored in `-p` / SDK mode, which is how `dorks-bridge` runs Claude. We don't need it: the bridge owns Claude's stdin (`--input-format stream-json`), and the Worker already turns commands (its outbox, appended to the worker's s2 `commands` stream) into user turns and wakes a sleeping box to deliver them. A notification is one more command kind (`notify`) on that path.

Hooks do the parts only something inside Claude Code can do:

- gate "done";
- watch for PRs being created or merged;
- re-inject state after a resume or compaction.

## Architecture

```
GitHub ── App webhooks ──▶ Worker (POST /v1/github/webhook) ──▶ runtime_pr_subscriptions ──▶ commands(notify) ──▶ s2 commands
          ◀── minute cron re-reads open followed PRs (prTick) ──┘          ▲                       │ wake if asleep
                                                                           │ subscribe_pr / unsubscribe_pr (HTTPS rpc)
box: gh shim / dorks CLI / hooks ──unix socket──▶ dorks-bridge ──stdin──▶ claude -p (stream-json, --settings <hooks>)
```

## Contract

### Shared (`packages/shared`)

[Shared autonomy types](../packages/shared/src/autonomy.ts) define PR refs, subscription views and notification kinds. [Lifecycle](../packages/core/src/machine.ts) keeps pending messages ahead of notifications. An unacknowledged notification prevents the worker from going idle or sleeping under it. A provider can also start a turn when a background task completes, so its running-state event must reach the Worker.

### The Worker (dorks-cloud)

[The PR runtime](../apps/cloud/src/runtime/github.ts) persists subscriptions and sends notifications. Webhook delivery IDs identify notifications so a retry does not wake the worker twice. [GitHub reads](../apps/cloud/src/runtime/pullRequest.ts) supply state the webhook lacks. A default-branch merge ends PR following and starts [ship tracking](shipping.md).

### One chat per PR

`pr_subscribe { lead: true }` (`dorks pr sub <pr> --lead`) and the `lead` flag of `subscribe_pr` ask for one chat to be responsible for a PR that several follow. The Worker does not keep a lead: it ignores the flag and notifies every follower.

Bridge-facing operations (rpc to the Worker, see [architecture](architecture.md)):

| op | Purpose |
|---|---|
| `subscribe_pr { repo, number, source: "auto" \| "agent" }` | Idempotent. |
| `unsubscribe_pr { repo, number }` | Removes the subscription. |
| `subscriptions` | The worker's subscriptions as `subscriptionView`s, read by the bridge when it connects and after each change it makes. |
| `configure` / `gh_token` | Return the worker's GitHub token ([GitHub](github.md)). |

UI operations: `GET/POST/DELETE /api/dorks/:id/subscriptions` (dorks-cloud `src/runtime/appRoutes.ts`).

The notification text: one `<dorks-event>` envelope per notification, one section per PR, then instructions.

- CI failure: "fetch the failing logs with `gh run view --log-failed`, reproduce locally, fix, run the checks locally, then push."
- Review comments: "address each comment, reply to it with `gh`, validate locally, push."
- Conflict: "rebase or merge the base, resolve, validate locally, push (force-with-lease for rebases)."
- Ready: "ask the owner to merge with `pr_merge_request`, unless they already told you to merge it: then merge it yourself."

### Bridge (`infra/bridge`)

- **`notify` frames** are written to stdin like `user_message`, and deduped and journaled the same way. A notify reaches a busy agent at once, since a CI failure or conflict found only when a long turn ends is minutes of work on a broken branch: for an agent that steers (Claude reads it at its next tool call, Codex through `turn/steer`, Antigravity through a second ACP `session/prompt`) it goes into the running turn behind a lead saying it arrived mid-turn and should be handled now. It joins the verify judge's requests but does not change what decides that turn's Stop (a `ready` notify folded into a turn does not lift the ship gate). An agent that cannot steer (OpenCode) gets it at the next idle: the bridge leaves it unacked and walks the commands again then.
- **Local RPC**: the credential socket is a small JSON-lines RPC (`<sock dir>/cred/cred.sock` when Claude runs as a separate user, else `<sock dir>/cred.sock`). The sock dir is `$XDG_RUNTIME_DIR/dorks-bridge-<dork id>` (under `/run` as root, `/tmp` without a runtime dir), never under the home directory: Boat restores a snapshot's `/home/user` lazily and swaps the real directory in about a minute after boot, which leaves a socket bound before the swap unreachable. Methods: `token`, `pr.sub`, `pr.unsub`, `pr.list`, `hook.stop`, `hook.postToolUse`, `hook.sessionStart`. `pr.*` call the Worker through the bridge's transport; `pr.list` reads the cached subscription push. The bridge sets `DORKS_SOCK` (the socket path) in Claude's environment so the CLI, the shim and the hooks find it.
- **`dorks` CLI** (the same binary, run as `dorks`: the role is chosen by the name it is invoked as, see [infra/bridge/README.md](../infra/bridge/README.md)): `dorks pr sub <url|owner/name#n>`, `dorks pr unsub ...`, `dorks pr list [--json]`, `dorks hook <event>` (reads hook JSON on stdin, prints hook JSON on stdout).
- **MCP tools** (`dorks mcp`, `infra/bridge/src/mcp.ts`): the same operations as typed tools. The bridge writes `<state>/claude-mcp.json` and starts Claude with `--mcp-config`; Claude Code launches `dorks mcp` as a stdio MCP server that forwards to the bridge RPC. Tools: `mcp__dorks__pr_subscribe`, `mcp__dorks__pr_unsubscribe`, `mcp__dorks__pr_list` (all `source: "agent"`).
- **`gh` shim** (installed ahead of the real `gh` on `PATH` in the snapshot; the real one is found through `DORKS_REAL_GH`):
  - It gets the token from the socket, sets `GH_TOKEN`, and execs the real `gh`, so everything works, including the `gh stack` extension.
  - After a successful `gh pr create`, `gh stack submit` or `gh stack link`, it parses the PR URLs and calls `pr.sub` with `source: "auto"`.
  - Before one of those, it asks `hook.prGate` (with the command's words) and refuses with its reason: an untested tree, or a hand chain ("Stacks").
  - It installs the `gh stack` extension when a `gh stack` command finds it missing, and opens stack PRs ready for review.
- **Multi-repo**: `configure` names the starting repo. Any other `github.com` repo the agent clones uses the same credential helper, configured globally for the Claude user (`credential.https://github.com.helper`).
- **Hooks** are written to `<state>/claude-settings.json` and passed with `claude --settings <file>`. `--settings` sits above the user's and the project's settings and hooks from every source run, so a repo's own `.claude/settings.json` hooks still fire. All of them are command hooks running `dorks hook <stop|post-tool-use|session-start>` (through the bundle's absolute path, so they do not depend on `PATH`). The command reads the hook JSON on stdin, calls the matching method on `DORKS_SOCK` and prints the answer; **it fails open** (any error: exit 0, no output). The same file sets `attribution` to empty: Claude Code never attributes commits or PRs itself. For a dork created with Code Mode on (Settings, on by default), it also sets `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE` in its `env` block, the only place `claude -p` reads it from.

| Hook | Behaviour |
|---|---|
| `Stop` | Two gates, one block. **Verify** (Claude and Codex, [services](services.md)): when the turn changed code, a small model (Haiku, or the lightest model the ChatGPT plan lists, on an ephemeral Codex thread) judges whether it was exercised against the running software; if not, the reason says what to start (the build's services) and exercise. **Ship**: scans the repos under the workdir with local git reads. If a working tree has uncommitted changes (ignored files aside), a branch has commits its remote counterpart doesn't, or has commits beyond the default branch and was never pushed, or was pushed and has no PR (cached subscriptions first, then `gh pr list --head`; any PR state counts; unknown never blocks), it blocks with a reason. The reason tells the agent it is authorized to ship without asking, then to validate locally (tests, typecheck, lint for what changed, using the repo's scripts), commit, push, and open a PR with `gh pr create`; it may skip only work the user said not to PR, or scratch output. Otherwise it allows the stop. It cannot loop: `stop_hook_active` always allows, a condition is raised once per worker (persisted, forgotten when it clears), and a turn answering a `ready` notification is not gated. |
| `PreToolUse` (Bash) | Besides filling in secure inputs, the **push guard** (`push-guard.ts`): a `git push` (through `cd`, `git -C`, `bash -c`, any refspec form) whose branch's latest PR is merged or closed is denied with "PR #N (url) was already merged at <time>; this push to <branch> would not reach <base>. Create a branch from origin/<base>, cherry-pick your commit, and open a new PR." It asks `gh pr list --head <branch> --state all` (fork PRs and the default branch left out, answers cached 10 s, at most 5 s), and lets a branch that only reuses an old PR's name through (the PR's head is not in what is pushed). When something earlier in the same command may switch branches (`git switch -c`, `checkout`, `branch -m`, a script it cannot read), HEAD is not trusted: only a push naming its destination branch is checked, so `git switch -c followup && git push -u origin HEAD` goes through. It fails open: GitHub unreachable lets the push run, with a warning in `additionalContext`. |
| `PostToolUse` (Bash) | Detects `gh pr create` / `gh stack submit` URLs in the tool result (a backup for the shim; idempotent) and `gh pr close` results, then subscribes (`auto`) or unsubscribes. A `gh pr merge` keeps its subscription so the merge is recorded and the ship followed. When the command inspected a PR the chat does not follow, adds a one-time reminder that it may subscribe. |
| `SessionStart` (`startup`, `resume`, `compact`) | Adds `additionalContext` listing the subscribed PRs (`repo#n`, title, CI, review, mergeable, attempts n/2, stalled), a reminder of how autonomy works, the ask to test every change against running software, and the build's services. |

Codex, OpenCode and Antigravity have no Claude Code settings file: the bridge calls the same `hook.*` methods itself from their event streams. `Stop` runs when a turn completes, with `stop_hook_active` for the turn a block started (so it is never sent back twice in a row) and the turn's last answer; `PostToolUse` runs on every finished shell command, and so does the push guard, after the fact: a push that landed on a merged or closed PR's branch is told to the agent at once as a message (mid-turn, Codex's `turn/steer`); the `SessionStart` context goes in ahead of the first turn after a start or resume (Codex: also after a compaction). A block's reason is sent as the next turn.

## Open checks (need real accounts)

1. Pushes made with the token trigger Actions and appear as check suites on the PR head.
2. `gh run view --log-failed` works with the token's Actions read permission.
3. Time from a CI failure to the agent's first token with a sandbox that was asleep (target under 60 s).
4. `gh stack` behaviour through the shim (`submit` and `link` against a real repository).
5. CI that reports only through commit statuses is not covered by the `check_suite` webhook.
