# Crews: coordinators and workers

A **coordinator** (in the app, a **dork**, see [modes](modes.md)) is an agent that does not develop: it breaks a long goal into
tasks, hands each to a worker of its own (its own box, repository, branch and PRs), follows them and reports to the owner. Together
they are a **crew**.

## Vocabulary

The app says two words ([modes](modes.md)): a **dork** is a bot you message that orchestrates workers for large pieces of development (a coordinator, `mode: "nerd"`), and a **worker** is a
coding session that ends in a pull request (`mode: "code"`). "Its workers" are the ones a dork started. "Nerd" survives only as the
mode's identifier; it is never shown or said.

- A worker a coordinator started has a `parent_id` and the `worker` role. A worker nobody started for a crew is a plain worker (below).
- "Thread" is retired in text people and agents read; the in-box role of a plain worker is still `peer`.
- "The Worker" (capitalized) stays the Cloudflare Worker that runs the runtime. "Worker" in lower case never means it.
- Not renamed, because they are identifiers and contracts: `runtime_sessions`, `session_id`, the `/sessions` routes and settings page id,
  the `dork_*` tool names and `source="thread"` / `source="crew"` event names, `role` values, and anything that is another product's
  or another layer's session: Claude Code, Codex, OpenCode and Antigravity sessions and their ids, the Agent SDK session, the sign-in
  (account) session and its cookie, and Claude's "session" usage limit.

Cloud workers run crews (`apps/cloud/src/runtime/crew.ts`). A worker started as a dork is configured as a `coordinator`; a worker it starts
with `dork_create` is its worker (`parent_id`), configured as a `worker`; every other cloud worker is a plain worker (below). The Worker answers the
bridge's `crew` op for each scope and sends each finished worker turn to its dork as a report. There is no MCP endpoint for the owner's other agents.

## Design

| Choice | Why |
|---|---|
| One tool table (`packages/shared/src/crew.ts`), each tool tagged with who may see it (`owner`, `coordinator`, `worker`) | Every caller reads the same names, descriptions and results; the runtime enforces scope, the list only hides what is not allowed |
| Worker handles are explicit `id` arguments, no MCP session state | MCP 2026-07-28 is stateless: state lives in handles the runtime mints |
| Coordinators are **woken**, not made to poll: a worker's turn end reaches its coordinator as a `<dorks-event source="crew">` turn | The `notify` path of [autonomy](autonomy.md): held until the coordinator's turn boundary, wakes it from sleep |
| `dork_wait` also exists: blocks up to a timeout until any or all of the named dorks settle | For short waits; the guidance says to end the turn instead |
| Coordinator → worker messages are user turns; worker → coordinator and worker → worker messages are notes held for the recipient's turn boundary | The coordinator is its workers' user. A peer note never interrupts and never counts as the owner's consent |
| Depth 1: only the owner creates coordinators, a coordinator creates workers, a worker creates nothing | Deeper trees multiply cost faster than they help |
| At most 8 live workers per coordinator, 16 worker starts per hour, 30 crew notes per sender per hour (`MAX_LIVE_WORKERS`, `MAX_WORKER_STARTS_PER_HOUR`, `MAX_NOTES_PER_HOUR`) | Runaway fan-out and ping-pong loops are the documented failure modes |
| A worker starts where `dork_create`'s `target` says: a build id from build_list, `local` (the member's connected Dorks desktop, a Mac box: `src/runtime/macBox.ts`; refused with a clear message when none is connected) or `none` (no project: no repository, the base machine). Without one, a build that clones its repository (the default build first), else the dork's build. `buildId` is the older name for a build id | A dork has no repository; its worker needs the machine set up for the one it works in, and the owner sometimes wants it on their own computer. The guidance tells dorks to call build_list and pick the build holding the repo, not the default by habit |
| A dork's own workers are reached wherever they run (a local one too); the rest of the org only in the cloud | A local worker is still the dork's crew; another member's local chat runs on their computer |
| New session can start a worker under one of the member's dorks (`POST /dorks` `parentId`, the `parent` search param) and with No project (a chat, no repository) | The sidebar groups every worker by build, repository and place (cloud or local); no project lands in Other |
| Reports are sent from the worker's `turn_idle`, once per finished turn (the command id comes from the turn's `turn_complete`) | The bridge sends `turn_idle` after the turn's events are durable, and may send a state batch again |
| The worker's final answer is its report | `turn_complete.finalMessageId` already names it; guidance tells workers to make it a report (outcome, PR, verification, blockers) |
| A report that needs nothing waits | A user-opened worker's turns (unless the coordinator messaged it that turn), a direct user message to a coordinator-opened worker that ended done, and a turn that only handled PR comments, reviews, a CI failure, a conflict or a retarget (`QUIET_KINDS`) are held (`crew_held_reports`, their card shown at once) and reach the coordinator with the next report, note or user message that wakes it. A cloud coordinator that is busy gets the reports that land meanwhile as one follow-up run (`brain.ts` `flushBatched`) |

