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
service's start in a session is then a warm start.

## Services

A build's spec gains `services`: at most 10 of `{name, command, cwd?, port?, preview?}` (`cwd` under `~/work`, `preview` needs a port).
They are part of the spec hash, so the owner approves them like the setup script; a build with none keeps the hash it had before
services existed (no image goes stale on upgrade). Agents propose them with `machine_draft` `services`; the owner edits them under
Verification on the build's page and reviews proposals on the draft review.

**At build time** (dorks-cloud `src/runtime/buildSpec.ts` `service-check`, after the setup and repo scripts, same run script, same build-time variables): each service runs
through `service-check`: started in its own process group from its directory, waited on until its port listens (`ss`, any address)
or, without a port, until it has run for 5 s; its first page is requested (`curl localhost:<port>/`, which is when dev servers
compile), then the whole group is stopped. Up to 300 s per service. A service that exits or never listens fails the run with its last
30 lines of output, so a broken dev server is caught at build time, not in a session.

**In a session** (`infra/bridge/src/services.ts`): `configure` carries the build's services. The `service_*` MCP tools reach the bridge's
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
preview (a port already shown keeps its URL), and the tool returns the URL for the answer to link beside the image.

## Live verification (the live-test gate)

Part of the Stop hook and the PR gate ([autonomy](autonomy.md)). Claude and Codex sessions; not for a crew coordinator. Nothing in it
is judged from what the agent did or said.

