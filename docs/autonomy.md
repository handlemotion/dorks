# Autonomy

A dork doesn't stop at "task done". It opens PRs, subscribes to them, and keeps working on CI failures, review comments, merge conflicts and stack rebases until each PR is merged, closed or unsubscribed. One chat (one sandbox) can hold any number of PRs across repos and stacks.

Claude Code stays stock. Autonomy is built from the bridge, plus hooks, a `gh` shim and a small `dorks` CLI.

## Decisions

| # | Decision |
|---|---|
| 1 | **Repos:** any repo the GitHub CLI login can reach. A starting repo is picked when the first message is sent (`POST /api/dorks {repo}`), and the agent may work in others. |
| 2 | **Comment authors:** a `commentPolicy` setting (`packages/shared/src/autonomy.ts`): `all` (the default) or an `allowlist` of GitHub logins (bots by login, for example `coderabbitai[bot]`). The token's owner always passes. The agent comments as the token's owner too, so a comment or review by that login counts as the agent's (and is dropped) when GitHub stamped it while a dork subscribed to the PR was mid-turn, or within 15 s after; written while every such dork was idle or asleep, it is the owner's and wakes the dork. An owner comment made mid-turn is dropped: say it in the chat instead. |
| 3 | **Identity:** the dork comments and pushes as your GitHub CLI login ([GitHub](github.md)). |
| 4 | **Subscriptions:** several dorks may subscribe to one PR, but only one of them, the **lead**, is responsible for it (see "One chat per PR"). A dork auto-subscribes to PRs it creates, and subscribes on its own to other PRs the conversation is about when they relate to its work (the user asks about one or whether to merge it, it checks one's CI). The user can subscribe it to any other PR. At most 50 live subscriptions per dork. |
| 5 | **When a PR is ready, the agent asks to merge** with the `pr_merge_request` tool: a Merge / Not now card in the chat, and the owner's answer is its next turn, so it carries on. Merge merges the commit it asked about. When the owner told it in the chat to merge a PR, it merges it itself instead (see "Asking to merge"). |
| 6 | **Workflows:** the token needs workflow write access, so the agent may fix CI configuration. |
| 7 | **CI fixes: at most `CI_FIX_MAX_ATTEMPTS = 2` in a row per PR.** A third consecutive failure stalls the subscription: no more CI notifications, one transcript event, and one PR comment (posted with the token) saying a human is needed. The counter resets on green CI, a person's comment that passes the policy, a user message to the dork, or a manual resubscribe. |
| 8 | **Validate locally before pushing.** The Stop hook and every CI-failure notification tell the agent to reproduce the failure and run the repo's checks locally before it pushes. |
| 9 | **Merge conflicts and restacks are fixed autonomously.** |
| 10 | **Test against running software.** A Claude turn that changed code is judged by Haiku from its tool calls; one that was not exercised against the running program (only unit tests, mocks or a typecheck) is sent back once with what to start and exercise ([services](services.md), "Live verification"). |
| 11 | **Test, then verify, before the PR.** `gh pr create` or `gh stack submit` is where a change is checked, in order: tested against the running software (row 10's judge, on the turn so far), then, on a box with the Verification engine (Dorks Teams), a `verification_run` started on the commit. Each check refuses the PR once per commit with what to do; the next try goes through. A PR that passed is not judged again at Stop unless the agent edited after it. A `git push` to an open PR's branch is asked for a run once per commit no run reported on ([services](services.md), "Verification"). |

## Asking to merge

A ready PR should not end in a standby note the owner has to notice. The agent calls `pr_merge_request { pr, note }` (MCP, bridge op `merge`, `services/mergeRequests.ts`) as soon as a PR is ready: CI green, comments addressed, approved when the repo needs it. The server checks the PR is one the session opened or follows and is open and not a draft, stores the head commit, and appends a `merge_request` event: one row in the chat with the PR and its title, **Not now** and **Merge** (the agent's note and the commit are in its tooltip). The dork needs attention until it is answered. Asking again for the same PR (after a push) replaces the waiting card.

- **Merge** (`POST /api/dorks/:id/merge-requests/:requestId {merge: true}`) merges with the repository's first allowed method (squash, merge, rebase), pinned to the stored commit, through the same path as the PR tab. The request is claimed first, so it merges once.
- **Not now** (`{merge: false}`) declines.
- Either way a `merge_decision` event updates the card and the outcome is the agent's next turn: merged (the ship follows and wakes it with `deployed` or `ship_failed`), declined (leave it open, do not ask again unless something changes), or failed with GitHub's reason (fix it, push, ask again).
- The outcome is delivered as a `notify` command, so it waits for the turn boundary instead of landing mid-turn as a side note.
- A PR merged or closed another way (on GitHub, from the PR tab) settles a card still waiting for it. A merge a restart interrupted is answerable again; a Merge on a PR that is already merged reads as merged.

The card is for PRs the agent needs merged without having been told to. When the owner says in the chat to merge a PR ("merge the release PR"), that is the approval: the agent merges it itself with `gh pr merge` once it can merge, without a card. It never merges a PR the owner has not told it to merge.

## Fresh screenshots

A screenshot is proof of what the work looks like now, so an old one proves nothing. The bridge notes when each image it shares
goes out (`image.share`, from `screenshot_share`; `infra/bridge/src/fresh-shots.ts`). `screenshot_share` refuses a `path` captured
before the newest uncommitted change in the repository. At the end of a turn, the Stop hook sends the agent back once when its
final answer shows an image (`dorks-image:<id>`) shared before the newest change made in that turn, asking for new screenshots.
Images this bridge did not share are left alone.

## Why the bridge is the channel

Claude Code's native push-into-session feature, Channels, can't be used: it is a research preview behind an allowlist, and its development flag is ignored in `-p` / SDK mode, which is how `dorks-bridge` runs Claude. We don't need it: the bridge owns Claude's stdin (`--input-format stream-json`), and the server already turns `commands` rows into user turns and wakes a sleeping sandbox to deliver them. A notification is one more command kind (`notify`) on that path.

Hooks do the parts only something inside Claude Code can do:

- gate "done";
- watch for PRs being created or merged;
- re-inject state after a resume or compaction.

## Architecture

```
GitHub ◀── conditional GETs every 10 s ── poller ──▶ pr_subscriptions ──▶ inbox (debounce, coalesce) ──▶ commands(notify)
                                              ▲                                                          │ wake if asleep
                                              │ subscribe_pr / unsubscribe_pr (bridge socket)            ▼
sandbox: gh shim / dorks CLI / hooks ──unix socket──▶ dorks-bridge ──stdin──▶ claude -p (stream-json, --settings <hooks>)
```

There are no webhooks, so nothing on the internet has to reach your machine for GitHub. Polling also catches up after the machine sleeps, which webhooks cannot.

## Contract

### Shared (`packages/shared`)

- `src/autonomy.ts` defines the wire types: `prRef`, `subscriptionView`, `notifyKind`, `commentPolicy`, `CI_FIX_MAX_ATTEMPTS` and `NOTIFY_TAG`.
- `src/bridge.ts` has the frame `{ t: "notify", id, text, kinds, prs }` in both `toBridge` and `commandFrame`.
  - It is delivered and acked like `user_message`: same dedupe by id, and an unacked notify counts as `queued`.
  - The bridge writes `text` to stdin verbatim as a user turn.
- `src/events.ts` has two client events: `notify` (the transcript card) and `subscription` (subscribed, ended, stalled).

### Server (`apps/server`)

Tables (`src/migrations.ts`):

- `pr_subscriptions`: one row per dork, repo and PR number, with url, title, head and base refs, head SHA, `source`, `status`, `ci`, `review`, `mergeable`, `ciFixAttempts`, and the poller's bookkeeping (ETags, review and comment cursors). It maps to `subscriptionView`. `repo` is stored lowercase.
  - A new subscription is hydrated by the poller on its first read (title, refs, SHA, state, mergeable). A PR the token cannot see (404) ends the subscription, and so does one that is already closed or merged.
  - Only a human (`source: "user"`) resubscribing resets `ciFixAttempts`; an agent reviving an ended subscription keeps the budget.
- `inbox`: the debounce buffer. `enqueueNotification` (`src/services/notify.ts`) inserts a row and arms the per-dork `notify` timer (5 s, from the first event, not sliding). When it fires, the pending rows are folded into one `notify` command and one `notify` transcript card (`packages/core/src/notifyRender.ts` renders the envelope). Delivered rows are swept after a day.
- `settings.comment_policy` and `settings.github_login` (looked up when the token is saved).
- `commands.kind` includes `notify`.

Lifecycle machine (`packages/core/src/machine.ts`), input `notify`, by state:

| State | Effect |
|---|---|
| `sleeping` / `error` | wake, the same as `user_message` |
| `idle` | deliver |
| `working` | hold, never delivered mid-turn |
| `creating` / `waking` | deliver on ready |

Other rules:

- `turn_idle` with a held notify delivers it. The dork stays `working`: the notify starts the next turn.
- `turn_started` (the CLI's `session_state_changed: running`) moves an `idle` dork to `working`. Claude Code starts turns on its own when a background task or subagent finishes; without it those turns ran while the dork read `idle`, so notifications were released into them (the CLI folds a message that lands mid-turn in as a side note the agent may skip) and the sleep timer could pause the box under them. As a backstop the bridge itself never writes a notify while its agent is mid-turn: it leaves it unacked and walks the commands again at the next idle.
- Pending user messages are always delivered before notifications.
- An unacked notify counts as `queued`, so the dork neither idles nor sleeps under it, and a pause that lands wakes it again.
- A notify command is `released` or held. It is held if the dork is `working` or a user message is unacked when it is folded; sending a user message holds a released one again. The bridge sees a notify only if it is released (or the dork is idle), no user message is unacked, and the sandbox is deliverable (working or idle, no pause in flight). A turn boundary with no user message ahead releases the held ones.

Bridge-facing operations (`rpc` over the socket, see [architecture](architecture.md)):

| op | Purpose |
|---|---|
| `subscribe_pr { repo, number, source: "auto" \| "agent", lead? }` | Idempotent. Appends a `subscription` event. `lead: true` takes the PR over from another chat. |
| `unsubscribe_pr { repo, number }` | Sets `status: ended`. Appends an event. |
| `subscriptions` push | `SubscriptionView[]` for this dork's non-ended subscriptions, re-sent on change. The bridge caches it for hooks and the CLI. |
| `configure` / `gh_token` | Return the GitHub CLI's current token (the same token for every repo it can reach). |

UI operations: `GET/POST/DELETE /api/dorks/:id/subscriptions`, `POST .../subscriptions/resume` (un-stall: resets `ciFixAttempts`), and the `commentPolicy` setting.

### One chat per PR

Several chats (local or cloud, any provider) may follow one PR; `pr_subscriptions.lead` marks the one responsible for it. Only the lead's subscription enqueues notifications (`enqueueNotification` drops the rest), counts CI fix attempts and stalls, starts the ship on a merge and watches the merged branch. The others **watch**: the poller keeps their state (CI, review, mergeability) current, so the PR shows in the chat's panel and in `pr_list` (marked WATCHING, with the lead chat's title as `leadChat`), and nothing about it wakes their agent.

- The chat that opened the PR (`source: auto`) leads it. Otherwise the first subscriber leads and later ones watch.
- `pr_subscribe { lead: true }` (`dorks pr sub <pr> --lead`) takes the PR over when the user asks a chat to; the previous lead goes back to watching, with a transcript line.
- When the lead stops following an open PR (unsubscribes, is archived or deleted), the best watcher takes over (the PR's opener, then one the owner subscribed, then the oldest) and is told so in its transcript. `electLeads` runs before every poller pass, so an archived lead hands over within a pass; unarchived, it watches.
- A PR that closes or merges keeps its lead: that chat follows the ship.

How agents subscribe on their own: the SessionStart context and the `pr_subscribe` description ask the agent to subscribe without asking to a PR the conversation is about when it relates to the chat's work, and to skip PRs mentioned in passing. Claude's `PostToolUse` hook backs that up: after a `gh pr view|checks|diff|merge|review|comment|…` or `gh api repos/…/pulls/<n>` on a PR the chat does not follow, it adds one reminder (`additionalContext`, once per PR per session); the agent judges whether the PR is related.

### Poller (`src/services/poller.ts`)

Every 10 s, while any subscription is active, for each subscribed PR it reads, with conditional requests (`If-None-Match`; a 304 is free against the rate limit):

- the PR (head, base, state, mergeability);
- reviews, and conversation and review comments since the last cursor;
- the check suites of the head.

A merge is attributed to the PR's `merged_by`; a plain close to the issue's `closed_by` (one extra read, only when the PR is closed and not merged). After a merge, the PR's branch is read every 30 s for two hours (`pollMergedBranch`, same-repo heads only): when it gains commits on top of the head that merged (compare says `ahead`; a branch recreated from the base does not count) and no open PR comes from it (a push neither hook saw), the agent gets one `pushed_after_merge` notification, to move those commits to a new PR from the base. The `closed` notification for a merge says the same up front: don't push to this branch again. A merge ends the subscription and starts a **ship**, which follows the merge commit's workflows, checks and deployments in the same pass, and wakes the agent once when it is live (`deployed`: verify it there, `ship_verify`) and once if it fails (`ship_failed`): [shipping](shipping.md).

It turns differences into PR events (`pr_closed`, `pr_synchronize`, `pr_base_changed`, `review`, `comment`, `check_suite`, `ci_green`, `mergeable`) and applies them in one transaction per subscription (`src/services/githubIngest.ts`):

- Drop comments and reviews the agent wrote (the token's login, stamped during a turn, see decision 2) or rejected by `commentPolicy`. The agent's own pushes and closes still update the subscription; they just wake nobody. CI results and base-branch pushes are not filtered by sender: they describe the code.
- Check suites are matched on the current head SHA, which also keeps a fork's same-named branch out.
- CI: a failing suite is handed to the agent while `ciFixAttempts < CI_FIX_MAX_ATTEMPTS`. A push after a delivered failure counts as an attempt. The failure after the last attempt stalls the subscription (transcript event, and one PR comment posted with the token), and nothing about CI is delivered while stalled. Attempts reset as in decision 7. A passing suite alone is not green: green means every check suite of the head passed. `ready` needs green CI and an approval, once per head SHA.
- A conflict is detected when a PR's mergeability turns false, or its base moves.
- Failures: rate limits wait until the reset time; a rejected token backs off 5 minutes; a PR the token cannot see ends its subscription.

Rendering is done by the server: one `<dorks-event>` envelope per notification, one section per PR, then instructions.

- CI failure: "fetch the failing logs with `gh run view --log-failed`, reproduce locally, fix, run the checks locally, then push. This is attempt n of 2."
- Review comments: "address each comment, reply to it with `gh`, validate locally, push."
- Conflict: "rebase or merge the base, resolve, validate locally, push (force-with-lease for rebases)."
- Ready: "ask the owner to merge with `pr_merge_request`, unless they already told you to merge it: then merge it yourself."

### Bridge (`infra/bridge`)

- **`notify` frames** are written to stdin like `user_message`, and deduped and journaled the same way.
- **Local RPC**: the credential socket is a small JSON-lines RPC (`<sock dir>/cred/cred.sock` when Claude runs as a separate user, else `<sock dir>/cred.sock`). The sock dir is `$XDG_RUNTIME_DIR/dorks-bridge-<dork id>` (under `/run` as root, `/tmp` without a runtime dir), never under the home directory: Boat restores a snapshot's `/home/user` lazily and swaps the real directory in about a minute after boot, which leaves a socket bound before the swap unreachable. Methods: `token`, `pr.sub`, `pr.unsub`, `pr.list`, `hook.stop`, `hook.postToolUse`, `hook.sessionStart`. `pr.*` call the server through the bridge socket; `pr.list` reads the cached subscription push. The bridge sets `DORKS_SOCK` (the socket path) in Claude's environment so the CLI, the shim and the hooks find it.
- **`dorks` CLI** (the same binary, run as `dorks`: the role is chosen by the name it is invoked as, see [infra/bridge/README.md](../infra/bridge/README.md)): `dorks pr sub <url|owner/name#n>`, `dorks pr unsub ...`, `dorks pr list [--json]`, `dorks hook <event>` (reads hook JSON on stdin, prints hook JSON on stdout).
- **MCP tools** (`dorks mcp`, `infra/bridge/src/mcp.ts`): the same operations as typed tools. The bridge writes `<state>/claude-mcp.json` and starts Claude with `--mcp-config`; Claude Code launches `dorks mcp` as a stdio MCP server that forwards to the bridge RPC. Tools: `mcp__dorks__pr_subscribe`, `mcp__dorks__pr_unsubscribe`, `mcp__dorks__pr_list` (all `source: "agent"`, so only a human resumes a stalled subscription).
- **`gh` shim** (installed ahead of the real `gh` on `PATH` in the snapshot; the real one is found through `DORKS_REAL_GH`):
  - It gets the token from the socket, sets `GH_TOKEN`, and execs the real `gh`, so everything works, including the `gh stack` extension.
  - After a successful `gh pr create`, it parses the PR URL from stdout and calls `pr.sub` with `source: "auto"`.
  - It never blocks or alters output.
- **Multi-repo**: `configure` names the starting repo. Any other `github.com` repo the agent clones uses the same credential helper, configured globally for the Claude user (`credential.https://github.com.helper`).
- **Hooks** are written to `<state>/claude-settings.json` and passed with `claude --settings <file>`. `--settings` sits above the user's and the project's settings and hooks from every source run, so a repo's own `.claude/settings.json` hooks still fire. All of them are command hooks running `dorks hook <stop|post-tool-use|session-start>` (through the bundle's absolute path, so they do not depend on `PATH`). The command reads the hook JSON on stdin, calls the matching method on `DORKS_SOCK` and prints the answer; **it fails open** (any error: exit 0, no output). The same file sets `attribution` to empty: Claude Code never attributes commits or PRs itself. For a dork created with Code Mode on (Settings, on by default), it also sets `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE` in its `env` block, the only place `claude -p` reads it from.

| Hook | Behaviour |
|---|---|
| `Stop` | Two gates, one block. **Verify** (Claude and Codex, [services](services.md)): when the turn changed code, a small model (Haiku, or the lightest model the ChatGPT plan lists, on an ephemeral Codex thread) judges whether it was exercised against the running software; if not, the reason says what to start (the build's services) and exercise. **Ship**: scans the repos under the workdir with local git reads. If a working tree has uncommitted changes (ignored files aside), a branch has commits its remote counterpart doesn't, or has commits beyond the default branch and was never pushed, or was pushed and has no PR (cached subscriptions first, then `gh pr list --head`; any PR state counts; unknown never blocks), it blocks with a reason. The reason tells the agent it is authorized to ship without asking, then to validate locally (tests, typecheck, lint for what changed, using the repo's scripts), commit, push, and open a PR with `gh pr create`; it may skip only work the user said not to PR, or scratch output. Otherwise it allows the stop. It cannot loop: `stop_hook_active` always allows, a condition is raised once per session (persisted, forgotten when it clears), and a turn answering a `ready` notification is not gated. |
| `PreToolUse` (Bash) | Besides filling in secure inputs, the **push guard** (`push-guard.ts`): a `git push` (through `cd`, `git -C`, `bash -c`, any refspec form) whose branch's latest PR is merged or closed is denied with "PR #N (url) was already merged at <time>; this push to <branch> would not reach <base>. Create a branch from origin/<base>, cherry-pick your commit, and open a new PR." It asks `gh pr list --head <branch> --state all` (fork PRs and the default branch left out, answers cached 10 s, at most 5 s), and lets a branch that only reuses an old PR's name through (the PR's head is not in what is pushed). When something earlier in the same command may switch branches (`git switch -c`, `checkout`, `branch -m`, a script it cannot read), HEAD is not trusted: only a push naming its destination branch is checked, so `git switch -c followup && git push -u origin HEAD` goes through. It fails open: GitHub unreachable lets the push run, with a warning in `additionalContext`. |
| `PostToolUse` (Bash) | Detects `gh pr create` / `gh stack submit` URLs in the tool result (a backup for the shim; idempotent) and `gh pr close` results, then subscribes (`auto`) or unsubscribes. A `gh pr merge` keeps its subscription so the poller ingests the merge and follows the ship. When the command inspected a PR the chat does not follow, adds a one-time reminder that it may subscribe ("One chat per PR"). |
| `SessionStart` (`startup`, `resume`, `compact`) | Adds `additionalContext` listing the subscribed PRs (`repo#n`, title, CI, review, mergeable, attempts n/2, stalled), a reminder of how autonomy works, the ask to test every change against running software, and the build's services. |

Codex, OpenCode and Antigravity have no Claude Code settings file: the bridge calls the same `hook.*` methods itself from their event streams. `Stop` runs when a turn completes, with `stop_hook_active` for the turn a block started (so it is never sent back twice in a row) and the turn's last answer; `PostToolUse` runs on every finished shell command, and so does the push guard, after the fact: a push that landed on a merged or closed PR's branch is told to the agent at once as a message (mid-turn, Codex's `turn/steer`); the `SessionStart` context goes in ahead of the first turn after a start or resume (Codex: also after a compaction). A block's reason is sent as the next turn.

## Open checks (need real accounts)

1. Pushes made with the token trigger Actions and appear as check suites on the PR head.
2. `gh run view --log-failed` works with the Actions read permission.
3. Time from a CI failure to the agent's first token with a real Boat sandbox that was asleep (target under 60 s, plus up to one 10 s poll and the 5 s debounce).
4. `gh stack` behaviour through the shim, and what a restack looks like to the poller.
5. Check suites created by other apps (GitHub Actions) are returned by the head's check-suites read. CI that reports only through commit statuses is not covered yet.
