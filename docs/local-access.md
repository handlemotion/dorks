# Local access: agents asking to use your computer

Agents run in cloud sandboxes, but the Dorks server runs on your own computer (the desktop app's sidecar). Local access lets an
agent ask that server to run one command or read one text file **on your computer**, for things that only exist there: a CLI
signed in to your accounts, a local-only service, simulators and devices, a file outside the repo. You are asked once per session
whether it may access your computer; nothing runs before you allow it.

## Why this shape

The server is already on the machine and already speaks an authenticated protocol to every sandbox (the bridge). So an agent's
request travels the path everything else does: MCP tool in the box → bridge (Unix socket) → bridge WebSocket (per-dork HMAC) → server.
The server stores the request, shows it in the chat, and runs it only once you allowed the session. No new listener, port or
credential is exposed, and the sandbox never gets a shell on your computer: it gets back the output of each command it ran.

A full "local session" mode (the agent itself running on the Mac) was not chosen: it would hand the agent your whole machine for the
whole session, where this gives it one command at a time, each one in the chat.

Asking for every command was tried first and was too much: the owner approved the same kind of command over and over. So the
question is "may this session use my computer?", answered once.

## Flow

1. The agent calls `local_run {command, cwd?, reason, timeoutSeconds?}` or `local_read {path, reason}` (dorks MCP server,
   `infra/bridge/src/mcp.ts`). The bridge forwards it as the `local` op (`action: "request"`).
2. The server (`apps/server/src/services/local.ts`) records a `local_requests` row and appends a `local_request` event. If the session
   is already allowed (or Always allow is on), it starts right away. Otherwise the chat shows one compact card: "Claude wants to
   access your computer", the agent's reason, the first command (or path), and **Allow for this session**, **Always allow**, **Deny**.
3. The tool waits (the `local` op with `action: "wait"`, polled in 8 s steps for up to 5 minutes; `local_wait` continues). An
   unanswered request expires after 10 minutes (a durable `local:<id>` timer).
4. Allowed: the server runs the command in your login shell (`$SHELL -lc`, stdin closed, no TTY, Homebrew paths added) in that
   folder, kills its process group at the time limit (default 120 s, at most 600 s), and returns the start and end of the output
   (16 KB + 48 KB). A read returns up to 256 KB of a text file. Each command is one line in the chat ("Ran on your computer:
   `cmd`") whose output folds open under it.

## Computer use

`local_computer {tool, args?, reason?}` drives apps on the owner's Mac through [Cua Driver](https://github.com/trycua/cua/tree/main/libs/cua-driver)
(MIT), the macOS build of the driver behind the sandbox desktop's `computer` tools ([computer use](computer-use.md)). It acts in the
background: no raised window, no move of the owner's pointer, no change of the frontmost app; `agent_display` adds a virtual display the
owner's screens do not show, and windows moved there are out of the way entirely. Apps that refuse background input (games, canvas apps)
make Cua answer with an escalation, and the agent retries that one action with `delivery_mode: "foreground"`, which raises the window for
the action and gives focus back.

- **Same permission.** A computer call is a third request kind, `computer`, under the same session answer as `local_run`; each call is
  one line in the chat ("Used your computer: `click {…}`"). Its `command` is the tool name, a space, and its arguments as JSON.
- **One connection per session.** The server (`services/computer.ts`) keeps a `cua-driver mcp` process per dork (and per cloud session,
  keyed by the `session` the cloud sends), since Cua ties element tokens, screenshots and agent displays to the connection that made them.
  It ends after 10 minutes without a call, and with the server.
- **Screenshots** go back to the agent as image content, from memory only: they are not stored in `local_requests` or the transcript.
- **Two tools are Dorks' own**: `list_tools` (every Cua tool, one line each) and `describe_tool {name}` (one tool's description and schema).
- **Install and permissions are Cua's.** The server looks for `/Applications/CuaDriver.app`, then `~/.local/bin/cua-driver`, then PATH.
  Without it the agent hears how to install it (with the owner's OK, through `local_run`: Cua's installer with `--no-connect`, no admin
  rights). Accessibility and Screen Recording are granted to CuaDriver.app, whose daemon does the work (`cua-driver permissions grant`
  walks the owner through both); Dorks itself needs neither.

## Permission model

- **Default:** a session asks once. **Allow for this session** lets every later request of that session (dork) run without asking
  (`dorks.local_allowed_at`). **Always allow** turns on the `localAlwaysAllow` setting: no session asks again, and a request another
  session is waiting on runs too.
- **Settings, This computer:** "Allow sessions to access this computer without asking" is the `localAlwaysAllow` switch. Turning it
  off makes new sessions ask again; sessions you already allowed keep their permission (listed under Allowed sessions, with **Stop**).
  **Agents can ask: Off** tells agents it is off, ends every permission (each session's and Always allow) and declines whatever is waiting.
- **One at a time:** a session cannot ask again while a request is waiting.
- **Never shared:** files under the Dorks data directory (its keys and database, resolved on disk so a symlink cannot reach it), binary
  files. The command's environment drops the server's own variables (`DORKS_*`, `CLAUDE_CODE_*`, `ANTHROPIC_*`, `BOAT_*`, `GH_TOKEN`,
  `GITHUB_TOKEN`, ...).
- **Audit:** every request, answer and result is an event in the chat's transcript.
- A command runs with your permissions. Allowing a session lets its agent run any command as you until the session ends or you stop it.

## Cloud sessions

A session in a team's cloud (dorks-cloud's runtime) has no Dorks server on anyone's computer behind it, so its `local` op goes to the
Worker (dorks-cloud `src/runtime/local.ts`). The computer is the one of **the person who started the session**: their Mac running
Dorks, signed in to Dorks Cloud. The Worker reaches that Mac's server through the relay (docs/mobile.md), as that
person (an actor token for the Mac's organization), on two paths:

| Path | What |
|---|---|
| `POST /api/local-access/remote` | `{kind, command?, cwd?, path?, reason, timeoutSeconds?, allowed, always?}` → `{status: "ask"}`, or `{runId, status: "running", via}` once started |
| `GET /api/local-access/remote/:runId?waitMs=` | `{runId, status: "running" \| "done" \| "failed", exitCode?, output?, truncated?, error?}`; 404 once this server restarted |

- **Only the computer's owner.** The relay admits these two paths for the member whose id is the account that paired this server
  (`cloud_owner`), nobody else, whatever their role (`remoteLocalAllowed` in services/team.ts); every other local-access path stays
  out of the relay's reach (`NEVER`).
- **Who decides.** The cloud keeps the request, the card and the session's answer: only the starter may answer, and **Allow for this
  session** is `runtime_sessions.local_allowed_at` (sent as `allowed`). This server keeps its own switches: **Agents can ask: Off**
  refuses every request (`forbidden`), and **Always allow** lets a request run without the cloud asking; answering **Always allow** in
  a cloud chat turns it on here (`always`).
- **The same rules** check and run the request (paths, time limit, Dorks' own data never read). A run lives in this server's memory
  only; a restart ends it and the cloud tells the agent so.
- **The link.** Signing in to Dorks Cloud in the Mac app pairs the computer with the relay in the account's personal organization
  and opens the link (`cloudAccount.linkComputer`, also run at start and every 5 minutes); signing out unpairs it, and a link left by
  another account is replaced. In the Mac app the relay reaches only the two paths above (`admit` in services/phoneLink.ts); Settings ›
  This computer shows the switches and whether the link is connected.
- No computer connected (the Mac is asleep, Dorks is closed, or not signed in): the agent hears so at once and can ask the person.

## API

| Where | What |
|---|---|
| Bridge op `local` | `{action: "request", kind: "run"\|"read"\|"computer", command?, cwd?, path?, tool?, args?, reason, timeoutSeconds?}` → `{requestId, kind, status}`; `{action: "wait", requestId, waitMs?}` → `{requestId, kind, status, exitCode?, output?, truncated?, error?}`. `status`: `pending`, `running`, `denied`, `expired`, `done`, `failed`. Errors `forbidden` (turned off), `conflict` (one already waiting) |
| `POST /api/dorks/:id/local/:requestId` | `{decision: "session"\|"always"\|"deny"}` |
| `GET /api/local-access` | `{enabled, sessions: [{dorkId, dorkTitle, allowedAt}]}` (the sessions allowed) |
| `PUT /api/local-access` | `{enabled}` |
| `GET/PUT /api/settings` | `localAlwaysAllow` (Always allow) |
| `DELETE /api/local-access/sessions[?dork=]` | stop one session's permission (`?dork=`), or every session's |

Events: `local_request`, `local_decision` (`allowed` via `session`/`always` when the owner answered, `standing` when an earlier answer
covered it; `once`/`grant` in transcripts from the per-command version; `denied`, `expired`), `local_result`. Permission and switch
changes publish the `settings` live message.
