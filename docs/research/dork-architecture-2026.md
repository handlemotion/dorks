# Dork architecture, December 2026: the brain, texting patterns, and what to refactor

Research for three questions from the owner. Read on 2026-12-10. It builds on [pi.md](pi.md) (Pi Durable as the brain) and
[always-on-agents.md](always-on-agents.md) (dusk bot; short notes on Grok Bot, hark and Ramp Glass) and does not repeat them.
Sources are primary (docs, terms, help centres, changelogs) unless a row says otherwise. Each terms page is given with its own date,
or "undated" when it has none. Two prompt sources are leaks, not first-party, and are marked *(leak)*.

## Summary

1. **Keep Pi Durable in the Durable Object.** No surveyed runtime is both more durable and cheaper while idle. Cloudflare's docs say
   "Most people building new agents should start with the Pi harness" ([Harnesses](https://developers.cloudflare.com/agents/harnesses/)).
   The runtime isn't the problem. The model sign-in is.
2. **Today's brain sign-in breaks Anthropic's terms.** `brain.ts` runs Pi on the org's `CLAUDE_CODE_OAUTH_TOKEN`. Anthropic: "Anthropic
   does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro,
   Max, or Ultra plan credentials on behalf of their users. Moreover, developers may not collect, store, or intermediate Claude.ai
   credentials or session tokens" ([Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), undated, read
   2026-12-10). The only sanctioned use of a Claude *subscription* is the user signing in to the **unmodified Claude Code binary**.
3. **Per-user billing that the providers allow:** Claude via the user's own API key. Max and Ultra plans include $100 and $200 a month
   of API credits that cover the API, Managed Agents and the Agent SDK
   ([API credits for subscribers](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers)). ChatGPT via
   **Sign in with ChatGPT**, which needs OpenAI's approval for a hosted app. Gemini and Grok via API keys. **OpenRouter OAuth** as the
   one-tap fallback for any model.
4. **The texting apps are terser than hark.** Defaults are one or two sentences in one bubble. Proactivity comes from one primary
   agent only, and routines are suggested, not created. Approvals are Allow once / Always allow / Deny cards, and the ones raised by
   background work expire. Memory can be edited by asking in chat.
5. **The first refactors** are the brain's sign-in, then the voice and bubble cap, then bringing the cloud brain's tools up to the
   box coordinator's, memory, and push notifications ([list](#3-what-to-refactor-outside-the-crew-system)).

## 1. The brain: runtimes and per-user subscriptions

### Can a hosted brain bill the end user's own plan?

| Provider and path | Allowed for Dorks' hosted brain? | Source |
|---|---|---|
| Claude Pro/Max/Ultra OAuth token in our harness (**today**) | **No**: the "route requests through … plan credentials" and "collect, store, or intermediate" sentences above. Enforcement is "without prior notice". | [Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) (undated) |
| Unmodified Claude Code binary that a platform hosts, with the user signed in | **Yes, under conditions**: Commercial Terms apply, no built-in auth method may be removed, and "Each end user must authenticate with their own Anthropic API key, Claude subscription plan credentials…". The platform "may not pay for, resell, or intermediate" usage. | same page |
| The user's own Claude API key | **Yes**, provided usage "is billed to the key owner … and is not resold or intermediated". Max $100/mo and Ultra $200/mo of credits cover the API, Managed Agents and the Agent SDK. Claude Code isn't covered, and Free, Pro and Enterprise get no credits. | same; [API credits](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers) |
| Claude Platform OAuth "Linked billing" (beta) | Yes, for Console orgs that pay Anthropic. It excludes subscription-only orgs, and plan credits can't pay for it. | [Linked billing](https://platform.claude.com/docs/en/manage-claude/oauth-apps/linked-billing) (undated) |
| Sign in with ChatGPT (plan usage) | **Only with approval for a hosted app.** The terms require: "Requests must originate from the user's local runtime or a remote runtime only that user controls"; stored tokens "must be local and under the user's control"; "express consent before background use"; and "Users must be able to use their ChatGPT plan through SIWC without paying you". | [SIWC Terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) (effective 2026-11-04); [SIWC docs](https://developers.openai.com/siwc) |
| Codex app-server ChatGPT login (**today's Codex workers**) | **No**: "App-server authentication has never been permitted for commercial or hosted services. We launched Sign in with ChatGPT to support these use cases." | [Codex App Server](https://learn.chatgpt.com/docs/app-server) (undated) |
| Gemini CLI OAuth reused elsewhere | **No**: reuse is "a direct violation of our applicable terms". The Ultra plan-in-other-apps pilot is limited to apps on Google's list and ends 2027-01-09. AI Pro and Ultra include $10 to $100 a month of developer credit for an API key. | [Gemini CLI FAQ](https://geminicli.com/docs/resources/faq/) (2026-04-10); [pilot](https://aistudio.google.com/docs/google-ai-plan-in-other-apps); [benefits](https://developers.google.com/profile/help/benefits) |
| SuperGrok OAuth | Unverified; assume no. Grok Build OAuth apps are "available to select partners". Use an xAI API key. | [Grok Build OAuth](https://docs.grok.com/build/agents-window/security/oauth-applications) (undated) |
| OpenRouter OAuth (PKCE) | **Yes**: requests "are billed to their own OpenRouter credits". | [OpenRouter OAuth](https://openrouter.ai/docs/guides/overview/auth/oauth) |

### Runtimes compared

Tier 1 = web, browser and code inside the brain. Tier 2 = the user's box through an execution env. Tier 3 = starting workers.

| Runtime | Durability, wake | Per-user plan when we host it | Tiers | Cost | Migration from Pi-in-DO |
|---|---|---|---|---|---|
| **Pi Durable + `PiHarness` (today)** | Commit log in DO SQLite, alarm wake, steer/followUp ([pi.md](pi.md)). Experimental. | Model-agnostic: API key, OpenRouter, SIWC once approved. Not Claude plan tokens. | 1–3 built | DO time + the user's tokens | none |
| Cloudflare Think | Fibers, `schedule()`. Cloudflare rates its durability below Pi's ("Continues from saved output"). | Any AI SDK provider, the same as Pi | 1 and 3 built in, 2 ours | same | Medium. No gain, and steer/followUp is lost ([Think](https://developers.cloudflare.com/agents/harnesses/think/)) |
| Cloudflare ContainerHarness (Claude Code / Codex) | The DO reattaches. The container stops after 5 idle minutes. | **The only legitimate Claude-*subscription* brain** (unmodified binary). Codex's ChatGPT login: no. | the CLI's own | A container per active dork | Large, and it undoes the brain/box split ([Claude Code harness](https://developers.cloudflare.com/agents/harnesses/claude-code/)) |
| Claude Managed Agents (beta) | Server sessions, webhooks, scheduled deployments | API key only. Max/Ultra credits cover it. | Built-in sandbox. A self-hosted sandbox could be the box. | Tokens + $0.08 per running session-hour | Large, Claude only, and state moves to Anthropic ([overview](https://platform.claude.com/docs/en/managed-agents/overview)) |
| Claude Code cloud scheduled tasks | Cron, API `/fire` with a per-task token, GitHub | Yes, on the user's plan, when the user creates the task | Tier 3 only | Subscription | A worker add-on, not a brain ([Routines](https://code.claude.com/docs/en/routines)) |
| OpenAI Agents SDK (+ Temporal) | Sessions. Durability comes from Temporal. | API key; SIWC with approval | ours | Temporal + tokens | Large ([Temporal integration](https://docs.temporal.io/develop/python/integrations/openai-agents)) |
| Vercel WorkflowAgent / eve | Durable steps, sleep, hooks | AI Gateway BYOK | Vercel Sandbox | Usage | Large: leaves Cloudflare ([Workflows](https://vercel.com/docs/workflows)) |
| Inngest / Restate | Checkpointed steps, `waitForEvent` | BYOK | ours | Service + tokens | Large, no gain ([Inngest](https://www.inngest.com/docs/durable-execution/durable-agents)) |
| Letta | Stateful agents, memory, cron, sleep-time "dreaming" | Hosted uses Letta credits. A coding plan works only on the user's own install. | Cloud sandboxes | Seat + credits | Large: a product, not a library ([docs](https://docs.letta.com/concepts/stateful-agents)) |
| OpenClaw / Hermes Agent | Self-hosted, one per machine | Plan OAuth works because the *user* runs it. Hermes is an approved SIWC partner. A hosted copy gets none of that. | full local | The user's machine | Not a fit, but good references ([Hermes providers](https://hermes-agent.nousresearch.com/docs/integrations/providers)) |

### Recommendation

Keep Pi Durable in the DO and change **whose credential the model call uses**:

1. Remove `CLAUDE_CODE_OAUTH_TOKEN` from the brain. Each user connects a model credential for their dorks. **Claude**: their own API
   key now (Max and Ultra credits make it free up to the plan's amount), Linked billing later. **ChatGPT**: apply now for SIWC hosted
   plan usage; Pi is already a listed SIWC client. **Gemini and Grok**: API keys. **OpenRouter** OAuth for everything else.
2. Subscription-backed *work* stays in tier 3: the unmodified Claude Code binary in the user's box, signed in through Anthropic's own
   flow. Ask Anthropic sales, as the legal page invites, whether Dorks storing a `setup-token` and a team sharing one token
   (`agentAccounts.ts`, "shared") count as "store or intermediate". Codex workers need SIWC to stay hosted.

**Trade-offs.** API-key onboarding is a step more than "Sign in with Claude", and Pro users have no plan credits, so they pay API
rates. SIWC is the best ChatGPT experience, but it depends on OpenAI's approval and a no-charge clause for plan usage.
ContainerHarness is the only way to keep a Claude *subscription* brain, at the cost of a container per active dork and the
brain/box split. Managed Agents is a sound Claude-only choice that gives up multi-provider brains and our own state.

**Also:** pi.md's "Claude subscriptions" section is out of date. Plan API credits (Max and Ultra, above) are now the way a Claude
plan pays for Agent SDK and API use
([Help Center 15036540](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan), 2026-10-30).

**Open:** whether pi-ai's providers cover Gemini, xAI, OpenRouter and SIWC Responses tokens on Workers (not checked against its source).

## 2. Patterns from texting-style agent apps

Products: Grok Bot ([docs](https://docs.grok.com/grok-bot/bots), updated 2026-12-08), Poke, hark, Tomo, Sesame, Martin, Boardy,
ChatGPT (Memory, Pulse, tasks), Claude memory, Meta AI. Leaked prompts: Poke (2025-09-15,
[collection](https://github.com/EliFuzz/awesome-system-prompts/tree/main/leaks/poke)). A "Grok Bot" prompt of **unverified origin**
([collection](https://github.com/asgeirtj/system_prompts_leaks/blob/main/xAI/grok-bot/grok-bot.md)): it mentions cursor.com, and xAI's
[grok-prompts](https://github.com/xai-org/grok-prompts) repo has no Grok Bot prompt.

| Topic | What leaders do | Source |
|---|---|---|
| **Memory** | Saved on the fly, without asking, as topics. A background pass merges duplicates and moves stale lines under "History"; "it adds no new facts". Edited by asking in chat ("what do you remember", "forget that"), plus a settings page (Claude, ChatGPT). Per agent, with a few shared owner facts (name, time zone). Secrets go in a vault, never in memory. Sensitive topics off by default. Import from another assistant by copy-paste prompt. | [Grok Bot bots](https://docs.grok.com/grok-bot/bots); [Claude memory](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context); [Claude import](https://support.claude.com/en/articles/12123587-import-and-export-your-memory-from-claude) |
| **Proactivity** | Only the **primary** agent reaches out. It "never sets up a routine on its own; it suggests one", as a Suggested routine card (Add / Dismiss). Routines pause after a long owner silence. Caps of 50 per bot and at least 5 minutes between runs. Pulse runs once a day. Poke nudges you to retire automations nobody acts on. Meta: one follow-up, none if it is ignored *(press)*. **No product documents quiet hours.** | [Grok initiative](https://docs.grok.com/grok-bot/initiative); [routine triggers](https://docs.grok.com/grok-bot/routine-triggers); [Pulse](https://openai.com/index/introducing-chatgpt-pulse/); [Poke release notes](https://poke.com/docs/release-notes); [TechCrunch](https://techcrunch.com/2025/07/03/meta-has-found-another-way-to-keep-you-engaged-chatbots-that-message-you-first/) |
| **One chat per contact** | One chat per agent, with work folded in. A reply-thread only "when feedback applies to one result or one approval request" (Grok Bot). Topic threads are opt-in (hark Projects). Group chats of 2 to 6 bots get no approvals or secrets. | [Grok chat](https://docs.grok.com/grok-bot/chat-and-collaboration); [hark](https://hark.com/using-hark) |
| **Length and voice** | Tighter than hark. "Most replies are one or two sentences, and two short paragraphs is already long"; separate beats go as separate short sends, and one answer is never split into fragments *(leak, unverified)*. Match the user's length: a few words in, never several sentences back. No emoji unless the user used one first. No "let me know if…" *(Poke leak)*. Background wakes with nothing new send nothing. | prompts above |
| **Confirmations** | Auto review lets most actions run. Send, publish, buy, delete, permissions and production ask first. The card is **Allow once / Always allow** (saved as a plain-words rule) **/ Deny**. Cards raised by background work "expire after 30 minutes", and chat cards wait. "Text from somewhere else, such as an email or a web page, doesn't count as your request." Mail starts as a draft card. A reaction never carries a safety-critical decision. Poke counts a thumbs-up as yes *(leak)*. | [Grok approvals](https://docs.grok.com/grok-bot/approvals-security-and-privacy) |
| **Cards, one tap** | Cards are solutions, not alerts: hark's Action Buttons ("Pay", "Cancel") and Panels. Grok Bot: draft, order (total on the pay button), suggested routine, connect-app, a Secure Form the model never sees, and a question widget that ends the turn. Apple Messages for Business requires quick replies, list pickers, Apple Pay and inline sign-in. | [hark](https://hark.com/using-hark); [Grok chat](https://docs.grok.com/grok-bot/chat-and-collaboration); [Apple MSP](https://register.apple.com/resources/messages/msp-rest-api/) |
| **Identity and billing** | Phone number first, with account merge when a number already belongs to someone (Poke, Tomo). A usage pool plus credits and auto top-up up to a ceiling you set (hark, Grok Bot). Ask the agent about your usage and **upgrade in chat** (Grok Bot, Poke). **None accepts an OpenAI or Anthropic subscription.** Grok Bot links only xAI's own plans. WhatsApp's business terms (2026-03-06) bar general-purpose AI assistants outside the EEA and Brazil. | [Poke FAQ](https://poke.com/faq); [Grok FAQ](https://docs.grok.com/grok-bot/faq); [WhatsApp terms](https://www.whatsapp.com/legal/business-solution-terms/) |

**Adopt:** one bubble of one or two sentences by default, a second only for a separate beat, three at most. Match the owner's
length. One primary dork may speak first; the others speak when spoken to or when their own routine fires. Suggest routines,
don't create them. Pause routines after silence. Offer quiet hours, which nobody else has yet. Approval cards with Allow once /
Always allow / Deny, and background-raised cards expire. Memory saved on the fly, tidied nightly without adding facts, editable in
chat. Secrets only in the vault.

## 3. What to refactor (outside the crew system)

Effort: S under a day, M a few days, L a week or more.

| # | Change | Where | Effort | Why |
|---|---|---|---|---|
| 1 | Give the brain a per-user model credential (Anthropic key, OpenRouter, later SIWC) and drop `CLAUDE_CODE_OAUTH_TOKEN` from it. Split "brain runtime" from "model provider" in the provider union. | `apps/cloud/src/runtime/brain.ts` (`models()`), `engine.ts` (`provider`, preflight), `agentAccounts.ts`, the web settings Connections page | M | The current sign-in breaks Anthropic's terms, and the owner wants each user on their own plan. |
| 2 | Review the hosted worker sign-ins: Codex `CODEX_AUTH` sealed in the cloud, and team-"shared" Claude tokens. | `apps/cloud/src/runtime/codex.ts`, `codexAuth.ts`, `agentAccounts.ts` (`SHARED_AGENTS`) | S to decide, M to change | OpenAI: app-server auth "never been permitted for commercial or hosted services". Shared tokens are a likely "intermediate". |
| 3 | Tighten the voice: one bubble of one or two sentences by default, match the owner's length, no emoji unless they used one, and lower `BREVITY.proseWords` (80). | `packages/shared/src/dorkVoice.ts` (`DORK_TEXTING`), `infra/bridge/src/guidance.ts`, `apps/pi-brain/evals/cases.ts` | S | The owner finds hark's 3 to 6 lines long, and the others write shorter still. |
| 4 | One shared `toBubbles()` with a hard cap of 3. Today `splitMessage` turns up to **4** paragraphs into bubbles, and the split and `SILENT_REPLY` are copied in several places. | `apps/web/src/components/ChatBlock.tsx` (`splitMessage`), `AppSidebar.tsx`, `apps/pi-brain/src/index.ts`, `apps/cloud/src/runtime/brain.ts`, `apps/pi-brain/evals/checks.ts` → `packages/shared` | S | The bubble cap is enforced nowhere, and the copies drift. |
| 5 | Bring the cloud brain's tools up to the box coordinator's: `card_show`, questions, `job_*`, vault and input requests. Today it registers only `dork_create`. | `apps/cloud/src/runtime/brain.ts`, `apps/cloud/src/automations/jobTools.ts`, `packages/shared/src/cards.ts` | M | A Pi dork can't offer a choice, ask for approval or keep a routine. |
| 6 | Dork memory: per-dork notes plus shared owner facts (name, time zone), saved on the fly, a nightly tidy on the DO alarm that adds no facts, "what do you remember / forget" in chat, and a Memory card in Details. | new module beside `brain.ts` (DO SQLite), `apps/web/src/components/DorkProfile.tsx`, `docs/modes.md` | L | Nothing remembers anything across a dork's sessions today, and every app surveyed has memory. |
| 7 | Proactivity rules: only a primary dork speaks first; `job_create` from a dork becomes a Suggested-routine card (Add / Dismiss); jobs pause after owner silence; an unprompted-messages-per-day cap next to `MAX_JOB_WAKES_PER_DAY`; owner time zone and quiet hours. | `apps/cloud/src/automations/jobTools.ts`, `standing.ts`, `packages/shared/src/automations.ts` | M | Today a dork creates its own jobs (with a notice) and 48 wakes a day is the only cap. |
| 8 | One approval primitive: Allow once / Always allow (a saved plain-words rule) / Deny, with expiry for cards raised in the background. Merge, vault use, input and machine-change requests become kinds of it. | `packages/shared/src/cards.ts`, `questions.ts`, `apps/cloud/src/runtime/mergeRequests.ts`, `vault.ts`, `inputs.ts`, `apps/web/src/components/DorkCard.tsx` | L | Four request flows now. "Always allow" cuts repeat prompts, and expiry stops stale approvals. |
| 9 | Push notifications on mobile, held during quiet hours. | `apps/mobile`, `apps/cloud` (`docs/mobile.md` lists push under "Not in v1") | M | A texting agent that can't reach the phone isn't always-on. |
| 10 | Usage and upgrades in chat: the dork answers "how much have I used", and an upgrade or top-up card has a ceiling. | `apps/cloud/src/billing.ts`, `entitlements.ts`, the cards from #8 | M | Grok Bot and Poke do it, and it fits once usage is per user (#1). |

## Sources

Linked inline. Agent research notes behind this doc were checked on 2026-12-10. The Anthropic legal text, the API-credits page, the
SIWC terms, the Codex app-server sentence and the Grok Bot approvals and initiative pages were re-read verbatim.
