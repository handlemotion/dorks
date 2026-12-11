# Why Dorks burns through Claude and Antigravity usage limits

Research and measurements from December 2026. The question: why do people running dorks and workers use up their Claude subscription and Antigravity weekly limits so fast, and what can Dorks do about it?

## How the limits count

### Claude subscriptions (Pro, Max, Ultra)

- Pro and Max have a five-hour session limit and a weekly limit. Ultra has only a weekly limit. Max and Ultra also have a separate weekly limit for Fable. Claude, Claude Code and IDE use share the same limits ([S2]).
- The help center says how many messages you get depends on message length, conversation length, tool use, model and effort level ([S5]). Claude Code bills by API tokens ([S1]). Anthropic does not publish how tokens turn into a share of a plan.
- Cached tokens "count less against your limits than new content". After a long break, "your first message counts that content in full again" ([S5]). API prices for Opus 5.5 and Sonnet 5.5 are a cache read at 0.05x input, a 5-minute cache write at 1.25x, a 1-hour write at 2x, and output at 5x input ([S9]). Below, "weighted" means tokens weighted by those API ratios. It is the best published proxy for plan usage, and we do not know that plans use the same ratios.
- On a subscription the main conversation gets a 1-hour cache TTL. Subagents, compaction and titles get 5 minutes ([S6]).
- The cache is an exact prefix match. A change anywhere in the prefix recomputes everything after it. Model switches, fast mode toggles, MCP servers added while tool search is off, and compaction all break it. On Opus 5.5, Sonnet 5.5 and Haiku 5.5, changing effort does not ([S6]).
- Thinking is billed as output, and on the 5.5 models it cannot be turned off. Opus 5.5, Sonnet 5.5 and Haiku 5.5 default to `medium` effort ([S1], [S8]).
- Opus 5.5 runs with a 1M context window by default and auto-compacts near 367K tokens ([S8]). `/compact` is itself a large request; `/clear` costs nothing ([S1]).
- Background usage in Claude Code: scheduled tasks, background command and goal check-ins, cross-session messages, prompt suggestions and idle compaction can all send the whole context while you are away ([S1]).
- MCP tools are deferred by default (tool search), so only their names and the servers' instructions sit in context ([S1], [S13]).

### Antigravity

- Free and Google AI Plus get a quota refreshed weekly, with Gemini 4 Hydrogen only. Google AI Pro gets "a high, generous quota, refreshed every five hours until the weekly limit is reached", and Ultra the highest ([S16]). Google publishes no numbers.
- Quota is per model group. Gemini models share one weekly and one five-hour limit, and Claude and GPT models in Antigravity share another ([S20]).
- Usage "correlates with the amount of work done by the agent"; larger prompts use more ([S16], [S19]). Thinking levels run from Low to Extra; Google does not say what each costs.

## What a Dorks worker sends

Measured on this box with Claude Code 2.1.341, Opus 5.5, `--effort high`, from this worker's own transcript and from `infra/bridge/scripts/usage-bench.mjs`. The bench runs Claude Code with the bridge's exact flags against a local stand-in for the Messages API that plays a scripted coding task and keeps an exact-prefix cache like the real API.

A new worker's first request is about 30.6k tokens: 15.3k read from the cache Anthropic shares across sessions (Claude Code's own prompt and tools) and 15.4k written for this session. What fills it, in characters:

| Part | Chars | ~Tokens | Who controls it |
| - | -: | -: | - |
| Claude Code's system prompt and tool schemas (one MCP server, context7, loads its 2 tools up front: 5.6k chars) | ~52k | ~13k | Claude Code, the owner's MCP servers |
| Skill listing: the owner's 68 skills from Customize | 22.0k | 5.5k | Owner (Dorks syncs them into every worker) |
| Deferred tool names (every MCP server) | 10.0k | 2.5k | Owner's servers, Dorks' 45 tools |
| Dorks' standing guidance (`--append-system-prompt`) | 8.4k | 2.1k | Dorks |
| MCP server instructions (dorks: 3.9k) | 10.0k | 2.5k | Dorks and the owner's servers |
| SessionStart context (subscribed PRs, how autonomy works) | 5.8k | 1.5k | Dorks |

Dorks' own text is about 4.6k tokens, 15% of the prefix. The owner's skills and MCP servers are about 11k, 35%.

This worker (the audit itself, 331 API calls on Opus 5.5 high) read 20.9M tokens from cache, wrote 319k and produced 91k output. Its cache hit rate was 98.5%. Weighted, cache reads were 49% of its usage, cache writes 30% and output 21%. The prefix stays stable from turn to turn: the guidance, hooks and MCP set do not change between calls, and SessionStart text is appended, never inserted.

## Causes, ranked

