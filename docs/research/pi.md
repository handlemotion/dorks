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

## Claude subscriptions

Since 2026-06-15, Claude Pro and Max use from third-party harnesses (and `claude -p` and the Agent SDK) draws from a monthly Agent SDK credit, then
extra usage at API rates ([VentureBeat](https://venturebeat.com/ai/anthropic-reinstates-openclaw-and-third-party-agent-usage-on-claude-subscriptions-with-a-catch/),
Pi's provider docs). A brain on Pi with a person's Claude subscription is billed like any other programmatic use; ChatGPT plans are officially supported
from Pi. Check Anthropic's own terms before relying on this.

## Next steps

1. **A real model.** Done in the spike: `pnpm dev:real` takes an Anthropic credential from Doppler (`dorks/dev_live`, through
   `CLOUDFLARE_INCLUDE_PROCESS_ENV`, so it never lands in the checkout): `ANTHROPIC_API_KEY`, or the Claude subscription token
   `CLAUDE_CODE_OAUTH_TOKEN`, which pi-ai sends as Claude Code would and which draws on the plan's Agent SDK credit. The brain then
   runs on `BRAIN_MODEL` (default `claude-haiku-5-5`) with `BRAIN_PROMPT`, the dork voice of `infra/bridge/src/guidance.ts` cut to chat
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
2. **Plug the brain into crew** (a design, not built; it touches what the always-on rail work is changing):
   - A dork stays a `runtime_sessions` row (mode `nerd`, location `cloud`) with a new engine, `pi`: no box, and its turns run in a
     `DorkBrain` Durable Object named by the session id, bound in `apps/cloud`'s wrangler config.
   - The owner's message goes to the object (`submit`, `whenBusy: "steer"` while it runs) instead of a box's bridge.
   - `dork_create` calls `crewOp(env, nerdRow, {tool: "dork_create", args})` with Pi's call id as an idempotency key, so a rerun after a
     crash finds the worker it already started (`create` needs to accept and store that key).
   - `reportOne` hands a worker's report to the object (`submit` with entry kind `dorks.crew_report`, `onAbort: "keep"`) when the nerd's
     engine is `pi`, instead of `notify` to a box.
   - The object writes each finished assistant entry to the session's events as an `assistant_message`, so the thread renders it as it
     renders a box's turn today (`splitMessage`, `SILENT_REPLY`).
3. **Reach the box when the brain needs one** (rare: workers do the work). An `ExecutionEnv` whose `exec` and file calls go to the
   dork's box through the bridge's ops, starting the box on first use; Pi's built-in file and shell tools then work unchanged.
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

## Sources

- Pi README and extension docs: `@earendil-works/pi-coding-agent` 0.83 on unpkg; [flaviocopes.com/pi](https://flaviocopes.com/pi/)
- [Pi Durable README](https://github.com/earendil-works/pi/tree/main/packages/durable)
- `agents` 0.35.1: `docs/harnesses/pi.md` and `dist/harness/pi/index.d.ts`; [Cloudflare changelog, 2026-10-02](https://developers.cloudflare.com/changelog/post/2026-10-02-pi-harness/)
- [Vercel: running agent harnesses durably](https://vercel.com/docs/agent-harnesses), [Pi on Vercel](https://vercel.com/docs/agent-harnesses/pi)
