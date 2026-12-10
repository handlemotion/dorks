# Pi as the always-on dork's brain

Research and a spike for the [always-on agents](always-on-agents.md) pivot: can [Pi](https://pi.dev) (Earendil's open-source harness) run a dork's
persistent brain, so the dork can chat, take messages mid-turn and hand coding to workers without its box being awake? Read and built on 2026-12-09
against `@earendil-works/pi-durable` 1.8.0 and `agents` 0.35.1 (Cloudflare's `PiHarness`). The spike is [`apps/pi-brain`](../../apps/pi-brain).

## Summary

1. **Pi only grows itself when asked.** The core is four tools (read, write, edit, bash) and a short prompt. Everything else is an extension (tools,
   prompt sections, hooks on model requests and tool calls), and Pi can write one and `/reload` it in the same session. Nothing in Pi decides on its own
   to extend itself. Extensions run with full permissions and there is no sandbox, so a dork that edits its own extensions needs a review step.
2. **Pi Durable is the part that matters for us.** It commits every step to storage before showing it: a crash mid-run resumes from storage, an
   interrupted model call is retried, and a tool call reruns only if it is marked `replay: "safe"` (otherwise the model gets an "interrupted" result).
   Input that arrives during a run can join it after the current tool round (`steer`), queue as the next run (`followUp`) or be refused (`reject`).
   Sessions fork. Storage is a pluggable commit log; one of the backends is Durable Object SQLite.
3. **Cloudflare hosts it for us.** `PiHarness` (`agents/harness/pi`) opens Pi over a Durable Object's SQLite and wakes it with the object's alarm,
   so the object can hibernate while Pi waits and comes back after an eviction. The Dorks cloud is already Workers and Durable Objects.
4. **Tools run through an `ExecutionEnv`.** Pi's own file and shell tools touch nothing except through an environment the host supplies per conversation.
   That separates the brain (the Durable Object) from the hands (the box), which is what the always-on model needs: today every engine runs in the box
   (`infra/bridge`), so a dork has to wake its box to think.
5. **Both Pi Durable and `PiHarness` are experimental.** "The API changes without notice between releases"; `agents` supports one Pi minor at a time,
   and a newer Pi migrates stored sessions so an older one cannot open them (roll forward only).

**Recommendation:** use Pi Durable for the dork itself (one Durable Object per dork: persona, chat, messages mid-turn, routines, memory), and keep
Claude Code and Codex as the workers in boxes, as [crew](../crew.md) does today. Pin Pi exactly and treat upgrades as migrations.

## What the spike shows

`apps/pi-brain` is a standalone Worker (not deployed, not wired into `apps/cloud`) with one `DorkBrain` Durable Object per dork. The brain never codes:
it delegates with `dork_create`. What it says follows the dork message model of #755: its free text is the chat, split into messages on a line of
`---`, and `(pass)` or `NOTHING NEW` sends nothing; an assistant entry cut off by a crash (`stopReason` `aborted` or `error`) is never shown. A worker's report comes back as
input with its own entry kind, `dorks.crew_report`, kept across an abort (`onAbort: "keep"`). The model is pi-ai's scripted faux provider, so the
numbers below measure the harness, not a model. `pnpm dev`, then `pnpm smoke` (`scripts/smoke.mjs`) runs every case.

Local `wrangler dev`, 2026-12-09:

| Case | Result |
|---|---|
| A message is durable (`submit` resolves) | 5 to 31 ms |
| "hi there" → one message | answered in about 330 ms |
| "fix the login redirect bug" → "On it." with `dork_create`; the round after the tool is `(pass)` | about 830 ms |
| A worker's report wakes the dork, which replies in two messages split by `---` | about 580 ms; the transcript holds a `dorks.crew_report` entry |
| A message sent mid-run with `whenBusy: "steer"` | joins after the tool round; both operations end `done` in one run |
| The object is killed (`ctx.abort()`) 2 s into an 18 s run | the run resumes from SQLite and its message shows once (21.5 s in all, about 4 s more than an uninterrupted run) |

Findings while building it:

- A faux (or any) assistant message with tool calls must carry `stopReason: "toolUse"`, or the run ends without running them.
- `dork_create` keys its write by Pi's `callId` and is `replay: "safe"`, so a rerun after a crash cannot start two workers. The chat needs no such key:
  it is read from the transcript, where the interrupted attempt is an aborted entry.
  The real `dork_create` needs the same idempotency on the cloud side (the crew tool would take the call id as its key).
- A Worker module may only export handlers and classes: exporting a plain constant broke `wrangler dev` at startup.
- Hibernation and alarm wake after a real eviction were not measured: local `workerd` does not evict on its own.

## Three tiers of tools

The brain picks by the size of the task, not by being a computer: a dork is not one always-on machine per dork (the Grok bot or OpenClaw
model). Its brain is cheap and always on; a sleeping box gets most of the benefit. `BRAIN_PROMPT` states the rule (answer from knowledge, then
lookups, then the box only for a shell or files, then `dork_create`), and the voice rules are unchanged: no narration next to a tool call,
one ack with `dork_create`, then `(pass)`.

| Tier | Tools | Where it runs | Cost shape |
|---|---|---|---|
| 1. Cheap, inside the brain | `web_fetch`, `web_search`, `browser`, `codemode` (`apps/cloud/src/runtime/brainTools.ts`) | The Durable Object, Workers AI, AI Gateway, Browser Run | Cents per call; no box wakes |
| 2. The dork's own box, on demand | Pi's `read`, `write`, `edit`, `bash` through an `ExecutionEnv` (`src/box.ts`) | The box, booted on first use, asleep after its idle time | A box wake, then box time |
| 3. Delegation | `dork_create` | A worker session with a repo and a review loop | A worker session |

**Tier 1.** `web_fetch` and `web_search` come from `agents/webfetch/pi` and `agents/websearch/pi` (the `AI` binding); `browser` from
`agents/browser/pi` (a `Browser` on the object's Lifecycle with `browserRun(env.BROWSER)`, plus `BROWSER`, `LOADER` and `@cloudflare/codemode`);
`codemode` is pi-durable's code mode over pi-codemode's `InlineCodemodeSandbox` (QuickJS in WebAssembly, `models: false` so scripts cannot call
models). Things to know:

- `BRAIN_WEB` picks the sources: `fake` (the default: fixed pages and results, free, no login) or `live` (the bindings). Under
  `wrangler dev --local` the `AI` binding is "not supported", so `live` needs `wrangler dev` without `--local` (a logged-in account) or a deployed
  Worker. The browser tool is installed in `live` only.
- A search is billed to the account's AI Gateway credits, and `web_search` is `replay: "safe"`: a search cut off by an eviction runs again, billed twice;
  completed results are stored and never rerun. `browser` is never rerun after a cut-off (its code may have clicked something).
- `web_fetch` wraps page text in `<untrusted_web_content>`, which the model sees; fetched pages and search results are still prompt-injection input.
- `codemode` runs inline, so a script that computes blocks the object (every other request to the dork waits). The way to deploy it is
  `RemoteCodemodeSandbox` against a `CodemodeSandboxDurableObject` Worker of its own (pi-codemode measured about 50 ms of delay against 10 s inline).
  Scripts can call every registered tool, `bash` and `dork_create` included, under those tools' own replay rules.
- Bundle: 1.96 MB to 2.73 MB of JavaScript, plus the 0.64 MB QuickJS module (`wrangler deploy --dry-run`, uncompressed).

**Tier 2.** `BoxExecutionEnv` implements Pi's `ExecutionEnv` over a `BoxClient`: `wake`, `exec`, `stat`, `list`, `read`, `write`, `mkdir`, `remove`, `rename`.
Every file or shell call wakes the box first (cheap when it is up), so a turn that uses no box tool never wakes it, and the brain does nothing to
put it to sleep: the box's own idle timer does. Pi's four coding tools use only `absolutePath`, `canonicalPath`, `joinPath`, `exists`, `fileInfo`,
`readTextFile`, `openBinaryReader`, `writeFile`, `exec` and `id` of the environment; the rest is implemented over the same client (`watch` is `not_supported`).
The spike's box is `FakeBox` (`src/fake-box.ts`): files in the object's SQLite, a shell of a dozen commands, a wake that pauses `BOX_WAKE_MS`, and an idle
timer of `BOX_IDLE_MS`. It models the shape (when the box wakes, that files outlive sleep), not the speed.

What the cloud wiring needs, from `apps/cloud` and `infra/bridge` as of 2026-12-10 (a `TODO` in `src/box.ts` too):

- **Wake.** `bridgeCall` (`runtime/files.ts`) refuses a sleeping box with 409 and never wakes one. The wake is a separate step: `dispatch` with an input
  that makes the machine `resume_box`, then wait for the bridge to connect. `runtime/lifecycle.ts` says a box create or resume takes about 10 s.
- **Files.** The bridge's `call` ops are `fs.roots`, `fs.tree`, `fs.read`, `fs.write` (with a sha), `fs.open` and `fs.changes`, which cover `read`, `write`,
  `list` and `stat`.
- **Shell.** No op runs a command. A new `exec` op (command, cwd, timeout, output streamed back as `events` records) is the one piece of bridge work that
  `bash`, `mkdir`, `remove` and `rename` wait on; it is also what makes the box's idle timer see the brain's activity.

**Tier 3** is `dork_create`, as before.

### Measured

Local `wrangler dev --local`, scripted model, fake sources and fake box, 2026-12-10. These measure the harness, not the network or a real box.

| Case | Result |
|---|---|
| "search for …": `web_search`, then `web_fetch`, then one answer | 1.5 to 1.7 s; no box wake |
| "fetch <url>" | 1.35 s |
| "compute 6 times 7": `codemode` in the inline sandbox | 0.4 to 0.6 s; the script itself 25 to 29 ms |
| First box tool (`write`, then `bash`), box asleep | 1.9 s, of which 0.8 s is the fake wake |
| Next box tool while the box is up | 0.3 to 0.4 s, no wake |
| After `BOX_IDLE_MS` (4 s here) | box asleep; the next box tool wakes it (wake 2), and the file written before is still there |

With a real model (`pnpm dev:real`, Haiku 5.5 on the subscription token, one run of seven turns, fake sources): it chose the tier correctly every time.
"What is the capital of France?" answered "Paris." with no tool (1.0 s). A lookup called `web_search` only, no box (2.2 s). "In your box, write a line to
note.txt and tell me how many lines it has" used `bash`, woke the box once and started no worker (3.5 s with the 0.8 s fake wake). The login bug went to one
worker with one ack, then `(pass)` (2.8 s). A first attempt asked it to search for the brain's own setup, and it declined to search ("about my internal
setup"), a prompt-level judgment rather than a defect. In the first run its `bash` attempt failed in the fake shell (I did not capture the command; `printf` and `<` redirects were
added after) and it wrote "Let me retry" next to the next call, a narrating message: the rule against narrating next to a call is followed most of the time,
not always.

### Open

- **Cost per call.** Not measured: no Cloudflare credentials in the build box. Needs a logged-in `wrangler dev` (or a staging Worker) and the account's AI
  Gateway log for `web_search` (by provider: `ceramic`, `exa`, `linkup`; the spike's live path says `exa`), Workers AI neurons for `toMarkdown` in `web_fetch`,
  and Browser Run's session and idle time (`keepAliveMs` defaults to 10 minutes and bills idle time).
- **Tier-2 wake time.** Not measured: the spike's wake is a pause. The cloud's number is about 10 s for a create or resume, per `lifecycle.ts`; time a real
  `resume_box` to bridge-connected, and a first file read after it. Ranged reads (`openBinaryReader` reads the whole file today) and output streaming also
  wait on the bridge.
- **The live path end to end.** `BRAIN_WEB=live` was run only far enough to see the four tools install and a fetch of an unresolvable host come back as an error the model
  can read.
- **Prompt hardening for tools.** Narration next to a tool call (above), and whether Haiku reaches for `browser` over `web_fetch` too early or at all.
- **The sandbox Worker.** Replace the inline sandbox with `RemoteCodemodeSandbox` before anything is deployed.

## Claude subscriptions

*Superseded (December 2026): a dork's brain now uses its member's own model credential, never a Claude plan token. See
[model-credentials.md](../model-credentials.md) and [dork-architecture-2026.md](dork-architecture-2026.md).*

Since 2026-06-15, Claude Pro and Max use from third-party harnesses (and `claude -p` and the Agent SDK) draws from a monthly Agent SDK credit, then
extra usage at API rates ([VentureBeat](https://venturebeat.com/ai/anthropic-reinstates-openclaw-and-third-party-agent-usage-on-claude-subscriptions-with-a-catch/),
Pi's provider docs). A brain on Pi with a person's Claude subscription is billed like any other programmatic use; ChatGPT plans are officially supported
from Pi. Check Anthropic's own terms before relying on this.

## Next steps

1. **A real model.** Done in the spike: `pnpm dev:real` takes an Anthropic credential from Doppler (`dorks/dev_live`, through
   `CLOUDFLARE_INCLUDE_PROCESS_ENV`, so it never lands in the checkout): `ANTHROPIC_API_KEY`, or the Claude subscription token
   `CLAUDE_CODE_OAUTH_TOKEN`, which pi-ai sends as Claude Code would and which draws on the plan's Agent SDK credit. The brain then
   runs on `BRAIN_MODEL` (default `claude-opus-5-5`) with `BRAIN_PROMPT`, the dork voice of `infra/bridge/src/guidance.ts` cut to chat
   and `dork_create`; without a credential it stays on the scripted model. `node scripts/smoke-real.mjs` (four turns) checks the shape
   of what it does. One run on the subscription token, 2026-12-10, all four passed:

   | Sent | The dork | Time |
   |---|---|---|
   | "hey, what can you do for me?" | one message, no worker: "I'm your coding colleague: I take on the code, repo, and computer tasks, hand them to a worker session, and bring you back the result. Send me what you're working on." | 1.4 s |
   | "the login page … redirects to /undefined …" | one worker with a self-contained brief (repo, bug, likely causes, a default, how to verify, what to report), and "On it. A worker is digging into the redirect logic in handlemotion/dorks now, and I'll tell you once the fix is verified." | 4.1 s |
   | A worker's report (PR #900, CI green) | "The /undefined redirect is fixed in PR #900. The redirect was reading a query param that wasn't there, and CI is green, so it's ready to merge." | 1.0 s |
   | "thanks!" | `(pass)`, nothing sent | 1.1 s |

   Haiku kept the voice and the delegation rules from the prompt alone. Its first answer is a little salesy, and the ack narrates
   what the worker is doing, which the voice rules forbid. A second run sent two acks for one delegation ("Got it, I'll get a worker on
   the login redirect bug." with the call, then "On it. A worker is tracing…" after the tool round): the prompt should say the round
   after \`dork_create\` is \`(pass)\`. All three are prompt work, not harness work.
2. **Plug the brain into crew.** Built in `apps/cloud` behind `PI_BRAIN` (off unless set: `1` or `*` for every org, or a comma
   list of org ids), in [`src/runtime/brain.ts`](../../apps/cloud/src/runtime/brain.ts):
   - A pi dork is a `runtime_sessions` row with provider `pi`, mode `nerd`, no repository. `POST /dorks` takes `provider: "pi"`
     when the flag is on; it needs the Claude token, not Boat.
   - Its brain is the `DorkBrain` Durable Object named by the session id (binding `DORK_BRAIN`), and it is the session's bridge:
     it reads the `commands` stream (`BridgeWriter`), hands each message or notify to Pi (`steer` for a message mid-run,
     `followUp` for a notify), acks it, and writes each finished reply to `events` as an `assistant_message` and the turn's end as
     `turn_complete`. The lifecycle hears `ready`, acks and `turn_idle` through `applyFrames`, the code the bridge's state
     route runs, so the machine, the queue, the preview, quiet `(pass)` turns and crew reports work unchanged.
   - Box jobs for a pi session start the brain instead of a sandbox (box id `pi:<session>`); pause is immediate; destroy forgets
     the object. Every command sent to the session pokes the brain (`sendCommands`).
   - `dork_create` starts a real worker through `crewOp`, once per Pi call id. A worker's report reaches the brain as the
     coordinator's usual notify; with #779 the worker owns its PRs, so their events never reach the brain.
   - Stop aborts Pi's run (`harness.abort()`): Pi drops the reply it was still writing, the turn ends `stopped` with no final message
     (as the box's bridge writes a stopped turn), and the next message starts a fresh run (the stopped turn is written before the next command is read). A worker's report waiting behind the run
     outlives the Stop (`onAbort: "keep"`) and runs ahead of that next message, as a box's bridge keeps unread messages.
   - The web app learns from `GET /api/settings` (`piAvailable`, from `PI_BRAIN`) whether the org offers Pi. Where it does, New dork
     asks for its brain (Claude Code or Pi); a pi dork shows as Pi, has no repository picker and no model menu, and its usage menu is
     the Claude subscription's.
   - `PI_BRAIN_MODEL`: an Anthropic model id (default `claude-opus-5-5`) on the org's `CLAUDE_CODE_OAUTH_TOKEN`, or `scripted`.
   - Checked end to end by `apps/cloud/scripts/pi-brain-e2e.mjs` (real Worker and s2, scripted model). It covers a first reply with
     no box, a quiet `(pass)` turn, a delegation that starts one worker, the worker's report, Stop on a slow scripted turn (it ends
     `stopped` with no reply, and the next message gets a fresh turn), and sleep then wake.
   - Not yet: the box (step 3); Pi in the composer's model menu and in the mobile app.
3. **Reach the box when the brain needs one** (rare: workers do the work). The seam is built: an `ExecutionEnv` over a `BoxClient`, with a fake box in the
   spike; see [Three tiers of tools](#three-tiers-of-tools) for what the cloud wiring still needs (a wake step, and an `exec` op in the bridge).
4. **A real eviction on Cloudflare.** Measured on 2026-12-10: `apps/pi-brain` deployed as its own Worker (`dorks-pi-brain`, not the
   production one), on the scripted model, driven by `node scripts/evict.mjs <url>` from a Dorks box. `GET /dorks/:id` returns the
   object's `instance` (an id and start time made when the object starts), so a new id means Cloudflare evicted it and started it again.

   | Case | First request | Instance | Turn answered |
   |---|---|---|---|
   | Warm, back to back | 68 to 86 ms | same | 275 to 287 ms |
   | After 30 s idle | 156 ms | new | 299 ms |
   | After 2 min idle | 206 ms | new | 273 ms |
   | After 5 min idle | 279 ms | new | 286 ms |
   | After 10 min idle | 188 ms | new | 285 ms |
   | Killed 2 s into an 18 s run | | new | resumed by the alarm, one message, 21.8 s in all (21.5 s locally) |

   An idle dork is evicted within 30 s and costs only its SQLite storage while it sleeps; waking it adds about 100 to 200 ms to the
   first request, and Pi reopens its storage within the same request, so a turn after a sleep answers as fast as a warm one. The
   alarm restarts a crashed run as it did locally. Duration billing for an idle day was not read from Cloudflare's analytics.

## What the cloud brain uses from Pi

The cloud brain (`apps/cloud/src/runtime/brain.ts`) on `@earendil-works/pi-durable` 1.8.0, as of 2026-12-10:

- **Durable runs**: resume after an eviction, `steer` for a message mid-run, `followUp` and `onAbort: "keep"` for a worker's report, `abort` for Stop,
  a model per member, one `codemode` tool, research subagents as task-owned conversations.
- **`onYield` (the voice check)**: `brainVoice.ts` runs the box Stop hook's check (`@dorks/shared` `voiceReason`: the texting budget and the AI
  tells) on each final answer of the root conversation. A failing answer goes back once as a user message in the same run
  (`{ kind: "continue" }`, which Pi appends in the same commit as the answer and takes only when no message is queued behind it); the brain never
  writes an answer that was sent back, so the user reads only the rewrite. A continuation starts Pi's turn count over, so the hook bounds itself:
  it never sends back a rewrite.
- **`onReport`**: Pi's own failures (a task crashes ended, a hook or tool that threw, a storage reset) go to Sentry through `sentryReport.ts`, a
  minimal envelope sender (no SDK), when the Worker has `SENTRY_DSN`.
- **Image input**: an image the member attaches (`![name](dorks-image:<id>)`, read by `@dorks/shared` `attachedImages`, as the box bridge reads it)
  reaches the model as a pi-ai image part. The brain fits each with pi-durable's `fitImage` on pi-images (WebAssembly,
  `images/pi-images/cloudflare`) before it submits the message, to 1568 px a side and a shared 1.5 MB of base64 per message: Pi keeps a message
  in one row of the object's SQLite, which holds at most 2 MB. What was converted or resized is noted in the text, as Pi's own tools note it.
- **Turn budget and compaction** (`brainBudget.ts`): a run takes at most 40 tool rounds (`maxTurns`, was 8; a dork made before is set to it
  before its next run). The round that reaches the limit would end the run with no answer (`turn_limit`), so a `beforeRequest` hook adds a
  note to the request before it, for that request only, telling the model to answer with what it has. Compaction starts in the background 40k
  tokens before the blocking threshold (the window less 20k reserved) and keeps the newest 40k tokens verbatim. `afterFailedRun: "continue"`
  runs the messages queued behind a failed run at once, instead of when the next message arrives.
- **`usage()`**: at each turn's end the brain reads Pi's session total (every conversation, subagents included), keeps the turn's share in its
  `turn_usage` table and logs it (`brain: turn usage`).

### Not used: signals and sleep

Checked against the pi-durable 1.8.0 README ("Signals", "Tools that park", "Gates before a tool runs", "Sleeping and Waking Up") and
`agents` 0.35.1 `docs/harnesses/pi.md` ("Tools that wait"). Both work as documented. Neither fits the brain cleanly today:

- **Signals for ask_user, cards and approvals.** A tool (or a `beforeTool` gate) that parks on a signal keeps its run open until the answer
  comes: `pending()` lists the operation as running and `busy()` is true. In a chat that means the turn never ends (no `turn_complete`, the
  dork shows as working), and a message the owner sends meanwhile is a steer that Pi places only after the parked round, so it waits behind
  the card; Stop would abort the question with the run. The box dorks' cards work the other way: the card is shown, the turn ends, and the
  answer comes back as the next message (`inputs.ts`, `chatCards.ts`), which the brain already reads like any message. A Pi `ask_user` or
  `card_show` should follow that model: a tool that writes the card and returns, not one that parks. Signals would fit work that holds no
  chat turn, such as a background task waiting on a webhook; the brain has none yet.
- **Sleep for reminders.** A task can sleep until a time (`runtime.sleepUntil`), and `PiHarness`'s lifecycle job wakes the object for it.
  But a reminder has to start a turn, and the brain's turns start from the session's `commands` stream: that is what acks a message, moves
  the lifecycle to working, and writes `turn_complete` (`take`, `settle`). A sleeping Pi task would start a run beside that path. The cloud
  already has routines (`src/automations/jobTools.ts`, the box's `job_create`): a reminder there is a command at a time, which reaches the
  brain like any message, shows the owner a card to approve, and is the same for every runtime. A Pi dork's reminders should be a routine
  tool in `brainTools.ts`, not a Pi sleep.

## Sources

- Pi README and extension docs: `@earendil-works/pi-coding-agent` 0.83 on unpkg; [flaviocopes.com/pi](https://flaviocopes.com/pi/)
- [Pi Durable README](https://github.com/earendil-works/pi/tree/main/packages/durable)
- `agents` 0.35.1: `docs/harnesses/pi.md` and `dist/harness/pi/index.d.ts`; [Cloudflare changelog, 2026-10-02](https://developers.cloudflare.com/changelog/post/2026-10-02-pi-harness/)
- [Vercel: running agent harnesses durably](https://vercel.com/docs/agent-harnesses), [Pi on Vercel](https://vercel.com/docs/agent-harnesses/pi)
