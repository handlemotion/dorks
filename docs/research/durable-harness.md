# durable-harness for Dorks

Research for the owner's question: is Vercel's durable-harness smarter than what we have? Read on 2026-12-12 against the blog, the docs, the source at
[vercel-labs/durable-harness@24a8871](https://github.com/vercel-labs/durable-harness/tree/24a8871) and a local run of its tests. It builds on
[pi.md](pi.md) and [dork-architecture-2026.md](dork-architecture-2026.md).

## Answer

**Borrow the pattern only.** Skip it for workers and for dorks. The idea is good, and it matches what our workers lack: write each tool call's intent
before it runs and its outcome after, and when a turn resumes, tell the model which calls may have half-run. The package itself doesn't fit:

- Claude Code and Codex run only in a Vercel Sandbox. The code refuses any other machine, so it can't drive our boats.
- It drives Claude Code through the Agent SDK with a Vercel AI Gateway key. That rules out the user's own Claude plan and Codex on ChatGPT.
- It switches off the Claude Code features our workers rely on: subagents, background shells, Monitor, cron, worktrees, settings and hooks.
- It has no Antigravity or Gemini adapter.
- The Cloudflare World is an unmerged draft, and Claude Code can't run on it at all.
- It is two releases old (0.0.2), with no release since 2026-11-06.

Pi dorks already get the same guarantee from Pi Durable in a Durable Object ([pi.md](pi.md)).

**First PR:** an intent and outcome ledger in the bridge. The PreToolUse and PostToolUse hooks we already install (`infra/bridge/src/hooks.ts`)
append each call's id, tool, input digest and status to a file next to `messages.log`. When a turn restarts (dead-turn recovery, the Grow on Demand
hand-off in `resize/checkpoint.ts`), the bridge opens the resumed turn with a note built from that file: finished calls, and calls that "may have taken
effect: check before repeating". This copies durable-harness's `recoveryNote`, needs no new storage, and works for all our engines that expose hooks.

## 1. Can it wrap Claude Code or Codex in our boats?

No, not without a fork. The blog says so ("Claude Code and Codex always run in a Vercel Sandbox"), and the code enforces it:

- The harness takes a `SessionMachine` that must carry a private brand. Only one module can mint it: the session factory in
  `packages/harness-sandbox/src/session.ts`, which builds a Vercel Sandbox VM over a Vercel Drive. A hand-written machine fails the turn with
  `Unavailable('sandbox_required')` (harness-claude-code README).
- A local stand-in exists for tests (`brandForTests`). It refuses to run unless `DH_TEST_LOCAL_SANDBOX=1`, a test runner is active, `VERCEL` is
  unset and `NODE_ENV` isn't `production`. Its doc comment says the flag alone isn't enough, so that "on a host that is not Vercel (self-hosted,
  Cloudflare) an operator" can't turn it on.
- The seam a fork would implement is `SandboxApi` (`harness-sandbox/src/api.ts`: `projectId`, `getDrive`, `createDrive`, `getSandbox`,
  `createSandbox`), plus a VM image built by its recipe (`base.ts`): its relay, the pinned `claude` 2.1.296 and Codex binaries, bubblewrap,
  socat and an unprivileged `agent` user. The driver (the "Function") runs `query()` outside the VM and talks to the CLI through the relay.

So the shape is a driver outside the box and the CLI inside it. Our bridge runs inside the box and spawns `claude -p --input-format stream-json
--resume <id>` (`infra/bridge/src/claude.ts`) and `codex app-server` with `thread/resume` (`codex.ts`). Adopting it means moving the driver out
of the box and maintaining a forked factory. That is the same "Large" rewrite the ContainerHarness row in
[dork-architecture-2026.md](dork-architecture-2026.md) rejected.

## 2. Can the World be Cloudflare?

Only for the in-process harnesses, and only as a draft.

