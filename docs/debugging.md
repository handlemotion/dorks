# Debugging: agents that read a chat's sandbox and diagnostics

When a session misbehaves (it sleeps, does not wake, loses its bridge, a command hangs), the facts are on the Dorks server and at the
box provider, not in the transcript. Agents used to ask the owner for a Boat API key to look. Now they ask Dorks instead: the server
reads Boat with its own credential and hands the agent the answer, read-only and scrubbed of secrets. The agent never holds a key.

## Why this shape

- **No key in the box.** The server's Boat credential (the key it made with the Boat CLI, or a pasted one) can run commands in and
  delete every sandbox of the account. In a box, one prompt injection would reach every other session and the tokens they hold.
  The same applies to a pasted key: nothing makes it read-only. So the credential stays on the server, as with `telemetry_query`.
- **The debug ID is the permission.** A chat's own agent may always inspect its own chat. Another chat needs a debug ID: the owner
  copies it from that chat's ••• menu or its sidebar row's right-click menu (**Copy › Debug ID**, `ChatActions.tsx`) and pastes it into the chat that should look. Pasting it is the owner's
  consent, so there is no approval card to answer. A chat id grants nothing; a debug ID is random (`dbg_` + 32 hex), only its SHA-256 is
  stored, and it expires after 24 hours. Each read through it is a `debug_read` entry in the target's diagnostics log.
- **Private.** The diagnostics log never leaves this server: no Sentry, no cloud.

## What an agent sees

The dorks MCP server (`infra/bridge/src/mcp.ts`) has three tools, each taking an optional `debugId`:

| Tool | What |
|---|---|
| `debug_inspect` | The chat (state, location, provider, model, repo, PR, box id), its runtime (bridge last seen, lost, pause, timers, unacked commands), the newest 100 entries of its diagnostics log and its sandbox seen from Boat: state, health and its reason, machine type, processes (a stopped box: Boat's last sample) and the 40 newest commands and processes Boat recorded, with `cmd_` ids |
| `debug_logs` | The output Boat recorded for one `cmd_` id, also while the box is stopped: the bridge's own log, a dev server, a shell command. 64 KB pages from `offset` |
| `debug_transcript` | The chat's events, newest last, each cut to 3,000 characters (no streaming deltas); page back with `beforeSeq` |

Boat fields are picked one by one (`packages/core/src/boat.ts`, `inspect`): a sandbox's URLs, address, SSH endpoint and labels are
never returned. Boat keeps process output 72 hours and command output 7 days ([Boat docs](https://docs.boat.dev/long-running-tasks/command-history)).
A part Boat refuses (a key without the action) comes back null with the reason in `box.errors`. Local and simulated dorks have no
provider view; the rest still works.

**Scrubbing** (`services/debugging.ts`): before anything is returned, every string loses the secret values the target's box is given
(its agent tokens, the owner's CLI secrets, build variables, MCP headers and env: `boxSecretValues` in `services/bridge.ts`), the
target's bridge secret, the Boat key, and well-known token shapes (GitHub, Anthropic and OpenAI keys, Slack, AWS access key ids,
JWTs, `Bearer` values, `token=` / `key=` query values).

## The diagnostics log

`dork_diag` (`services/diagnostics.ts`): what happened to a dork that its transcript does not say. A repeat of the newest entry bumps
its count instead of adding a row, and each dork keeps its newest 400.

| Kind | Written by | Detail |
|---|---|---|
| `machine` | `dispatch` (lifecycle/dispatch.ts) | the input, the state before and after (or `rejected`), the effects |
| `op_failed` | `opFailed` | the message the chat shows, the operation's generation, `superseded` when it was ignored |
| `box_gone` | `boxGone` | the box id and the provider's message |
| `bridge_lost` | the `bridge_watch` timer | how long the bridge was silent, the state |
| `bridge_link` | http/bridgeLinks.ts, http/bridgeWs.ts | `endpoint_failed` (with the error, URL queries cut), `dial_failed`, `authenticated`, `auth_failed`, `closed` (code, reason, whether it had authenticated), `silent` |
| `rpc_error` | http/bridgeWs.ts | a bridge request the server refused: its op and error code |
| `debug_read` | services/debugging.ts | another dork read this one with a debug ID: which, and what |

## Teams

Teams and Cloud sessions run on the dorks-cloud Worker, which implements the same contract: `POST /api/dorks/:id/debug-id` under the
org's UI API and the bridge's `debug` op (dorks-cloud `src/runtime/debugging.ts`). There a debug ID only opens sessions of the same
org. The Worker has no diagnostics log: `debug_inspect` returns the session's box jobs (create, resume, pause, replace, destroy, with
their errors), its timers and the bridge's first and last contact instead.