- **What changed** is read from git (`verify.ts`). Each checkout's working tree, tracked and untracked files but never ignored ones, is
  hashed into a git tree id through a copy of its index (`git add -A` and `git write-tree` under `GIT_INDEX_FILE`; the real index and
  its lock are never touched). An edit tool, a script, a rebase or Codex all show up the same way. The change is the diff from the
  last tree that passed in that checkout, else from the tree the session started on (`live-checks.json` in the state dir keeps both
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
- **How much testing** is the one thing a small model decides. Beside the agent and outside its session (Claude: `claude -p --model
  haiku`; Codex: the lightest model the ChatGPT plan lists), it reads the diff stat and a trimmed diff and answers `none` (docs,
  comments, tests only, CI and lint configuration), `local` (anything that changes what runs) or `prod_like` (migrations and queries
  over real data, infrastructure and deploy configuration, bindings, caching, real auth providers, hot paths), with one sentence of
  what to exercise, and `visual`: whether a screenshot can demonstrate a change to the running app’s presentation. Runtime behavior
  that a screenshot cannot demonstrate, such as bridge event delivery, needs direct exercise. When the diff also changes presentation,
  it needs a screenshot of those exact trees. No usable answer means `local`. A session with no production-like environment tests a `prod_like` change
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

## Verification: A/B on the box (Dorks Teams)

Cloud-backed runs return a preliminary HTTP comparison when replay ends. Dorks Cloud collects Sentry evidence in the background and completes the pending GitHub check. Use `dorks verification status [run-id]` to retrieve the final verdict, including for drafts. The CLI exits with status 4 while Cloud is finalizing the run.

See [Verification fidelity](verification-fidelity.md) for what the check establishes and where stronger release evidence is needed.

The PR gate (the bridge's PreToolUse hook, `hooks.ts`): opening a PR is where a change is checked, walk before run. First, was it tested against the running software (the testing judge, on the turn so far)? Then, on a box with the Verification engine, did a `verification_run` start on this commit? Each check refuses the PR once per commit with what to do; the agent does it, or opens the PR again when there is nothing to test or verify. A commit counts as verified once a run *reported* on it (a run that failed on the box, or a draft run on uncommitted changes, does not). A `git push` to the branch of an open PR is asked the same once per commit no run reported on, since it moves the PR past its check (Claude: the push is held once; Codex and the others: told right after it). The Stop-time testing gate still covers turns that change code without opening a PR, and edits made after a gated PR.

### Where production's data goes (Verification)

Production is the build's, not the team's: two builds are two apps with two productions. Each build's page (Verification ›
Production database) holds its production (a read-only URL, or a Neon project with the team's own Neon), its masked copy's state and
its masking rules; its sessions branch from that copy, under the variable the build's Verification names. Settings › Verification only
says where the copies are kept and holds the team-wide actions (the nightly refresh, deleting every copy, the allowance).

Production is any Postgres (Neon, Supabase, RDS, PlanetScale Postgres; not MySQL yet). By default Dorks hosts the copies; a team can
keep them in its own Neon account instead (Neon is what branches a copy per session in seconds). Settings › Verification lists the
same facts, and the setup agent tells the owner before they paste anything (`infra/bridge/skills/prod-like-data`). Each is enforced in
dorks-cloud `src/prodlike/`:

- **Only read.** The owner gives a read-only user's URL once per build, on the build's page or in the setup session's secure form
  (platform custody, which records the build it asks for): stored sealed under the org's key for that build, never sent to the
  bridge or any agent. The foreign server holding it is dropped after every build (`build.ts` `detachSource`).
- **Masked as it is copied.** A URL source is read through `postgres_fdw` with the masks inside the `SELECT`, so real values never
  land. A Neon project source (own Neon only) is masked in place on a branch, then vacuumed, before any session branches from it.
- **Fail closed.** An unreviewed personal column stops the build; afterwards every masked value must be one its mask wrote and no kept
  text or JSON may hold an email. Any failure deletes the branch and sessions keep the copy they had.
- **Isolated.** Hosted: one Neon project per org in Dorks' Neon organization, in the region the owner picks, shared with no other org;
  each build's masked copy is a branch of its own in it.
  Each session gets its own branch and a login that works on that branch only, deleted with the session.
- **Deleted when it stops.** Removing a build's production (or deleting the build) deletes its copy; deleting every copy (Settings,
  or Disconnect) deletes the project or the branches Dorks made; an org that leaves Teams loses its hosted project on the next cron pass.

The **Validation Engine** is the testing above: the agent starts the build's services and exercises its change before it stops. The
**Verification** ([Worker implementation](../apps/cloud/src/prodlike/)) adds production's shape: a database branch of scrubbed production as
`DATABASE_URL`, and per-box traces (`SENTRY_DSN`, `SENTRY_ENVIRONMENT=box-<session id>`, `SENTRY_TRACES_SAMPLE_RATE`,
`PREVIEW_ENV_SPAN_BUDGET` from configure). On top of those, two agent tools in the bridge:

- `telemetry_query` (`dorks telemetry`): this box's own errors, spans, per-route p95 and span usage, read by the Worker from Sentry under
  the box's environment only.
- `verification_run` (`dorks verification run [--path /x]…`; `infra/bridge/src/verification.ts`): runs the PR's base, then the agent's change, on
  the same port and box, each against a **fresh branch of scrubbed production** the Worker makes for the run (`databases` in the
  `start` answer; deleted when the run reports or aborts, or with the session), replays the same load against both, and reports both
  halves. The Worker compares them (dorks-cloud `src/prodlike/gateCompare.ts`) and posts the `Dorks / Verification` check on the head commit. Only GET and HEAD are sent unless the
  team allows writes.
- `verification_run` with `check: true` (`dorks verification check [--path /x]… [--plan plan.json]`): the quick look before a run, in
  seconds. It says which plan it resolved and from where, starts head's service once on the box's own data (no branches, no migrate or
  seed, no check), sends each distinct request once and reports each status (404: a wrong path; 401/403: it needs headers); writes are
  listed, never sent. Only a check takes `plan`, a plan to try before it is saved to the build or the repository (a run uses only the
  reviewed ones).

### Configuring the run: the build, or the repository

What to start and replay comes from, in order:

1. The repository's `.dorks/verification.json` (reviewed in the PR like any code): `service` (a build service's name, or
   `{command, port, cwd?}`), `ready`, `setup`, `seed`, `migrate`, `load`, `rounds`, `requests`, `concurrency`. Field by field over
   the build's Verification: a field the file leaves out keeps the build's (`ready` only when the file names no service of its own).
   Existing `.dorks/preview-env.json` and `.dorks/prodlike.json` plans are recognized in that order when the canonical file is absent.
2. The build's **Verification** (`previewEnv` on the build, `buildVerification` in `packages/shared/src/builds.ts`): `service` (one of the build's
   services with a port), `ready`, `migrations`, `seed`, `load`, plus the data half (`envVar`, `orm`, `evidence`). The owner sets it
   on the build's page (Verification section); a setup agent proposes it with `machine_draft` `verification` and the owner approves it with the
   draft. `configure` hands it to the bridge (`previewEnv`); it is outside the spec hash, so editing it never makes the image stale.
3. Else the build's only service with a port.

The build page links to plan files on the build's configured repository branches (or the default branches). Runs read the
actual base and head checkouts. Build defaults and repository plans both work without a Postgres copy.

The load is the tool's `paths` (the routes the change touches: the fastest way), then the plan's `load` (requests inline, or files:
a `.mjs` weighted list or function, a `.json` list), else `.dorks/load/*.mjs` and `.dorks/load/*.json`. A request is `{path, route?, method?, weight?}`; `route` names the
parameterized route (`/items/:id`) so the box's numbers line up with Sentry's transaction names.

How it runs, fast and like production:

- **Head runs in the repository itself**, installed and warm. Uncommitted changes are tested too; the run is then a draft and no check
  is posted (the check would name a commit that does not hold them). Base runs in a checkout kept for the box's life
  (`$TMPDIR/dorks-verification`, three per repository); with no `setup` and the same lockfiles it borrows the repository's
  `node_modules`, and a `setup` runs again only when it or a lockfile changes.
- Each half's service **starts once** and serves its warm-up and every round; it idles 2.5 s so the Sentry SDK flushes, then stops.
- **Each half on its own branch**: base migrated by base's `migrate`, head by head's, both seeded by head's `seed`. Without branches
  (no data source, hosted data paused) both share the box's database, base first, and the result says so.
- **The port is checked first**: a build service holding it is stopped for the run and started again after; anything else refuses the
  run (it would be measured instead of the change). It is checked again before each half: a process base forked out of its group (a
  daemon, a container) would otherwise answer for head.
- **Status codes count**: the Worker fails only on 5xx and network errors, so the box judges 4xx itself. A route base served (2xx/3xx,
  never 4xx) that answers 4xx on head is a route the change broke: those answers count as head's failures. A route with no 2xx/3xx on
  either half is named in the notes, and when that is every route the run stops instead of posting a pass on nothing.
- When Sentry has seen none of the requests after 45 s the app does not report to it: the run compares the box's own numbers and says
  how to add the SDK, instead of waiting three minutes.

- **Stress** (`profile: "stress"`, the tool's argument or a plan field, `dorks verification run --stress`): round 1 runs at the plan's
  concurrency and each round after doubles it (4, 8, 16; at most 64), the same for base and head round for round, so the Worker's
  comparison stays paired. The request count does not change, so neither does the span budget. The Worker's table has one p95 per
  route, so under stress the runner adds a note with the box's p95 per round for the busiest routes, base then head: a gap that widens
  round by round is a load problem (a lock, a pool, an N+1).

### Production traffic as load (`verification_traffic`)

`verification_traffic {file, out?, top?, samples?}` (`dorks verification traffic <file>`; `infra/bridge/src/traffic.ts`) turns an export of
what production served into the load: a HAR, an nginx or Apache access log, an NDJSON request log, or a Sentry transaction or span
export (`transaction` like `GET /items/:id` names the route). It keeps GET and HEAD with a 2xx or 3xx status, groups by route (numbers
become `:id`, UUIDs `:uuid`, unless the export names the route), keeps the `top` busiest routes (30) with up to `samples` concrete paths
each (3), weights them by share, and writes `.dorks/load/traffic.json` (`{about, requests}`), which every later run reads by itself.

Sanitizing is fail-closed. It never reads headers, cookies, bodies, hosts or client addresses. It drops a request whose path holds an
email, a JWT or known key, a long token, a phone number or an IP address, and it drops writes (no bodies, real side effects), errors and
static files. It strips query parameters with a sensitive name (`token`, `session`, `email`, `q`, `search`, `name`, …) or a personal
value. Then it scans the whole output again and writes nothing when anything personal is left. A raw export inside the repository is
refused, so it cannot be committed by accident. The written file carries the export's file name, never its path.

### Skills for prod-like testing

The `dorks` MCP server serves two skills beside `machine-setup` over the MCP Skills extension ([builds](builds.md), "machine-setup"),
markdown in `infra/bridge/skills/`:

- **`verification`**: the fastest run, how to make it faithful (production traffic, then data, then stress, then a plan that keeps it),
  and the rules. References: `plan.md` (every `.dorks/verification.json` field), `load.md` (formats, what is sanitized, load scripts,
  stress), `results.md` (each failing metric, what it usually means and the `telemetry_query` that shows where).
- **`prod-like-data`**: getting production's shape without its people, safest first: traffic as load, a deterministic seed shaped by
  production's aggregates (row counts, fan-out percentiles, null rates, enums), a scrubbed export checked before use, the Teams data
  source. References: `sanitize.md` (columns by name, values by pattern, the checks after loading), `shape.md` (the aggregate queries
  and the seed).

The `dorks` MCP server's `instructions`, `verification_run`'s description and the SessionStart Verification line name the skill URIs, so an agent
without native skill loading reads them as resources.

The SessionStart context names the Verification when the box has it (its database a branch of production, its own Sentry
environment) and asks for `verification_run` on changes to a route, a query or a migration; the verify gate's reason says the same.

Dorks Teams includes a monthly allowance for these prod-like checks ([cloud](cloud.md), "Plans"): 1,000,000 spans and 1,000 error
events sent to Dorks' Sentry, and, when Dorks hosts the org's Neon data, 2 GB and 20 compute hours. Past a limit that part pauses
until the 1st of next month (UTC), and nothing is billed extra; the setup and traces views carry the month's usage as `allowance`.