- `apps/cloudflare` in the repo is marked experimental. It runs one Durable Object per session on `@workflow/world-cloudflare`, vendored from
  [vercel/workflow#4682](https://github.com/vercel/workflow/pull/4682) ("Proof of concept", open, last updated 2026-10-08). Its README says it
  "has not been deployed to Cloudflare" and lists Claude Code, Codex and OpenCode as "No: they are child processes, which a Worker cannot spawn".
  Pi, pi-durable, fx and the AI SDK harness run on it.
- The published Worlds are Vercel, local files, Postgres, MongoDB, Redis and Turso. D1 and R2 aren't among them. For workers we would add Postgres
  (or Turso) beside our D1.

**What it stores:** every effect (each tool call's intent and outcome, attaches, placed messages), journal batches that mirror Claude Code's
transcript line by line, the normalized transcript, spend records, and "documents" (typed JSON such as the Drive manifest).

**Size, measured:** one Claude Code turn with one Bash call, killed and resumed, left **201 KB in 138 files** on world-local (spike below).
Claude Code's own transcript for the same turn is a few KB, so expect the log to be tens of times larger than the transcript.

**Resume cost, measured:** **0.95 s** from the new driver starting to the turn completing, on the stand-in VM with a scripted model. The whole
session took **2 model requests**: the one the crash cut off and one recovery request. Finished model calls aren't paid again. The recovery request
resends the whole conversation, though, and open issue [#65](https://github.com/vercel-labs/durable-harness/issues/65) says the relay drops
`x-claude-code-session-id`, so through the AI Gateway "prompt caches go cold". On a real Vercel Sandbox add the VM attach. The repo publishes no
number for that, and I couldn't measure it.

## 3. What it would replace in Dorks

| Dorks today | durable-harness equivalent | Verdict |
| --- | --- | --- |
| Bridge session restore: `claude --resume`, Codex `thread/resume`, transcripts in the box's home dir | Transcript mirrored into the World and rebuilt on a new VM | Better for losing a disk, which our boats don't: Boat keeps the home dir across resume and resize. Keep ours |
| Dead-turn recovery (being built) | Queue backstop plus a log of intents: a dead drive is redelivered, interrupted calls are reported, never rerun | **The part worth copying.** The ledger in the first PR gives us the "never rerun, say so" half. Our cloud lifecycle already redelivers commands |
| Grow on Demand hand-off (`resize/checkpoint.ts`: turn text, step, session id, fsynced) | Same log; the drive restarts on a new VM | Ours is enough for a planned stop. The ledger makes the restarted turn say what half-ran |
| Pi Durable in a Durable Object (`apps/cloud/src/runtime/brain.ts`) | `pi-world` on a World | No gain: we already run pi-durable directly on DO SQLite. Its pi-world has open bugs on our version range ([#62](https://github.com/vercel-labs/durable-harness/issues/62): "every turn fails on pi-durable 1.5.x"; we run 1.8.0) |

What we'd have to keep even with it: the bridge's hooks, MCP servers, skills and settings. durable-harness loads no setting sources (a planted
`/workspace/.claude` is ignored by design), keeps `Task` and `Agent` off "even under the preset", turns off background shells, cron, worktrees
and the task list (`CLAUDE_BUILTINS_OFF`), and clamps Bash to what is left of the invocation. Settings and plugins are open PRs (#58, #59).

## 4. Antigravity, Gemini, and subscription sign-ins

- **Antigravity / Gemini CLI:** no adapter. The supported harnesses are Pi, fx, OpenCode, eve, Claude Code and Codex. A new CLI needs a port written
  on `harness-world-process` (its `reference/` fake CLI is the template), and it would still run only in a Vercel Sandbox.
- **Claude Code on the user's plan:** no. The CLI's key is a per-attach placeholder. The driver's gateway handler adds the real credential, which
  defaults to `AI_GATEWAY_API_KEY` or the Vercel OIDC token. `credential` and `gatewayUrl` can be overridden, but requests must match a fixed route
  table (`CLAUDE_ROUTES`), and the CLI is driven by the Agent SDK with its tools and settings replaced. Anthropic sanctions a subscription only for
  the unmodified binary with the user signed in ([dork-architecture-2026.md](dork-architecture-2026.md) §1). Our bridge does exactly that today.
- **Codex on ChatGPT:** no. Its config refuses `chatgpt_base_url` and the key is the Gateway credential (`harness-codex/src/config.ts`).

In short, it needs API keys, normally through Vercel AI Gateway.

## 5. Maturity

| | |
| --- | --- |
| Licence | Apache-2.0 (repo and `packages/durable-harness/LICENSE`) |
| Status | "Beta" on the docs page; `apps/cloudflare` "experimental" |
| Releases | `durable-harness@0.0.1`, `0.0.2` (2026-11-06). A "Version Packages" PR has been open since 2026-11-19 |
| Activity | Repo created 2026-10-16; 35 commits; last commit 2026-11-23, last push 2026-12-01 |
| Open work | 10 open issues, all bugs or proposals: two that kill sessions (#66 after 8 redeliveries, #68 a Pi replay), two relay header bugs that break Claude Code (#53 a 400 on the first call, #65 cold caches). About 19 open PRs, most from early November |
| Adoption | 360 stars, 28 forks. The blog names OpenWork and HanaAgent as apps on open-source harnesses, not as durable-harness users. I found no production user |
| Breaking changes | The Claude Agent SDK is a peer pinned exactly (0.3.296), because the mirrored transcript format is CLI-internal; another version is refused at the first drive. Options were removed when the CLI moved into the VM (`cwd`, `host`, `env`, `workspaceNote` now throw) |

The `@ai-sdk/workflow-harness` package is something else: it lives in [vercel/ai](https://github.com/vercel/ai) (`packages/workflow-harness`),
depends on `@ai-sdk/harness`, and publishes almost daily (1.0.209 on 2026-12-12). This repo doesn't depend on it, and I didn't evaluate it.

## 6. Spike

What ran, on this box (8 GB, 2 cores, no credentials, no network for the model): the repo's own crash drills in
`packages/harness-claude-code/test/sandbox-restart.test.ts`. They use **the real Agent SDK and the pinned `claude` 2.1.296 binary** on the
stand-in VM (the real session factory over local relays, a temp dir as the Drive), against a scripted Messages API, with world-local as the World.
Each "invocation" is a fresh World and harness over the same data dir, so the resume reads only the log. Steps and the one-line timing patch:
[scratch/durable-harness-spike](../../scratch/durable-harness-spike/README.md).

| Drill | Result | Time |
| --- | --- | --- |
| R1: file and code word on VM A, VM A deleted, VM B recalls both from the log | pass | 3.7 s |
| R2: VM killed mid-Bash: intent in the log first, call comes back interrupted, `runs.txt` shows one start | pass | 4.1 s |
| R3: driver killed mid-tool while the VM lives: next invocation takes the VM over, old CLI killed, call interrupted, recovery note sent | pass | 3.8 s |
| R5: driver killed mid model stream: resumes, the API sees a well-formed conversation | pass | 3.3 s |

R3 with timing: resume 0.95 s, log 201 KB in 138 files, 2 model requests in all.

What I couldn't run: a real Vercel Sandbox, the real model through AI Gateway (the live drills need `DH_LIVE_SANDBOX=1` and a Vercel project),
the Cloudflare World under workerd, and anything on a boat. The stand-in can't be pointed at a boat outside a test runner, which is the finding of
§1.

## Sources

- Blog: [Making every harness durable](https://vercel.com/blog/making-every-harness-durable) (Pranay Prakash, Eric Dodds, 2026-10-19)
- Docs: [Agent harnesses](https://vercel.com/docs/agent-harnesses) (beta)
- Repo: [vercel-labs/durable-harness](https://github.com/vercel-labs/durable-harness), READMEs of `harness-claude-code`, `harness-process`,
  `apps/cloudflare`; `harness-sandbox/src/{session,machine,api,base,attach}.ts`; `harness-process/src/gateway.ts`
- Issues: [#53](https://github.com/vercel-labs/durable-harness/issues/53), [#62](https://github.com/vercel-labs/durable-harness/issues/62),
  [#65](https://github.com/vercel-labs/durable-harness/issues/65), [#66](https://github.com/vercel-labs/durable-harness/issues/66),
  [#68](https://github.com/vercel-labs/durable-harness/issues/68)
- Cloudflare World draft: [vercel/workflow#4682](https://github.com/vercel/workflow/pull/4682)
- npm: [`@ai-sdk/workflow-harness`](https://www.npmjs.com/package/@ai-sdk/workflow-harness)
