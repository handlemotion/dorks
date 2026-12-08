# Crews: coordinators and workers

A **coordinator** (in the app, a **nerd**, see [modes](modes.md)) is a session that does not develop: it breaks a long goal into
tasks, hands each to a **worker** session (its own box, repository, branch and PRs), follows them and reports to the owner. Together
they are a **crew**.

Cloud sessions run crews (`apps/cloud/src/runtime/crew.ts`). A session started as a nerd is configured as a `coordinator`; a session it starts
with `dork_create` is its worker (`parent_id`), configured as a `worker`; every other cloud session is a thread (below). The Worker answers the
bridge's `crew` op for each scope and sends each finished worker turn to its nerd as a report. There is no MCP endpoint for the owner's other agents.

## Design

| Choice | Why |
|---|---|
| One tool table (`packages/shared/src/crew.ts`), each tool tagged with who may see it (`owner`, `coordinator`, `worker`) | Every caller reads the same names, descriptions and results; the runtime enforces scope, the list only hides what is not allowed |
| Session handles are explicit `id` arguments, no MCP session state | MCP 2026-07-28 is stateless: state lives in handles the runtime mints |
| Coordinators are **woken**, not made to poll: a worker's turn end reaches its coordinator as a `<dorks-event source="crew">` turn | The `notify` path of [autonomy](autonomy.md): held until the coordinator's turn boundary, wakes it from sleep |
| `dork_wait` also exists: blocks up to a timeout until any or all of the named dorks settle | For short waits; the guidance says to end the turn instead |
| Coordinator → worker messages are user turns; worker → coordinator and worker → worker messages are notes held for the recipient's turn boundary | The coordinator is its workers' user. A peer note never interrupts and never counts as the owner's consent |
| Depth 1: only the owner creates coordinators, a coordinator creates workers, a worker creates nothing | Deeper trees multiply cost faster than they help |
| At most 8 live workers per coordinator, 16 worker starts per hour, 30 crew notes per sender per hour (`MAX_LIVE_WORKERS`, `MAX_WORKER_STARTS_PER_HOUR`, `MAX_NOTES_PER_HOUR`) | Runaway fan-out and ping-pong loops are the documented failure modes |
| A worker starts on a build that clones its repository (the default build first), else the nerd's build | A nerd has no repository; its worker needs the machine set up for the one it works in |
| Reports are sent from the worker's `turn_idle`, once per finished turn (the command id comes from the turn's `turn_complete`) | The bridge sends `turn_idle` after the turn's events are durable, and may send a state batch again |
| The worker's final answer is its report | `turn_complete.finalMessageId` already names it; guidance tells workers to make it a report (outcome, PR, verification, blockers) |

## Tools

`configure` carries `role: "coordinator" | "worker"` (absent for a plain session). The bridge appends the role's guidance to the
system prompt (`COORDINATOR_GUIDANCE`, `WORKER_GUIDANCE` in `infra/bridge/src/guidance.ts`) and answers the in-box MCP server's
`crew.role` RPC, so `tools/list` shows only that role's tools (`infra/bridge/src/mcp.ts`). Calls go to the runtime as the bridge op
`crew {tool, args}`; one call waits at most 8 s and `dork_wait` repeats them until its timeout.

