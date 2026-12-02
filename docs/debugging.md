# Debugging: agents that read a session's box and runtime

When a session misbehaves (it sleeps, does not wake, loses its bridge, a command hangs), the facts are on the Worker and at the box
provider, not in the transcript. The agent asks Dorks: the Worker reads Boat with the org's own credential and hands the agent the
answer, read-only and scrubbed of secrets. The agent never holds a key. Code: dorks-cloud `src/runtime/debugging.ts`, the bridge op
`debug`, and the tools in `infra/bridge/src/mcp.ts`.

## Why this shape

- **No key in the box.** The org's Boat credential can run commands in and delete every box of the account. In a box, one prompt
  injection would reach every other session and the tokens they hold, and nothing makes a key read-only. So it stays on the Worker.
- **The debug ID is the permission.** A session's own agent may always inspect its own session. Another session needs a debug ID: a
  member copies it from that session's ••• menu or its sidebar row's right-click menu (**Copy › Debug ID**, `ChatActions.tsx`;
  `POST /v1/orgs/:org/api/dorks/:id/debug-id`) and pastes it into the session that should look. Pasting it is the consent, so there is
  no approval card. A session id grants nothing; a debug ID is random (`dbg_` + 32 hex), only its SHA-256 is stored, it expires after
  24 hours, and it only opens sessions of the same org.

## What an agent sees

The `dorks` MCP server has three tools, each taking an optional `debugId`:

| Tool | What |
|---|---|
| `debug_inspect` | The session (state, provider, model, repo, branch, build, box id, last error), its runtime (bridge first and last contact, unsent commands), its timers, its newest 20 box jobs (create, resume, pause, replace, destroy, with their errors) and its box seen from Boat: state, health and its reason, machine type, processes and the newest commands and processes Boat recorded, with `cmd_` ids |
| `debug_logs` | The output Boat recorded for one `cmd_` id, also while the box is stopped: the bridge's own log, a dev server, a shell command. 64 KB pages from `offset` |
| `debug_transcript` | The session's events from s2, newest last, each cut to 3,000 characters (no streaming deltas); page back with `beforeSeq` |

Boat fields are picked one by one (`packages/core/src/boat.ts`, `inspect`): a box's URLs, address, SSH endpoint and labels are never
returned. Boat keeps process output 72 hours and command output 7 days ([Boat docs](https://docs.boat.dev/long-running-tasks/command-history)).
A part Boat refuses comes back null with the reason. A local session's box is on its starter's Mac, so it has no Boat view; the rest
still works.

**Scrubbing:** before anything is returned, every string loses the secret values the target's box is given (the org's secrets, build
variables, MCP headers and env), the target's bridge secret, the Boat key, and well-known token shapes (GitHub, Anthropic and OpenAI
keys, Slack, AWS access key ids, JWTs, `Bearer` values, `token=` / `key=` query values).
