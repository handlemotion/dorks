# dorks-bridge: the in-box bridge

The process that runs inside every box (a Boat sandbox, or a local session's folder on the Mac). It runs the agent CLI (Claude Code,
Codex, OpenCode, Antigravity over `agy acp` or Devin over `devin acp`) headlessly and connects it to the dorks-cloud Worker with `S2Transport` (`src/s2/transport.ts`): it
appends the session's transcript to s2, tails its commands there, and calls the Worker over HTTPS for everything else. It listens on
no port. The protocol (ops, s2 records, the signed calls) is specified in [docs/architecture.md](../../docs/architecture.md),
"Bridge protocol"; the message types are in `packages/shared/src/bridge.ts`.

```
 s2 commands stream ──tail (long poll)──▶ dorks-bridge ──stdin (stream-json)──▶ claude -p …
 s2 events stream   ◀──append (fenced)───┘             ◀──stdout (stream-json)──┘
 Worker ◀──POST /v1/bridge/<id>/connect, token, state, rpc (configure, gh_token: the only place secrets travel)
 Worker ◀──rpc subscribe_pr / unsubscribe_pr; commands stream: subscriptions──┐
                                  git credential helper, `dorks`, `gh` shim ──unix socket──┘ (local RPC)
```

It is also the box's autonomy plumbing ([`docs/autonomy.md`](../../docs/autonomy.md)): `notify` commands become user turns, and a local RPC on
the credential socket serves the `dorks` CLI and the `gh` shim (see [How it behaves](#how-it-behaves)).

## What the base snapshot needs

| Requirement | Why |
|---|---|
| **Two Linux users: the bridge as root (or with `CAP_SETUID`), Claude as an unprivileged user** (e.g. `dork`) | Recommended, `claude --permission-mode bypassPermissions` refuses to start as root/sudo, and a same-uid child can read the bridge's `/proc/<pid>/environ` and memory. Needs `setpriv` (util-linux, in every mainstream base image). A single unprivileged user also works (leave `CLAUDE_RUN_AS` unset) with the caveats below. |
| `kernel.yama.ptrace_scope` ≥ 1 (`sysctl -w kernel.yama.ptrace_scope=1`, persist in `/etc/sysctl.d`) | Stops a same-uid process from attaching to the bridge. Required for the single-user layout, defence in depth for the two-user one. |
| **Node.js ≥ 22** (developed and tested on 24) | Runs the bridge (global `fetch`). The bridge needs nothing else installed: it is one bundled file. |
| **git** (any version with `credential.helper` and `check-ref-format`; 2.30+) | Clone/fetch/checkout. The bridge sets `credential.helper` once, in the Claude user's global config. |
| **Claude Code CLI on `PATH`** (or `CLAUDE_BIN`) | `curl -fsSL https://claude.ai/install.sh \| bash -s <version>` (native) or `npm i -g @anthropic-ai/claude-code`. Pin a version in the image and set `DISABLE_UPDATES=1` in the box env so it does not self-update. Verified against 2.1.293; the interrupt/stream-json flags used are the documented ones. |
| `sync` (coreutils) | Used on `flush`; optional (the bridge ignores its absence). |
| Outbound HTTPS to `github.com`, the agent's provider, s2 and the Worker (`DORKS_WORKER_URL`) | The bridge only dials out; nothing connects to it. |
| `dorks-bridge` installed | `pnpm --filter @dorks/bridge build`, then copy `infra/bridge/dist/cli.mjs` to `/usr/local/bin/dorks-bridge` (it has a `#!/usr/bin/env node` shebang and is self-contained: the shared schemas are bundled, no `node_modules`). Symlink it as `dorks` and `gh` too (below). |
| **`gh`** (pinned) at `/usr/bin/gh`, the **`gh stack`** extension | Not needed by the bridge itself; the `gh` shim runs them. `infra/snapshot` installs both. |

### How it is started

The box's creator starts `dorks-bridge` once per boot/resume with these env vars. For a sandbox the Worker sets them at create
(dorks-cloud `src/runtime/boxEnv.ts`) and starts the bridge as the box user; for a local session the Mac app's companion does
(`apps/server/src/services/macBoxes.ts`, [local sessions](../../docs/local-dorks.md)):

```
DORK_ID=<session id>   DORKS_WORKER_URL=<the Worker's base URL>   DORKS_TRANSPORT=s2
BRIDGE_SECRET_FILE=<path to a 0400 file holding the 64-hex secret>   (or BRIDGE_SECRET)
CLAUDE_RUN_AS=dork
```

The secret is `HMAC-SHA256(BRIDGE_SECRET_KEY, "bridge|" + dorkId)` (`packages/core/src/bridgeAuth.ts`), with the Worker's key. Prefer **`BRIDGE_SECRET_FILE`**: the bridge reads the file once and unlinks it, so the secret never sits in the process environment. `BRIDGE_SECRET` in env still works as a fallback (and is needed again if the box restarts the bridge after the file was consumed; have the entrypoint write the file on every start).

Exit codes: `0` = clean (SIGTERM/SIGINT, or `connect` was refused with `sleeping`: the backend thinks this box is paused, so do **not**
restart it); `1` = fatal (the backend answered `forbidden` because the dork was deleted, or a required variable is missing). Restart policy: restart on a crash or a
non-zero exit with backoff, never on `0`. On a pause the box is frozen or killed; on resume the entrypoint starts the bridge again and
the backend re-sends `configure`.

The same binary has other entry points (below): `dorks-bridge credential --sock <path> <op>` (git credential helper), `dorks` (the agent CLI) and `gh` (the shim);
`dorks-bridge --version`.

## Config and env it reads

[The configuration loader](src/config.ts) defines the runtime variables and defaults. Keep the state directory on disk across pause and resume. Put the credential socket outside the home directory, which Boat can replace during snapshot hydration. Use a minimal entrypoint environment because the child inherits unreserved variables.

## How it behaves

- [Transport](src/s2/transport.ts) tails commands, appends transcript events and fences old writers. The [Worker boundary](../../docs/architecture.md#bridge-protocol) describes delivery and replay.
- [Turn runner](src/turn-runner.ts) coordinates providers. Reuse an existing checkout and leave local work in place. Resume the provider session if its state is still there.
- [CLI entry points](src/cli.ts) include the git credential helper, `dorks`, the `gh` shim and the MCP server. The helper keeps credentials off the git remote URL. The shim and hooks coordinate PR subscriptions so a new PR can wake the correct session.
- [Hook implementation](src/hooks.ts) owns the completion gates and agent startup briefing. [MCP tools](src/mcp.ts) define tool arguments and descriptions. [Skills](src/mcp-skills.ts) serves the on-demand resources.

Use a separate unprivileged user for the agent when the bridge runs as root. The separation protects bridge memory and its Worker identity from the agent. The repository credential helper is intentionally available to processes running as the agent.

## Tests

```sh
pnpm --filter @dorks/bridge test        # unit tests, fake claude CLI + fake transport + local bare git remote (no network)
pnpm --filter @dorks/bridge typecheck
```

`test/fixtures/fake-claude.mjs` replays the stream-json shapes of a turn (state change, init, `message_start`, text deltas, assistant
text + `tool_use`, `tool_result`, `result`, idle), honours `--resume`, interrupts and EOF, and has hooks for crashes, stderr echo and permission
requests. Its events follow the Agent SDK types and a live unauthenticated run of the real CLI; no paid session was recorded.

`test/hooks.test.ts` covers the Stop gate on git fixtures (clones of local bare remotes: unpushed, unpublished, no PR, once per condition, restart, `stop_hook_active`,
`ready`), PostToolUse, SessionStart, the settings file, the argv and the gh lookup; `test/hook-cli.test.ts` runs the built `dorks hook` against a stand-in socket,
including every fail-open path; and `bridge.test.ts` ("autonomy: hooks") runs the commands from the written settings file through a shell against a real bridge.

`test/fixtures/fake-gh.mjs` stands in for the real gh in the shim tests (it reports its argv and `GH_TOKEN`, prints what the test asks for and exits
with the code it is given). The `dorks` and shim tests run the **built bundle** under the names `dorks` / `gh` (symlinks, like the snapshot) against an
in-process stand-in for the bridge's RPC socket; the bridge-level tests use the fake transport (`subscribePr`, `unsubscribePr`, a settable subscriptions list), so none of this needs a backend. `test/s2.test.ts` runs `S2Transport` against an in-memory s2 and a stand-in Worker.

### End to end

The unit and fake-transport tests above are the acceptance bar today. `test/s2-live.test.ts` runs the built bridge on a real s2 basin
with real Claude; sessions through the Worker end to end are tested in dorks-cloud.

### Trying it with a real Claude token locally

1. Get a token: `claude setup-token` (needs a Claude subscription) and `export CLAUDE_CODE_OAUTH_TOKEN=...` (or `ANTHROPIC_API_KEY`).
2. Bridge-level check, no backend needed: three short turns (reply, a Bash tool call, then resume in a new bridge process), and one turn proving the hooks
   (SessionStart's context reaches the model, the Stop gate blocks an unpushed commit exactly once and the turn still ends, a repo hook still runs next to them):
   ```sh
   pnpm --filter @dorks/bridge test live
   ```
   (`LIVE_CLAUDE_ARGS="--model haiku"` to pick a model; `CLAUDE_BIN` for a non-default binary; `ANTHROPIC_BASE_URL` is passed through.) The Claude CLI
   refuses `bypassPermissions` as root, so run it as an unprivileged user.

## Known limitations

- **Dedupe is at-most-once across a crash.** A message is journaled right after it is written to the CLI's stdin. If the bridge or box dies between
  the write and the CLI actually processing it, the backend's redelivery is acked from the journal and never re-run. (The opposite, a duplicate, would
  need the write to fail after being journaled, which cannot happen.)
- `messages.log` (written ids, mode 0600) grows without bound; only the last 2000 lines are read at startup.
- The credential helper answers by host (`github.com`, plus the host of `DORKS_GIT_BASE_URL`) and does not check `protocol=https`.
- The child env is built from a deny-list: anything else the box entrypoint exports (beyond the reserved prefixes above) reaches Claude. Keep the entrypoint
  env minimal, or set `CLAUDE_RUN_AS` and give that user its own clean environment.
- Pending, unsent events are lost if the bridge process itself crashes.
- The gh shim only reads PR URLs when its stdout is not a terminal (a pipe changes what gh prints on a TTY). The agent's tools are never TTYs; a human running
  `gh pr create` by hand in a terminal is not auto-subscribed (`dorks pr sub` does it). The `PostToolUse` hook reads the tool result instead, so `gh pr create` is
  caught in either case when the agent runs it.
- The Stop gate looks at commits and branches, not at uncommitted changes, and only at repositories under the workdir. Whether a pushed branch has a PR needs the
  real `gh` and network; without them that one check stays silent.