| Tool | Coordinator | Worker |
|---|---|---|
| `dork_create {message, repo?, title?, buildId?, model?, effort?}` | a worker (without `repo`, one in an empty directory) | no |
| `dork_list {archived?, query?, all?}` | its workers (`all`: the owner's other sessions too, marked `[other]`) | its coordinator and sibling workers |
| `dork_get {id}`, `dork_read {id, after?, limit?}` | its workers | no |
| `dork_send {id, text}` | a user message to a worker | a note to its coordinator or a sibling |
| `dork_wait {ids, mode: any\|all, timeoutSeconds}`, `dork_stop {id}`, `dork_archive {id, archived?}` | its workers | no |
| `build_list`, `repo_list {query?}` | yes | no |
| `status_set {note, needsYou?}` | no | yes: its row's second line in the owner's Sessions list (cleared when its turn ends), and whether it waits on the owner (cleared when it takes a message) |

`dork_delete` and `build_run` are owner-only. A dork is **settled** when it is idle, sleeping or failed with no unacknowledged
message. A nerd writes to the owner in at most 4 short lines plus one small list or table; the Stop hook (`brevityReason` in
`infra/bridge/src/hooks.ts`) sends a longer final answer back once to be cut.

Transcript events (`packages/shared/src/events.ts`): `user_message` has an optional `from {id, title}` (sent by a coordinator: the
`user_message` command frame carries it, and `transcriptEvents` keeps it);
`crew {direction, peer, kind: "report"|"note", text}` is a report or note received or sent.

## Threads

A plain session (code or chat, no crew) is a **thread**. On a runtime that offers them (the dorks-cloud Worker's configure sends
`threads: true`; the bridge then reports the role `peer`), a thread reaches the other threads on **its own build**: it can start one,
list them, read one and leave one a note. These are parallel sessions, never subagents: a thread it starts is an ordinary session in the
owner's sidebar, on the same build, with no parent and no reports. One a cloud nerd starts is its child instead: listed inside the
nerd (`parentId`), still with no reports.

| Tool | Thread (`peer`) |
|---|---|
| `dork_create {message, repo?, title?, model?, effort?}` | a new session on the caller's build; `repo` defaults to the caller's, the model to the caller's |
| `dork_list {archived?, query?}` | the sessions on the caller's build, the caller marked `[you]` |
| `dork_get {id}`, `dork_read {id, after?, limit?}`, `dork_wait {ids, …}` | any session on the caller's build |
| `dork_send {id, text}` | a note, held for the recipient's turn boundary |

| Choice | Why |
|---|---|
| Scope is the build, not the org | Threads on one machine setup work on the same code and services; the sidebar groups sessions the same way |
| Notes, never user messages | A thread is a peer: what it writes is information for the other agent, not the owner's instruction |
| Notes only on conditions (the owner asked, the other thread needs something only this one has, or their work collides) | Agents left free message each other far more than helps; the guidance (`PEER_GUIDANCE`) and the tool description say when, and that a note needing nothing gets no answer |
| `MAX_PEER_NOTES_PER_HOUR` (6) per sender, `MAX_PEER_NOTES_PER_PAIR_PER_HOUR` (2) to one thread, `MAX_PEER_CREATES_PER_HOUR` (5) | A reply loop between two agents runs out within the hour; runaway fan-out is capped |
| No reports, no wake-ups for the starter | A thread is not a coordinator: it checks on what it started with `dork_get` (or `dork_wait` when it needs the result now) |
| `threads` is its own configure field, not a third `role` | A bridge from before it still parses the configure (an unknown role would fail it) |

A note arrives as a `<dorks-event source="thread">` turn naming the sender's title and id. The Worker adds it to each transcript as a `note` command. The sender's chat shows a folded "Note to …" line; the
recipient's shows it as a message from the sender, on the left in an outlined bubble under its mark, title (a link to its chat) and
repository, the way a teammate's or a coordinator's message shows. Your own messages stay on the right, filled.

**Mentions.** The composer's `@` menu offers the other live chats on the session's build above its files. Picking one inserts
`@[title](dork:id)` (`chatMention` in `packages/shared/src/mentions.ts`): the agent reads the id for its `dork_*` tools, and the user
bubble shows it as a link to that chat (`splitChatMentions`).

## Web

- **Sidebar:** nerds have their own group ([modes](modes.md)); workers have no rows, they live inside their nerd.
- **The nerd's chat** is a normal chat (`SessionChat`); crew reports and sent notes are folded lines ("Report from …") that open on the whole text; notes it receives are messages (above).
- **Details** (`apps/web/src/components/CrewDetails.tsx`) replace Chat details: **Sessions** (the workers grouped Needs you, In
  progress, In review, Failed and Done), **Artifacts** (the screenshots and previews of the nerd and every worker) and one tab per worker
  pull request. A worker opens in place inside Sessions, with its chat, or full screen with a crumb back to the nerd.

## Checking it

`apps/cloud/scripts/crew-e2e.mjs` runs a nerd and its worker end to end on real s2, Boat and Claude (the command is at its top).

## Not yet

- A worker's PR outcomes (merged, closed, conflict) reaching its nerd; reports that arrive together folded into one turn.
- Per-worker budgets, a shared task list, structured output schemas on `dork_create`.