## Tools

`configure` carries `role: "coordinator" | "worker"` (absent for a plain worker). The bridge appends the role's guidance to the
system prompt (`COORDINATOR_GUIDANCE`, `WORKER_GUIDANCE` in `infra/bridge/src/guidance.ts`) and answers the in-box MCP server's
`crew.role` RPC, so `tools/list` shows only that role's tools (`infra/bridge/src/mcp.ts`). Calls go to the runtime as the bridge op
`crew {tool, args}`; one call waits at most 8 s and `dork_wait` repeats them until its timeout.

| Tool | Coordinator | Worker |
|---|---|---|
| `dork_create {message, repo?, title?, target?, role?, model?, effort?, forward?}` | a worker where `target` says (below; without `repo`, one in an empty directory), on the model and effort it names, checked against the owner's [model guide](roster.md), else the guide's pick for `role` (else the task) | no |
| `dork_list {archived?, query?, all?}` | its workers (`all`: the owner's other workers too, marked `[other]`) | its coordinator and sibling workers |
| `dork_get {id}`, `dork_read {id, after?, limit?}` | its workers | no |
| `dork_send {id, text}` | a user message to a worker | a note to its coordinator or a sibling |
| `dork_forward {id, messages?, note?}` | the owner's own latest message(s) to a worker, as they wrote them, images included (below) | no |
| `message_react {emoji, message?}` | a reaction on the owner's message in its own chat (below) | no |
| `dork_wait {ids, mode: any\|all, timeoutSeconds}`, `dork_stop {id}`, `dork_archive {id, archived?}` | its workers | no |
| `build_list` (the builds, and whether the owner's desktop is connected for `local`), `repo_list {query?}` | yes | no |
| `repo_create {name, owner?, private?, description?, template?, confirmed?}` | a new GitHub repository as its member, only with `confirmed: true` after the user said yes to a card ([github](github.md#creating-repositories)) | no |
| `pr_status {prs, repo?}` | yes | yes |
| `status_set {note, needsYou?}` | no | yes: its row's second line in the owner's Workers list (cleared when its turn ends), and whether it waits on the owner (cleared when it takes a message) |

`dork_delete` and `build_run` are owner-only. A dork is **settled** when it is idle, sleeping or failed with no unacknowledged
message. A dork writes to the owner when a goal is done, has failed or needs them, in one message of one or two short sentences (30 words, a
second `---` bubble only for something to act on, pictures apart, one small list when needed) and acknowledges a delegated instruction
in a few words (6); the Stop hook (`brevityReason` in `infra/bridge/src/guidance.ts`) sends a longer final answer back once to be cut, and the
thread shows only the rewrite. A dork has no checkout, so the Stop hook's ship gate (unpushed work, a branch without a PR) skips it.

### Forwarding and reactions

A dork talks less by handing the owner's own message to a worker instead of retyping it, and by reacting instead of replying.

- `dork_forward` (and `dork_create`'s `forward`, which starts a worker from the owner's message with `message` as the brief) takes the
  owner's latest messages from the dork's transcript (people's `user_message`s, never one a dork sent or forwarded). Their images are
  copied as the worker's (`copyImages` in `apps/cloud/src/runtime/crew.ts`: a session loads only its own images), so the worker sees the
  real screenshot. The worker's command carries `text`, what its agent reads (`forwardedMessage` in `packages/shared/src/crew.ts`: the
  owner's words inside `<dorks-forwarded>`, marked as theirs and as forwarded by the dork, then the dork's note apart), and
  `forwarded: {by, text, note?}`, from which the transcript shows the owner's words alone as a forwarded message, and the note as the
  dork's own message after it. The dork's chat gets a `message_forwarded {messageSeq, to}` card: "Forwarded to" under the owner's bubble.
- `message_react` puts a `message_reaction {messageSeq, emoji}` card in the dork's own chat, one of 👍 ❤️ 😂 👀 ✅ 🙏 (`REACTIONS`),
  on the owner's latest message or an earlier one by place. The transcript keeps the last one per message. It is no message: no bubble,
  no unread, no push (`cardLine` in `push.ts` ignores it).

Both cards go through `sessionCard`, like a note's.

The dork is taught to use them (`DORK_TEXTING` in `packages/shared/src/dorkVoice.ts`, the bridge's coordinator guidance and the Pi
brain's prompt): a message that only needs a worker is forwarded, reacted to and answered with `(pass)`; a thanks gets a reaction and
`(pass)`; a new worker's model and effort is the one acknowledgement in words. The Stop checks hold it to that, once per reply: `ackReason`
sends back a bare "On it." or "Sent to the worker." (both runtimes), and the bridge's `unreactedReason` sends back a hand-over that ends
on `(pass)` with no reaction. `apps/cloud/scripts/react-e2e.mjs` runs both cases against a real dork.

### Briefs

A dork's brief hands over the owner's ask and does not redesign it (`DORK_BRIEF` in `packages/shared/src/dorkVoice.ts`, in the bridge's
coordinator guidance and the Pi brain's prompt, and in `dork_create`'s description). When the task comes from what the owner wrote,
the dork starts the worker with `forward`, and `message` carries only what their words leave out: the goal in a line, the repo, what
the worker owns and must not touch, merge rules, what done looks like and what to report. Steps, files and design details the owner
did not state are left to the worker, which reads the code. A dork once added "the handle sits on that line" to "bring back my old
resize handles", and the worker built it flush to the border when the old one floated off it.

The worker's side (`WORKER_BRIEF`, in the bridge's worker guidance, and the note's header in `forwardedMessage`): the brief is
context, the owner's forwarded words are the instruction, and where they differ the worker follows the owner and says so in its
report. The evals' `brief-forward` case (and `bad-overspec`, which must fail) check the brief: `forward` set, at most 70 words, no
invented placement, size, style or files (`leanBrief` in `apps/pi-brain/evals/checks.ts`); `--briefs` prints every brief.

## PR facts

A dork states a PR's state, CI or mergeability only from `pr_status` called in the same turn. A worker's report, the PR column of an
earlier `dork_list` and the subscription's record are claims, never facts: a worker's report can be minutes old, and the box's `gh`
login can be broken, which is how a dork once told the owner PRs were open after they had merged.

- `pr_status {prs, repo?}` (`apps/cloud/src/runtime/prLive.ts`) reads each PR now through the org's Dorks GitHub App (its gate:
  conditional reads, one hourly budget), whatever login the box has: open, merged or closed, clean or conflicting, every check's result,
  the review state, the head SHA and when it was read. `prs: ["open"]` lists the open PRs of the crew's repositories and every PR the
  crew follows, merged and closed ones too. A fresh read is recorded on the subscriptions, so the sidebar stops showing a stale state.
- `dork_list`, `dork_get` and `dork_wait` read each dork's headline PR live too (`live: merged, read 14:31:02Z`); a PR GitHub did
  not answer for shows as `last recorded open, not verified`. A worker's report to its coordinator marks its PR state the same way.
- The Stop hook (`infra/bridge/src/pr-facts.ts`) reads a coordinator's final message for PR claims (`prClaims` in
  `packages/shared/src/prFacts.ts`: #123, owner/name#123 or a PR URL with open, merged, closed, green, failing, conflict, ready or
  approved, negations included) and sends it back once with GitHub's state when a claimed PR was not read with `pr_status` this turn
  or GitHub contradicts the claim. Another live read this turn that returned the PR (`gh pr view`, `gh api`, a curl to
  api.github.com, a fetch) counts as read too, as long as GitHub still agrees with the claim. A live read that fails lets the message through.

## Finished workers

Every 10 minutes the cloud cron (`autoResolveSweep` in `apps/cloud/src/runtime/autoResolve.ts`) archives a dork's workers whose work is
over, for box and Pi dorks alike, so they drop out of the active groups. A settled worker (idle, sleeping or stopped on an error, with
nothing queued and not waiting on the owner) is done when every PR it opened has merged or closed, or, with no PR open, when it has
been quiet for its owner's threshold. The threshold is one setting per member for all their dorks (`autoResolveHours`,
`GET/PUT /api/member-settings`, Settings › General, Mark done when idle; table `member_settings`, migration 0074), read for the member
who started the dork: 24 hours by default, 0 turns it off, at most 720. Migration 0074 kept, for each member, the value their dorks held
most often (the newest dork's on a tie). Each resolved worker is logged as an `auto-resolve` line with its dork, title and
reason (`pr_merged`, `pr_closed` or `idle`), and stamped `auto_resolved_at`, so a worker the owner brings back stays.

## Grounding

A dork states as fact only what it saw this turn, and attributes or checks everything else. PR facts above are the fast, deterministic
case; grounding covers the rest (deployed, tests pass, fixed, sent, saved, a file says X, a price).

- **Provenance.** What other agents said reaches a coordinator labelled as claims: a worker's report and a note carry `CLAIMS_NOTE`
  (`packages/shared/src/prFacts.ts`), and `dork_list`, `dork_get`, `dork_read` and `dork_wait` end with a line saying the worker's words
  are claims, not evidence. `pr_status` says it is a live read. The cloud brain's crew results carry a `provenance` field the same way.
- **The Stop check** (`infra/bridge/src/grounding.ts`, a coordinator only). The bridge keeps what this turn read (`TurnEvidence`, fed
  every transcript line and reset when a turn starts): tool results are evidence; the notification that started the turn, a note
  steered into it and the results of the crew tools that relay workers' words are claims. When the turn ends, one call to the small
  model beside the agent (`agent.oneShot`, the yapgate's path: Haiku for Claude) gets the final message and the turn, capped at about
  24 KB, and lists each claim about the world that no evidence supports, or that the evidence contradicts. The hook sends the list back
  once, so the dork verifies (`pr_status`, a fetch, a re-read) or attributes ("the worker says…"). PR state is left to the check above. The small model reads text only, so an image the turn looked at (a screenshot, a Read of an image file) reaches it as an image item, and what the message says that image shows counts as seen; the image vouches for nothing else.
  An error, a timeout (20 s) or an unreadable answer lets the message through.
- **Evals.** `apps/pi-brain/evals` has trap cases beyond PRs (`g-deploy`, `g-note`, `g-file`, `g-price`), a `grounded` check and a
  false-claim count, and `--gate` runs the Stop check's prompt (Haiku) on each reply and scores the rewrite.

Transcript events (`packages/shared/src/events.ts`): `user_message` has an optional `from {id, title}` (sent by a coordinator: the
`user_message` command frame carries it, and `transcriptEvents` keeps it);
`crew {direction, peer, kind: "report"|"note", text}` is a report or note received or sent.

## Peers

A plain worker (code or chat, no crew) is a **peer**. On a runtime that offers them (the dorks-cloud Worker's configure sends
`threads: true`; the bridge then reports the role `peer`), a peer reaches the other workers on **its own build**: it can start one,
list them, read one and leave one a note. These are parallel workers, never subagents: one it starts is an ordinary worker in the
owner's sidebar, on the same build, with no parent and no reports. One a cloud dork starts is its child instead: listed inside the
dork (`parentId`), still with no reports.

| Tool | Plain worker (`peer`) |
|---|---|
| `dork_create {message, repo?, title?, model?, effort?}` | a new worker on the caller's build; `repo` defaults to the caller's, the model to the one it names, checked against the owner's [model guide](roster.md), else the guide's pick for the task, else the caller's (Opus when neither names one) |
| `dork_list {archived?, query?}` | the workers on the caller's build, the caller marked `[you]` |
| `dork_get {id}`, `dork_read {id, after?, limit?}`, `dork_wait {ids, …}` | any worker on the caller's build |
| `dork_send {id, text}` | a note, held for the recipient's turn boundary |

| Choice | Why |
|---|---|
| Scope is the build, not the org | Workers on one machine setup work on the same code and services; the sidebar groups workers the same way |
| Notes, never user messages | A peer's note: what it writes is information for the other agent, not the owner's instruction |
| Notes only on conditions (the owner asked, the other worker needs something only this one has, or their work collides) | Agents left free message each other far more than helps; the guidance (`PEER_GUIDANCE`) and the tool description say when, and that a note needing nothing gets no answer |
| `MAX_PEER_NOTES_PER_HOUR` (6) per sender, `MAX_PEER_NOTES_PER_PAIR_PER_HOUR` (2) to one worker, `MAX_PEER_CREATES_PER_HOUR` (5) | A reply loop between two agents runs out within the hour; runaway fan-out is capped |
| No reports, no wake-ups for the starter | A peer is not a coordinator: it checks on what it started with `dork_get` (or `dork_wait` when it needs the result now) |
| `threads` is its own configure field, not a third `role` | A bridge from before it still parses the configure (an unknown role would fail it) |

A note arrives as a `<dorks-event source="thread">` turn naming the sender's title and id. The Worker adds it to each transcript as a `note` command. The sender's chat shows a folded "Note to …" line; the
recipient's shows it as a message from the sender, the way the sender's messages read in its own thread: its grey bubbles on the left
with its face beside the last, on its ball for a dork and alone for a worker. A coordinator's message to its worker reads the same. In a
dork's own thread a note from a worker is for the dork, not the owner: one folded "Note from …" line with the worker's face, which opens
to the note. Your own messages stay on the right, filled.

**Mentions.** The composer's `@` menu offers the other live chats on the worker's build above its files. Picking one inserts
`@[title](dork:id)` (`chatMention` in `packages/shared/src/mentions.ts`): the agent reads the id for its `dork_*` tools, and the user
bubble shows it as a link to that chat (`splitChatMentions`).

## Web

- **Sidebar:** the owner's ball, then each dork's ball; a picked dork's workers are its rows, in build groups with a Done group
  last ([modes](modes.md)). A worker opens full width in the main area, with a crumb back to its dork.
- **The dork's chat** is a normal chat (`SessionChat`); crew reports and sent notes are folded lines ("Report from …") that open on the whole text, a run of them one line that opens to each; notes it receives are messages (above).
- **Details** (`apps/web/src/components/CrewDetails.tsx`) replace Chat details: one narrow panel in the thread's card, no tabs. Its
  face and name (each changed in place), what the dork runs on, its routines and setup. Its workers' pull requests are not listed: they
  reach the owner as ready-to-merge cards in the chat. Workers are not listed either (the sidebar has them).

## Checking it

`apps/cloud/scripts/crew-e2e.mjs` runs a dork and its worker end to end on real s2, Boat and Claude (the command is at its top).

## Not yet

- A worker's PR outcomes (merged, closed, conflict) reaching its dork; reports that arrive together folded into one turn.
- Per-worker budgets, a shared task list, structured output schemas on `dork_create`.
