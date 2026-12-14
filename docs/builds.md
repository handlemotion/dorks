# Builds

A **build** is a named machine setup, separate from repositories: the tools a worker's sandbox has installed, the environment
variables it gets and the repositories already cloned into it. A worker starts on a build, so its machine is ready when it boots
instead of the agent spending its first minutes installing things. A worker on no build starts from the base snapshot
([Boat](boat.md#base-snapshot)). Local workers on the Mac never use builds.

Code: the dorks-cloud Worker runs builds (`src/runtime/builds.ts` definitions, variables and drafts; `buildSpec.ts` validation, the spec
hash and the setup script; `buildRuns.ts` runs; `buildAgent.ts` the agent's op; `buildRoutes.ts` the API). In this repository: the wire
types (`packages/shared/src/builds.ts`), the agent's `machine_*` tools (`infra/bridge/src/mcp.ts`), the Builds page
(`apps/web/src/routes/_conn/_app/builds.tsx`, Builds in the sidebar, and `apps/web/src/components/builds/`) and the chat cards (`apps/web/src/components/BuildCards.tsx`).

## Decisions

| # | Decision |
|---|---|
| 1 | **A build is a Boat saved snapshot layered on the base snapshot.** A run executes the build's setup in a fresh sandbox created `from` the base, then saves it under one name per build (`dorks-b-<org hash>-<build id>`). No Dockerfile: Boat has none, a saved snapshot is its image. |
| 2 | **Setup runs once, at build time**, never at every worker start. Workers wake from their own disk. |
| 3 | **Variables and secrets reach the worker through `configure`**, with the org's shared variables (a build variable of the same name wins), not through Boat environments: a changed value reaches a worker at its next wake, and nothing is written into the box's shell files or stop snapshots. |
| 4 | **Per-repository setup scripts: yes. Per-repository variables: no.** A repository entry has an optional script run in its clone at build time. Variables are process-wide. |
| 5 | **Agents edit a draft, never the build.** Every worker gets five deferred MCP tools scoped to its own build: read it, edit a draft, run the draft in a throwaway sandbox, read the logs, submit the draft. Only an owner or admin turns a draft into the build. |
| 6 | **No image from a spec nobody approved, and no secret value in a script nobody approved.** Every spec has a hash. Saving an image and exporting build-time secrets both require the approved hash (an owner's or admin's edit approves itself; an agent's draft is approved by their click). Trial runs (no save, no secrets) do not. |
| 7 | **"Set up a machine" is an ordinary worker**, opened from a build's page (`POST …/api/dorks {setup: true, buildId}`, `setupBrief` in `apps/web/src/components/builds/SetupDialog.tsx`): no repository required, and the build needs no image yet (it starts from the base). A worker on the base machine can propose a new build: its first `machine_draft` creates an empty, unapproved build and moves the worker onto it. Rejecting that draft deletes the build. |
| 8 | **Tools load on demand.** Claude Code defers MCP tool schemas: only the tool names, one sentence of the server's instructions and the `machine-setup` skill's description reach every worker. |

## Concepts

- **Build**: the definition (name, machine size, setup script, repositories, services, variables). Limits: 50 builds per org, 10
  repositories and 10 services per build, 100 variables per build, 16 KB per value, 64 KB per script.
- **Spec**: what changes the image: setup script, repositories and their scripts, machine size (`small`, `default`, `large`, `xlarge`),
  the *names* of the variables marked "needed while building", and the services ([services](services.md)). Its hash is what gets approved.
  The build's Verification (`previewEnv`, [services](services.md#verification-ab-on-the-box-dorks-teams)) is outside the spec.
- **Build-time values**: the values of those variables. Not in the spec hash, but tracked for staleness through a keyed digest.
- **Run**: one execution of a spec. `image` runs save the image; `trial` runs do the same steps and save nothing.
- **Draft**: an agent's proposed spec and variable changes for its worker's build, one per (build, worker).
- **Staleness**: an image is out of date when the spec changed, the base snapshot changed under it, a build-time value changed, the
  org changed plans (another Boat account), or its repositories' setup files changed ([drift](#drift)). The build's page shows Rebuild
  with the reason; only drift rebuilds by itself.

## A run

The Worker runs a build as a chain of Queue messages, each carrying on from the step stored on the run and handing over before the
consumer's 15 minutes are up; the minute cron re-sends a run that went quiet. One run per build, and one running run per org at a time
(Boat's start limits are per account). Teams build on the org's Boat account, Dorks Cloud on cloud credit.

| Step | What happens |
|---|---|
| `prepare` | Delete leftover sandboxes of this build's runs. |
| `create`, `start` | A sandbox `from` the base snapshot at the build's size, with Boat's 2 hour lifetime as a safety net; wait for `ready`. |
| `clone` | Each repository is cloned with a GitHub App installation token in a one-shot credential helper (10 minutes per repository), with clean `origin` URLs. The token files are deleted before the setup starts. |
| `setup` | One detached command: the build-time variables (an image run of the approved spec gets all of them; anything else only the plain ones), the setup script, each repository's script in its clone, then each service checked and warmed ([services](services.md)). The output is redacted and stored (a capped tail). Cap: 30 minutes. A trial ends here. |
| `scan` | Image runs: refuse to save if a secret value or a clone token appears on disk (`grep -lF` over the files of `/home /root /etc /usr/local /opt /var/lib`, skipping mount points below them that show another place, such as Boat's lazy-disk views under `/var/lib/ascii-lazy`); the error names the files. |
| `save`, `finish` | Save the snapshot, wait until it is `ready`, record it as the build's image. The sandbox is deleted on every outcome. A failed image run keeps the last good image in use. |

Deleting a build cancels its runs and deletes its saved snapshot in the background. Each build adds one saved snapshot to the Boat
account, plus sandbox time while it runs ([Boat](boat.md#cost)).

## Drift

An image holds its repositories as they were cloned and set up. When the product moves on (a new dependency, a new Node version), every
new worker would install the difference before it can start anything, and verification pays the same on every run. Drift keeps the
image in step without anyone remembering to rebuild (`apps/cloud/src/runtime/buildDrift.ts`, `refreshDriftedBuilds` in `buildRuns.ts`).

| Step | What happens |
|---|---|
| Detect | A `pull_request` webhook, closed and merged, into a branch a build with an image clones (its `branch`, or the default branch). The Worker lists the PR's files with the installation's token and keeps the **setup files**: lockfiles (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `bun.lock`, `Cargo.lock`, `go.sum`, `uv.lock`, `poetry.lock`, `requirements*.txt`, …), toolchain pins (`.nvmrc`, `.node-version`, `.tool-versions`, `.python-version`, `rust-toolchain.toml`, `mise.toml`, …), `Dockerfile`s, compose files and `.devcontainer/`. Any found: the build records them (`builds.drift`, `drift_at` the latest merge) and its image is stale with the files named. Source, docs and tests never count. |
| Refresh | The minute cron starts an image run (`startedBy: "auto"`) for a drifted build when **Rebuild when setup files change** is on (`autoRefresh`, the default), its spec is the approved one, no run is in progress, and the latest merge is 10 minutes old (merges close together are one rebuild). A healthy build has no daily limit: a merge later the same day rebuilds again, so an image is stale for at most about 20 minutes after the last merge unless a rebuild is running or failing. |
| Clear | An image run that started after the latest drifting merge clears the drift, whoever started it. A merge during a run leaves the drift, so one more rebuild follows when the run ends. |
| Back off | Only failures wait: an automatic rebuild that could not start (Boat disconnected, a value missing), failed or was cancelled counts one (`refresh_failures`, its reason in `refresh_error`). The next try waits an hour, three times in a row, then a day, so a broken build can't loop. Any successful image run clears the count. The last good image stays in use meanwhile. |
| Status | The build's page says **Updating soon** (neutral) while drift waits for the automatic rebuild, and **Rebuilding** while it runs (`autoRebuild` on the build's view). **Out of date** (warning) means a person has to act: the toggle is off, the spec is not approved, the image is stale for another reason, or the automatic rebuild failed (the line under it says why and when it tries again). |

Refreshing never changes the spec, so it needs no approval (decision 6): it is the same rebuild an owner's Rebuild click makes. A change
to the spec itself (a new tool, a new service) still goes through an agent's draft and the owner's approval. Direct pushes to the
branch, without a pull request, are not seen.

## API

Use the [Worker routes](../apps/cloud/src/runtime/buildRoutes.ts) and [shared schemas](../packages/shared/src/builds.ts). Build variables expose secret names and flags only. Draft approval checks the revision the owner reviewed so a changed draft cannot be approved by a stale screen.

Setup workers can start on a build without an image. Ordinary workers wait for a ready image. Rebuilding leaves existing boxes alone.

## Agent tooling

The `dorks` MCP server in the box (`infra/bridge/src/mcp.ts`) has five tools, forwarded as the bridge's `build` op
(`{action: "get"|"draft"|"run"|"logs"|"submit"}`, dorks-cloud `src/runtime/buildAgent.ts`). The Worker resolves the build from the
authenticated session: there is no build id to forge, and no secret value crosses the op.

| Tool | What it does |
|---|---|
| `machine_get` | The worker's build (secrets by name only), image status, the last run and this worker's draft. On the base machine it says so. |
| `machine_draft` | Writes this worker's draft: any of `setupScript`, `repos`, `machineType`, `services`, `verification`, `vars` (merged by name; a secret with a value is refused, so a value never passes through a transcript), and `name` on the base machine. Editing a submitted draft withdraws it. |
| `machine_run` | `kind: "trial"` (default) runs the draft without saving or secrets; `kind: "image"` rebuilds the approved spec, never the draft. |
| `machine_logs` | A run's status and redacted log: `tail` lines (default 200) or lines containing `grep` (a plain substring), at most 64 KB. |
| `machine_submit` | Submits the draft with a `note` for approval. |

Caps: per worker, 10 trial runs a day; per build, 5 agent-started image runs a day. Past them the tool tells the agent to ask.

**In the chat** the Worker sends cards through the worker's command stream (dorks-cloud `src/runtime/chatCards.ts`): the submitted
draft (`build_draft`, with the agent's note and a diff of what it changes, taken at submission: setup script, repositories, services,
Verification, variables and size; Review and Approve), the decision (`build_decision`, which also reaches the
agent as a turn), and a run of the worker's build (`build_run`, updated in place at each step). An owner's own runs show on the Builds
page only.

**The `machine-setup` skill** (`infra/bridge/src/mcp-skills.ts`) says when a change is worth proposing and the loop: try in the box,
`machine_draft`, `machine_run` (trial), `machine_logs`, fix, `machine_submit`, then the image run after approval. The `dorks` server
serves it over the MCP Skills extension (`skill://machine-setup/SKILL.md`, also readable as a resource), beside the `verification`,
`prod-like-data` and `stacks` skills ([services](services.md#skills-for-prod-like-testing)).

## Still open

1. **Secret files** (`.env`): not supported. Through `configure` the bridge would write them into the clone, which puts them on the
   worker's disk and its stop snapshots.
2. **Boat environments** for variables: revisit if agents ever sign in through one ([Boat](boat.md#signing-in-an-agent)).