Shares are estimates for a heavy crew (a coordinator and a few workers on Opus) unless marked measured. Turn usage is now recorded per turn (below), so these can be replaced with real numbers from production.

1. **Every dork and worker runs Opus 5.5 at high effort.** Claude Code's own default for Opus 5.5 is `medium`. Output and thinking were 21% of this worker's weighted usage (measured), and higher effort mostly grows that part. Opus also costs about twice what Sonnet 5.5 does per token. Estimated share: 25 to 40% of what could be saved.
2. **Long-lived contexts re-read on every call.** Each tool call re-sends the whole conversation. On Opus 5.5's 1M window, Claude Code compacts only near 360k tokens, so one call late in a long session costs as much as 18k fresh input tokens. Cache reads were 49% of this worker's weighted usage (measured). Workers that stay open across PR events, and coordinators that collect every report, grow without a break. Estimated share: 25 to 35%.
3. **Wakes after the cache expired.** A wake more than an hour after the last call (CI, a review, a merge, a deploy, a crew report) writes the whole context again at 2x. For a 150k context that is 300k weighted tokens, 40 times a warm read. The effect compounds in a crew: a PR event wakes the worker cold, and the worker's report then wakes its coordinator cold. Estimated share: 10 to 25%, depending on how long PRs wait.
4. **New content written to the cache: tool output.** Writes were 30% of this worker's usage (measured). Each file read, test log, `gh` output or screenshot is written once at 2x, then read on every later call. Bash output is capped at 30,000 characters; MCP output warns at 10k tokens.
5. **The per-session prefix.** About 15k tokens written once per session, then read on every call (above). Small per call, but every new worker, subagent and cold wake pays it. Estimated share: 3 to 5%.
6. **Stop-hook bounce-backs.** The Stop gate (verify, screenshots, unpushed work, a coordinator's brevity, tells, asks, PR facts and grounding checks) blocks at most once per stop, since Claude Code never blocks twice in a row. The continuation is one more call on a warm cache, about 5k to 10k weighted tokens for a 100k context. Estimated share: under 5%. The side checks (the verify judge, grounding, condensing) run on Haiku.
7. **Antigravity's side turns ran on the dork's own model.** Naming a dork and condensing long answers ran `agy -p` with the dork's model, so a dork on Gemini 4 Neon High, or on Claude Opus inside Antigravity, spent that model's quota on them. Fixed (below).
8. **Subagents.** Each subagent starts its own cache on the 5-minute TTL and inherits the main model unless set otherwise. This worker's research subagent used 139k tokens.

Not causes: idle workers. A bridge-run Claude Code session sends nothing while idle (no polling, no prompt suggestions in `-p` mode). Claude Code may run idle compaction once on a long conversation within the hour TTL; that makes the next cold wake cheaper, so leave it on.

## What we measured that did not help

Capping the auto-compact window at 200k (`CLAUDE_CODE_AUTO_COMPACT_WINDOW=200000`), on the bench task (70 files of 24 KB, 75 calls):

| | Compactions | Peak context | Tokens sent | Cache hit | Weighted |
| - | -: | -: | -: | -: | -: |
| Default (compacts near 361k) | 1 | 361k | 12.5M | 95.8% | 1.65M |
| 200k window | 3 | 160k | 7.1M | 90.4% | 1.67M |

It cuts tokens sent by 43% but leaves weighted usage flat, because Opus 5.5 cache reads are cheap and each compaction writes a fresh context. It also loses detail. Not shipped. It would pay on a model whose cache reads cost 0.1x, or if plans count cache reads more heavily than the API does.

## Shipped

- **Turn usage recorded and shown.** The bridge reads Claude Code's per-model totals at each turn's end (subagents and side calls included) and puts the turn's share on `turn_complete.usage`. Pi dorks add theirs from the brain's usage ledger. The chat shows "Worked for 3m · 449k tokens", with new, cached and output tokens and the API-price equivalent on hover. A worker's report to its coordinator says what its turn used. Until now the bridge dropped this data, so nobody could see which worker spent what.
- **Antigravity side turns on the lightest model.** Titles and condensed answers run on the account's Hydrogen (or Flash-class) model at its lowest thinking level, and fall back to the dork's model only when the account lists none.
- **A benchmark**: `node infra/bridge/scripts/usage-bench.mjs [--env K=V] [--reads n] [--kb n]`. It uses no model and no usage.

## Shipped later

- **Medium effort by default.** The default model guide and the effort lists now put medium first for Opus, Fable, Sol, Astra and Neon, and say high is for a hard or vague task. Claude Code's own default for these models is medium. A guide the owner wrote keeps its own efforts.
- **Subagents on Sonnet under an Opus or Fable worker.** Claude Code docs: the built-in Explore agent runs on Opus on a subscription, and `CLAUDE_CODE_SUBAGENT_MODEL` alone does not change Explore or Plan, so the bridge sets it with `CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1`. Sonnet costs about half of Opus per token. An owner's own value wins.
- **Checked, not changed.** Image blocks: the API resizes anything over about 1568 px on the long edge, so an image costs at most about 1.6k tokens however large the PNG; downscaling first would save upload bytes, not tokens. Stop-hook bounce-backs stay under 5% (one extra warm call at most).

- **Stop-hook bounces are logged.** Each block appends `{at, kinds, chars}` to `stop-blocks.jsonl` in the bridge's state dir (`~/.dorks-bridge`). Count them per kind with `jq -r '.kinds[]' stop-blocks.jsonl | sort | uniq -c`; each one is one more model call on the whole context, so multiply by the worker's context size and the 0.05x cache-read weight. The log answers which gate to make cheaper first; it was not possible to say before.
- **Already so, no change needed.** Codex's and Antigravity's side calls (titles, condensing, the verify judge, grounding) run on the account's lightest model at its lowest effort (#933 and Codex's `lightCodexModel`). Boxes pause after 5 idle minutes (`DEFAULT_SLEEP_MS`), and an idle bridge sends no model calls. The prompt prefix has no per-turn text (no dates or ids in the guidance, MCP instructions or SessionStart notes).

