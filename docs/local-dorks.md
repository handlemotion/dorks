# Local workers

A worker runs on **Linux** (its own Boat sandbox in the cloud, the default), on a **Mac** VM in the cloud ([Mac workers](mac-workers.md)), or **locally**: on the owner's Mac, in the Mac app, with the
agent CLIs installed there (`claude`, `codex`, …). The choice is per worker, made when it starts, and fixed for its life. Either way
the dorks-cloud Worker runs the worker; a local worker's box is on the Mac instead of on Boat (`apps/server/src/services/macBoxes.ts`,
dorks-cloud `src/runtime/macBox.ts`).

## How it runs

- `GET /v1/orgs/:org/api/settings` answers `local.available` for the reader: whether one of their Macs is connected now (the Mac app,
  signed in, links itself: [local access](local-access.md), "The link"). `POST /v1/orgs/:org/api/dorks` with `location: "local"`
  records the worker's `location` and that Mac (`mac_id`); with no connected Mac it answers 412.
- The Worker drives the box like a sandbox provider, through the Mac's relay link, as the Mac's owner: `POST /api/mac-boxes` (create,
  with the worker's bridge environment), `POST /api/mac-boxes/:id/resume` and `/pause`, `DELETE /api/mac-boxes/:id`. The companion
  admits only the Mac's owner on these paths, and only with these methods (`remoteLocalAllowed` in `services/team.ts`). A Mac that is
  not connected fails a create or a wake with a message to open Dorks; a pause or delete then counts as done.
- `configure` puts none of the org's agent sign-ins in a local worker's environment (the Claude token, Codex's ChatGPT access token,
  Antigravity's token): each CLI uses its own login on the Mac (below). A Claude worker gets the org's Claude token apart from the
  environment (`claudeFallbackToken`), for when that CLI is signed out. The org's other shared variables still reach it. No build image, database
  branch or Boat key is involved.

## The box

```
<data dir>/local/
  sessions/<session id>/
    work/                       the bridge's work directory: it clones the worker's repository here
    state/  skills/  bin/       the bridge's state, Dorks' skills, the dorks and gh shims
    gitconfig                   GIT_CONFIG_GLOBAL for the box: the owner's user.name and user.email
    bridge.log
  bridge/dorks-bridge-<sha>.mjs  the bridge bundle the app carries
```

| Call | What the companion does |
|---|---|
| create | seals the bridge secret into `mac_boxes` (the only thing kept), makes the folders, starts the bridge; a retry with the same id gets the same box |
| resume | starts the bridge again |
| pause | SIGTERM to the bridge's process group (the agent and whatever it started), SIGKILL after 5 s |
| delete | stops it, then removes the folder and the row |

The bridge is the real one (`infra/bridge`), the bundle compiled into the app, run with the owner's Node.js (22 or later,
`DORKS_NODE_BIN` else `node` on the login PATH) in its own process group with `DORKS_TRANSPORT=s2`, the app's own Dorks Cloud as
`DORKS_WORKER_URL`, `DORKS_LOCAL_BOX=1` and `DORKS_PARENT_PID` (it exits when the companion does). It talks to s2 and the Worker
itself, as in a sandbox. Its environment is the owner's login-shell PATH (read once; a Finder-launched app has a minimal one) and the
usual install directories, with `bin/` (`dorks` and `gh` shims, as in a sandbox) first. `HOME` is the owner's, so CLIs find their
own installs and logins; `GIT_CONFIG_GLOBAL` is the box's, so Dorks never writes to `~/.gitconfig`. `DORKS_SKILLS_ROOT` is the box's
`skills/`, so Dorks' skills stay out of `~/.claude/skills`. The bridge secret goes in a 0400 file the bridge unlinks on read.

A bridge that exits by itself while its box should run is started again after 2 s, unless it exited within a minute more than five
times in a row. Boxes that should run start again when the app starts; quitting the app stops their bridges and leaves them marked
to run.

## Started by a dork

A coordinator (a dork) starts a local worker itself: `dork_create` with `target: "local"`, no repository needed. `build_list` answers `local: true` while one of the
owner's Macs is connected now (`connectedMac` in dorks-cloud `src/runtime/local.ts`: a paired Mac whose relay link is open), and the
dork's guidance (`COORDINATOR_GUIDANCE`, the Pi brain's `brainPrompt`) tells it to use that for anything only that computer can do: install a CLI,
run a login that opens the browser for the owner to approve, set a tool up. A dork never answers with commands for the owner to run;
only a step that is theirs alone (approving a permission prompt, typing a password into a native login, paying) goes to them, as one
short ask. With no Mac connected the start is refused (412) and the dork says so in one line. The `local-setup` and `bad-handback`
cases in [the brain evals](../apps/pi-brain/evals/README.md) hold the dork to this.

## Using it

- The new-worker composer has a compact **Linux / Mac / Local** menu next to the repository picker (`apps/web/src/components/LocationMenu.tsx`).
  It appears only when the settings say this reader may start local workers (`local.available`).
- The menu says it once: local agents run **unsandboxed, as the owner**. The agent is told the same (`LOCAL_GUIDANCE`,
  `infra/bridge/src/guidance.ts`) and asked to stay inside its work directory.
- **Each agent signs in with its own CLI's login on this computer**: Claude Code with its own login (`claude` and `/login`; its config
  dir is the owner's `~/.claude`, or `CLAUDE_CONFIG_DIR` when the app was started with one), Codex with `codex login` (`~/.codex`),
  Antigravity with agy's own Google sign-in. The CLI's own settings, hooks and plugins apply too. Claude Code alone falls back to the
  workspace's Claude sign-in: when `claude auth status` says it is signed out, the bridge starts it with the org's token, checked again
  on each start, so a `/login` on the computer takes over from the next one. A local Codex or Antigravity worker still needs the CLI
  signed in.
- Previews are `localhost` URLs, which only open on the computer itself.

## Not supported locally (yet)

- Builds and machine-setup workers (they are cloud images); the Computer tab.
- Antigravity still writes Dorks' settings, MCP servers and always-on rule into the owner's `~/.gemini` (it has no config dir of its
  own to point elsewhere); only the sign-in is left alone.
