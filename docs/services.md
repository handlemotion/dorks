# Services and live verification

Code: `packages/shared/src/builds.ts` (`buildService`), dorks-cloud `src/runtime/buildSpec.ts` and `buildRuns.ts` (spec,
build-time check), `infra/bridge/src/services.ts` (on-demand start), `infra/bridge/src/mcp.ts` (`service_*` tools),
`infra/bridge/src/verify.ts` and `hooks.ts` (the verify gate), `apps/web/src/components/builds/Services.tsx`.

An agent should test a change against the real running software (the dev server, the API, the database), not only with unit tests or
mocks. Two things make that fast and expected:

1. **Services**: a build names its dev servers and backing services. The build starts each once, checks it and warms its caches, so the
   image holds everything a start needs. Nothing starts at boot; the agent starts one with `service_start` when it needs it, and it is up in
   seconds.
2. **Live verification**: the Stop and PR gates. A change counts as tested when requests through a service's recording proxy reached
   that exact working tree; a small model reads only the diff and sets how much testing it needs. A change that never ran is sent back.

## What Boat offers (researched 2026-11)

From the Boat docs ([snapshots](https://docs.boat.dev/snapshots), [long-running tasks](https://docs.boat.dev/long-running-tasks),
[setup](https://docs.boat.dev/setup), [hosting](https://docs.boat.dev/hosting)):

| Boat primitive | What it gives | Used here |
|---|---|---|
| Saved snapshot ("template sandbox") | Files, installed packages, system setup. **Not running processes or memory.** Deploys in seconds whatever the template holds | **Yes**: the build's image holds installed deps, compiled caches and Docker images |
| Resume / restore | Behaves like a reboot: **enabled systemd units start again**, processes started by hand do not | No autostart (asked for): units are not used. The agent starts services itself |
| Docker | Images and named volumes are kept; containers are recreated; **the build cache (`/var/lib/docker`) is not captured** | A `docker compose up db` service works; `docker pull` in the setup script lands in the image |
| Playbook warming (`.ascii/playbook.json`) | Files opened while a sandbox *starts from a snapshot* are fetched first next time | Not used: a build sandbox starts from the base snapshot and runs for minutes, so it would record the setup, not a service start |
| Repository setup scripts | Run at **every sandbox start**, before or beside it being ready | Not used: Dorks clones itself and runs setup once at build time ([builds](builds.md)) |
| `host <port>` | A stable HTTPS URL for a listening port | Already used by `preview_show` |

So there is no way to snapshot a running dev server. What can be prebuilt is everything up to the process: dependencies, compiled
output, bundler caches (Vite's `node_modules/.vite`, Next.js' `.next/cache`), pulled images, migrated databases on disk. A
service's start in a worker is then a warm start.

## Services

A build's spec gains `services`: at most 10 of `{name, command, cwd?, port?, preview?}` (`cwd` under `~/work`, `preview` needs a port).
They are part of the spec hash, so the owner approves them like the setup script; a build with none keeps the hash it had before
services existed (no image goes stale on upgrade). Agents propose them with `machine_draft` `services`; the owner edits them under
Verification on the build's page and reviews proposals on the draft review.

**At build time** (dorks-cloud `src/runtime/buildSpec.ts` `service-check`, after the setup and repo scripts, same run script, same build-time variables): each service runs
through `service-check`: started in its own process group from its directory, waited on until its port listens (`ss`, any address)
or, without a port, until it has run for 5 s; its first page is requested (`curl localhost:<port>/`, which is when dev servers
compile), then the whole group is stopped. Up to 300 s per service. A service that exits or never listens fails the run with its last
30 lines of output, so a broken dev server is caught at build time, not in a worker.

**In a worker** (`infra/bridge/src/services.ts`): `configure` carries the build's services. The `service_*` MCP tools reach the bridge's
`service` RPC:

| Tool | What it does |
|---|---|
| `service_list` | The build's services (and ad hoc ones) with state, port, log path |
| `service_start` | Starts one by name and waits (default 120 s) until its port accepts connections on 127.0.0.1 or ::1; a `preview` service then opens in the owner's Artifacts (`preview_show`). Already running: returns at once (`restart: true` restarts). A new name with `command`/`port`/`cwd` starts any other server the same way. Refused when another process already holds the port |
| `service_logs` | The end of its log |
| `service_stop` | Stops its whole process group |

A service runs as the agent's user (`CLAUDE_RUN_AS`) with the agent's environment, detached in its own process group. Its shell
writes its own log to `/tmp/dorks-services/<name>.log`, as that user: the bridge (root under privilege separation) never opens a
file there for writing, and reads one only with `O_NOFOLLOW` when that user owns it. Services die with the box when it sleeps; the
next `service_start` starts them again from the warm disk.

The SessionStart context lists the build's services ("installed and warmed but not running") and asks for a live test of every change.
`screenshot_share` with a `url` on the port of a stopped service starts it first and waits for it, so showing a UI change is one call
(this repository's `web` warm-starts in about 1.3 s). A `url` on this box also opens that page in the user's Artifacts as a running
preview (a port already shown keeps its URL), and the tool returns the URL for the answer to link beside the image. The capture
(`infra/bridge/src/screenshot-cdp.ts`) keeps one headless Chrome warm, waits until the page has drawn and stopped loading, can use the page
first (`steps`), takes up to six sizes, themes, pages or states at once (`variants`), and returns the page's errors with the image.

A preview opens while its service boots, since hosting it takes about as long as a warm start; the page reloads itself until the service answers.

## The slow-check guard

Before a shell command runs, `infra/bridge/src/test-guard.ts` stops a test, typecheck or check run over a whole monorepo, and one package's
whole suite when it has 20 test files or more. The answer is the exact command for what the branch changed (`vitest related`, `jest
--findRelatedTests`, the changed packages' typecheck), so the agent gets its result in seconds and CI runs the rest. Small repositories and
runs that name files or a pattern go through, and so does anything with `DORKS_ALLOW_BROAD=1`. Claude Code and Devin meet it in PreToolUse;
Codex (`hooks.PreToolUse`) and Antigravity (`~/.gemini/config/hooks.json`, in the sandbox only) through `dorks hook guard`. OpenCode has no
such hook here, so it is not covered.

## Live verification (the live-test gate)

Part of the Stop hook and the PR gate ([autonomy](autonomy.md)). Claude and Codex workers; not for a crew coordinator. Nothing in it
is judged from what the agent did or said.

- **What changed** is read from git (`verify.ts`). Each checkout's working tree, tracked and untracked files but never ignored ones, is
  hashed into a git tree id through a copy of its index (`git add -A` and `git write-tree` under `GIT_INDEX_FILE`; the real index and
  its lock are never touched). An edit tool, a script, a rebase or Codex all show up the same way. The change is the diff from the
  last tree that passed in that checkout, else from the tree the worker started on (`live-checks.json` in the state dir keeps both
  across a pause).
- **What ran** is recorded. A service with a port starts on an internal port behind a recording proxy that owns its own port
  (`record-proxy.ts`). The internal port goes in as `PORT` and in place of the service's own port where its command names it
  (`--port 3000`, `DORKS_UI_PORT=4750`). The proxy bytes pass both ways untouched, so any protocol works, and each HTTP/1 request line a client sends is noted
  (method and path, never headers or bodies). A service that ignores `PORT` and takes its own port gets the proxy on another port,
  which `service_start` reports and tells the agent to test through (this repository's `server`, whose port comes from
  `scripts/dev.mjs`, is one). A service without a port (a CLI, a script) counts when it
  starts. Each note stamps the working trees as they are then: those exact trees ran. A screenshot shared to the chat
  (`screenshot_share`, by `url` or `path`) stamps them as shown. Neither moves what passed: the next check judges the whole change
  since the last tree that passed, so a request alone never passes a visual change. Health checks (`/health`, `/healthz`,
  `/ready`, `/livez`, `/ping`) do not count. A server started by hand is not recorded, which is why the agent is told to use
  `service_start`.
- **How much testing** is the one thing a small model decides. Beside the agent and outside its worker (Claude: `claude -p --model
  haiku`; Codex: the lightest model the ChatGPT plan lists), it reads the diff stat and a trimmed diff and answers `none` (docs,
  comments, tests only, CI and lint configuration), `local` (anything that changes what runs) or `prod_like` (migrations and queries
  over real data, infrastructure and deploy configuration, bindings, caching, real auth providers, hot paths), with one sentence of
  what to exercise, and `visual`: whether a screenshot can demonstrate a change to the running app’s presentation. Runtime behavior
  that a screenshot cannot demonstrate, such as bridge event delivery, needs direct exercise. When the diff also changes presentation,
  it needs a screenshot of those exact trees. No usable answer means `local`. A worker with no production-like environment tests a `prod_like` change
  locally, and the agent is told that is the strongest test available. Verdicts are cached per state of the trees.
- **The block.** At Stop, a changed tree that did not run, or a visual one with no screenshot, is sent back with the judge's sentence
  and what is missing, once per state of the trees and what it lacks (and never the continuation, `stop_hook_active`). A turn that
  made a visual change and whose answer shows no image taken since its last change is sent back to put one there. Together with the ship gate's reason when both apply: test first,
  then ship. `gh pr create` and `gh stack submit`, and a push to an open PR's branch (its commit's tree), ask the same question
  about that one repository, once per state.

Measured with the real Claude CLI and Haiku (2 to 5 s each): a sidebar badge's class change was judged `local`, visual, and a
query's new owner filter `prod_like`, not visual; a README typo was judged `none`, a button's `disabled` state and the
bridge's own gate change `local`, and a migration with a backfill `prod_like`. Against this repository's build services, `web`
(Vite, `--port 3000` rewritten) ran behind the proxy on 3000 and `server` fell back to a side port; a `/healthz` left the change
untested and one page load through 3000 passed it.

## Candidate verification

`verification_start` boots the current source snapshot with the build's service, optionally overridden by the repository's `.dorks/verification.json`. The process starts in a separate checkout with a fresh home directory and an explicit environment. When masked production data is available, the Worker gives it one fresh writable branch. The candidate runs its own build, migrations and seed before startup.

### Where production's data goes (Verification)

Production is the build's, not the team's: two builds are two apps with two productions. Each build's page (Verification ›
Production database) holds its production (a read-only URL, or a Neon project with the team's own Neon), its masked copy's state and
its masking rules; its workers branch from that copy, under the variable the build's Verification names. Settings › Verification only
says where the copies are kept and holds the team-wide actions (the nightly refresh, deleting every copy, the allowance).

Production is any Postgres (Neon, Supabase, RDS, PlanetScale Postgres; not MySQL yet). By default Dorks hosts the copies; a team can
keep them in its own Neon account instead (Neon is what branches a copy per worker in seconds). Settings › Verification lists the
same facts, and the setup agent tells the owner before they paste anything (`infra/bridge/skills/prod-like-data`). Each is enforced in
dorks-cloud `src/prodlike/`:

- **Only read.** The owner gives a read-only user's URL once per build, on the build's page or in the setup worker's secure form
  (platform custody, which records the build it asks for): stored sealed under the org's key for that build, never sent to the
  bridge or any agent. The foreign server holding it is dropped after every build (`build.ts` `detachSource`).
- **Masked as it is copied.** A URL source is read through `postgres_fdw` with the masks inside the `SELECT`, so real values never
  land. A Neon project source (own Neon only) is masked in place on a branch, then vacuumed, before any worker branches from it.
- **Fail closed.** An unreviewed personal column stops the build; afterwards every masked value must be one its mask wrote and no kept
  text or JSON may hold an email. Any failure deletes the branch and workers keep the copy they had.
- **Isolated.** Hosted: one Neon project per org in Dorks' Neon organization, in the region the owner picks, shared with no other org;
  each build's masked copy is a branch of its own in it.
  Each worker gets its own branch and a login that works on that branch only, deleted with the worker.
- **Deleted when it stops.** Removing a build's production (or deleting the build) deletes its copy; deleting every copy (Settings,
  or Disconnect) deletes the project or the branches Dorks made; an org that leaves Teams loses its hosted project on the next cron pass.

### Agent checks

Use the verification URL to exercise the change with the browser, HTTP, or another client. The proxy records traffic, and the agent chooses what behavior to check. `verification_finish` records the expected and observed behavior, evidence, and outcome. The card shows the environment, build, migrations and server stages underneath the agent checks. The Worker associates the GitHub check with the committed candidate. Draft runs keep evidence in chat.

A check the agent reports as blocked leaves the run without a verdict: a grey card and a neutral GitHub check, not a failure. It is still not an answer. `verification_start` takes `env` (variables for the candidate's setup, build and server) and `setup` (a command run in its checkout before the build), so the agent can point the candidate at stand-ins it runs with `service_start` and copy in untracked config. When the last run ended blocked or failed and no later run passed, the Stop and PR gates send the agent back once per run to fix what stopped it and run again (`verify.ts` `rerunReason`); it may leave a run blocked only by saying in its answer what is still unverified.

Dorks Teams includes the monthly production-like testing allowance described in [Plans](cloud.md#plans). Telemetry pauses when its allowance is exhausted. An exhausted hosted data allowance blocks provisioning a fresh branch.

The Verification skill covers the startup recipe, data isolation, testing integrations, and how to report a result. Use `dorks verification status [run-id]` to inspect a run or `telemetry_query` with its ID to inspect its traces.
