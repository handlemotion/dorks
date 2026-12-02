# Local access: agents asking to use your computer

A session's agent runs in a box the dorks-cloud Worker drives, but you have a computer of your own, the Mac running Dorks. Local
access lets an agent ask to run one command or read one text file **on that computer**, for things that only exist there: a CLI signed
in to your accounts, a local-only service, simulators and devices, a file outside the repo. You are asked once per session whether it
may access your computer; nothing runs before you allow it.

## Why this shape

An agent's request travels the path everything else does: MCP tool in the box → bridge → the Worker, which keeps the request, shows
it in the chat and asks; once allowed, it reaches the Mac's companion through the relay link the Mac dialed. No new listener, port or
credential is exposed on the Mac, and the box never gets a shell on your computer: it gets back the output of each command it ran.

Asking for every command was tried first and was too much: the owner approved the same kind of command over and over. So the
question is "may this session use my computer?", answered once.

## Flow

1. The agent calls `local_run {command, cwd?, reason, timeoutSeconds?}` or `local_read {path, reason}` (dorks MCP server,
   `infra/bridge/src/mcp.ts`). The bridge forwards it as the `local` op (`action: "request"`) to the Worker
   (dorks-cloud `src/runtime/local.ts`).
2. The Worker asks the Mac (`POST /api/local-access/remote`, below). Unless the session is already allowed or Always allow is on, the
   chat shows one compact card: "Claude wants to access your computer", the agent's reason, the first command (or path), and **Allow
   for this session**, **Always allow**, **Deny**.
3. The tool waits (the `local` op with `action: "wait"`), and the Worker waits on the Mac's run in steps of up to 8 s.
4. Allowed: the companion runs the command in your login shell (`$SHELL -lc`, stdin closed, no TTY, Homebrew paths added) in that
   folder, kills its process group at the time limit (default 120 s, at most 600 s), and returns the start and end of the output
   (16 KB + 48 KB). A read returns up to 256 KB of a text file.

## Computer use

`local_computer {tool, args?, reason?}` drives apps on the owner's Mac through [Cua Driver](https://github.com/trycua/cua/tree/main/libs/cua-driver)
(MIT), the macOS build of the driver behind the sandbox desktop's `computer` tools ([computer use](computer-use.md)). It acts in the
background: no raised window, no move of the owner's pointer, no change of the frontmost app; `agent_display` adds a virtual display the
owner's screens do not show, and windows moved there are out of the way entirely. Apps that refuse background input (games, canvas apps)
make Cua answer with an escalation, and the agent retries that one action with `delivery_mode: "foreground"`, which raises the window for
the action and gives focus back.

- **Same permission.** A computer call is a third request kind, `computer`, under the same session answer as `local_run`; each call is
  one line in the chat ("Used your computer: `click {…}`"). Its `command` is the tool name, a space, and its arguments as JSON.
- **One connection per session.** The companion (`services/computer.ts`) keeps a `cua-driver mcp` process per session, keyed by
  the `session` the Worker sends,, since Cua ties element tokens, screenshots and agent displays to the connection that made them.
  It ends after 10 minutes without a call, and with the companion.
- **Screenshots** go back to the agent as image content, from memory only: they are not stored in `local_requests` or the transcript.
- **Two tools are Dorks' own**: `list_tools` (every Cua tool, one line each) and `describe_tool {name}` (one tool's description and schema).
- **Install and permissions are Cua's.** The companion looks for `/Applications/CuaDriver.app`, then `~/.local/bin/cua-driver`, then PATH.
  Without it the agent hears how to install it (with the owner's OK, through `local_run`: Cua's installer with `--no-connect`, no admin
  rights). Accessibility and Screen Recording are granted to CuaDriver.app, whose daemon does the work (`cua-driver permissions grant`
  walks the owner through both); Dorks itself needs neither.

## Permission model

- **Default:** a session asks once. **Allow for this session** is kept by the Worker with the session. **Always allow** turns on this
  computer's `localAlwaysAllow` setting: no session asks again.
- **Settings, This computer:** "Always allow" is the `localAlwaysAllow` switch. **Agents can ask: Off** refuses every request and turns
  Always allow off.
- **Never shared:** files under the Dorks data directory (its keys and database, resolved on disk so a symlink cannot reach it), binary
  files. The command's environment drops the companion's own variables (`DORKS_*`, `CLAUDE_CODE_*`, `ANTHROPIC_*`, `BOAT_*`,
  `GH_TOKEN`, `GITHUB_TOKEN`, ...).
- A command runs with your permissions. Allowing a session lets its agent run any command as you until the session ends.

## The Mac's side

The computer is the one of **the person who started the session**: their Mac running Dorks, signed in to Dorks Cloud. The Worker
reaches that Mac's companion through the relay, as that person (an identity token for the Mac's organization), on two paths:

| Path | What |
|---|---|
| `POST /api/local-access/remote` | `{kind, command?, cwd?, path?, reason, timeoutSeconds?, allowed, always?}` → `{status: "ask"}`, or `{runId, status: "running", via}` once started |
| `GET /api/local-access/remote/:runId?waitMs=` | `{runId, status: "running" \| "done" \| "failed", exitCode?, output?, truncated?, error?}`; 404 once this server restarted |

- **Only the computer's owner.** The relay admits these two paths for the member whose id is the account that paired this server
  (`cloud_owner`), nobody else, whatever their role (`remoteLocalAllowed` in services/team.ts); every other path stays out of the relay's reach.
- **Who decides.** The cloud keeps the request, the card and the session's answer: only the starter may answer, and **Allow for this
  session** is `runtime_sessions.local_allowed_at` (sent as `allowed`). This server keeps its own switches: **Agents can ask: Off**
  refuses every request (`forbidden`), and **Always allow** lets a request run without the cloud asking; answering **Always allow** in
  a cloud chat turns it on here (`always`).
- **The same rules** check and run the request (paths, time limit, Dorks' own data never read). A run lives in this server's memory
  only; a restart ends it and the cloud tells the agent so.
- **The link.** Signing in to Dorks Cloud in the Mac app pairs the computer with the relay in the account's personal organization
  and opens the link (`cloudAccount.linkComputer`, also run at start and every 5 minutes); signing out unpairs it, and a link left by
  another account is replaced. The relay reaches only the two paths above and local sessions' boxes (`admit` in
  services/phoneLink.ts); Settings › This computer shows the switches and whether the link is connected.
- No computer connected (the Mac is asleep, Dorks is closed, or not signed in): the agent hears so at once and can ask the person.

## API

| Where | What |
|---|---|
| Bridge op `local` | `{action: "request", kind: "run"\|"read"\|"computer", command?, cwd?, path?, tool?, args?, reason, timeoutSeconds?}` → `{requestId, kind, status}`; `{action: "wait", requestId, waitMs?}` → `{requestId, kind, status, exitCode?, output?, truncated?, error?, images?}`, answered by the Worker |
| `GET /api/local-access` | `{enabled, sessions: []}` (the companion keeps no sessions: each session's answer is the Worker's) |
| `PUT /api/local-access` | `{enabled}` |
| `GET/PUT /api/settings` | `localAlwaysAllow` (Always allow) |

Switch changes publish the `settings` live message on the companion's `/api/live`.