- **Search subagents on Haiku, editing ones on Sonnet.** The bridge passes `--agents` with Explore (read-only tools) on Haiku and Plan on Sonnet, and `CLAUDE_CODE_SUBAGENT_MODEL=sonnet` for the rest (general-purpose edits) under an Opus or Fable main model. This replaces the first version's `_FORCE`, which put Explore on Sonnet. Haiku 5.5 costs about a fifth of Opus per token (Sonnet about half); this worker's research subagent read 139k tokens, which is the case it targets. Claude Code 2.1.341 starts with the flag and lists both agents; the model resolution order is from its docs.

## Proposed next

For the model roster (owned by the roster worker; not changed here):

| Role | Model | Effort | Why |
| - | - | - | - |
| Coordinator (nerd) | Sonnet 5.5 | medium | It routes, reads reports and writes short texts. Its context is long-lived, so every wake re-reads it |
| Worker, routine task (fix a test, small change, CI fix) | Sonnet 5.5 or Opus 5.5 | medium | Claude Code's own default effort. Most tool calls need little thinking |
| Worker, hard or vague task (design, a hard bug) | Opus 5.5 | high | Where the extra thinking pays |
| Subagents (`CLAUDE_CODE_SUBAGENT_MODEL`) | Haiku 5.5 or Sonnet 5.5 | default | Search and summary work |
| Side checks (title, verify judge, condense, grounding) | Haiku 5.5, Gemini Hydrogen low, Codex's light model | lowest | Already so |

Behaviour changes worth doing next, once turn usage from production confirms the ranking:

1. **A new worker for independent work.** Start a new worker for independent or large work instead of sending it to a worker that has run long, so contexts start at 30k instead of hundreds of thousands. Small asks about the same area share a worker: every worker pays its own 30k start, PR and CI (`DORK_CREW` in packages/shared dorkVoice.ts).
2. **Quieter crew reports.** Skip waking the coordinator for a worker turn that a PR event started and that changed nothing (no commit, no PR state change), or fold such reports into the next real one. This breaks the double cold wake in cause 3.
3. **Retire finished workers sooner.** Workers marked done should not be woken by later PR events; archive them once their PRs merge and deploy.
4. **Smaller tool output.** Point workers at `--bail`, `tail` and narrow reads in the standing guidance, and cap the dorks MCP tools that can return large output (logs, transcripts) at a few thousand tokens.
5. **Trim the skill listing.** Setting `skillListingMaxDescChars` to 300 in the bridge's settings would cut the 68-skill listing by about 6.8k characters (31%), at some risk to how well skills trigger. It is the owner's skill set, so it should be an option.

## Sources

- [S1] https://code.claude.com/docs/en/costs
- [S2] https://support.claude.com/en/articles/11145838-using-claude-code-with-your-pro-or-max-plan
- [S5] https://support.claude.com/en/articles/9797557-usage-limit-best-practices
- [S6] https://code.claude.com/docs/en/prompt-caching
- [S8] https://code.claude.com/docs/en/model-config
- [S9] https://platform.claude.com/docs/en/about-claude/pricing
- [S13] https://code.claude.com/docs/en/mcp
- [S16] https://antigravity.google/docs/plans
- [S19] https://antigravity.google/docs/learn/context-and-tokens
- [S20] https://antigravity.google/docs/cli/commands/usage
- https://code.claude.com/docs/en/env-vars and https://code.claude.com/docs/en/settings-reference for `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, `idleCompaction` and `skillListingMaxDescChars`
