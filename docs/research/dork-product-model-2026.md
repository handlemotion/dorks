# Dork product model, December 2026

A follow-up to `dork-architecture-2026.md` ([#809](https://github.com/handlemotion/dorks/pull/809)). It answers six questions from the owner. Each answer gives a
decision, the argument for it, the options that lost, and evidence. Read on 2026-12-10. The main references are Grok Bot and hark;
OpenAI's dots, Ramp Glass and Ramp's Inspect are added. Sources are primary unless marked *secondary*.

## Summary

1. **Model:** a dork is a contact you text that answers, looks things up, researches and makes artifacts itself, and hands only
   repository changes to visible workers that open PRs.
2. **Unit:** the dork. A worker is one of the dork's jobs that ends in a PR: you open it from a card, you don't manage it.
3. **How many:** one primary dork per user, created at first run, plus optional specialist dorks, one per job, at most 10.
   Only the primary messages first.
4. **Domain:** a general assistant that can also ship code. The dork is the general agent (Ramp's Glass) and the worker is the
   coding agent (Ramp's Inspect), in one product, with an automatic handoff where Ramp still needs a person.
5. **UI:** home is the primary dork's thread. The sidebar and the phone inbox list dorks only. Workers leave the sidebar and open
   from cards, from a dork's Details and from one Workers page.

## The curve

The owner's point: in the chat that produced #809, the dork handed the research to a worker. The worker appeared as a separate
coding chat, the way Claude Projects works. Grok Bot would have done the research itself and answered in the thread. The curve says
who does a task as it grows.

| Step | Example | Who does it | What the owner sees |
|---|---|---|---|
| 1. Quick answer | "what is SIWC?" | the dork, no tools | one bubble |
| 2. Lookup | "latest pi-durable version?" | the dork: `web_search` / `web_fetch` inside code | one bubble |
| 3. Research | "survey brain runtimes and recommend one" | the dork, with invisible subagents run from code | an ack, then bubbles |
| 4. Artifact | "write that up as a doc" | the dork | an artifact card in the thread (Details › Artifacts) |
| 5. Read a repository | "how does our billing gate work?" | the dork, read-only (GitHub reads, or its box) | bubbles with file links |
| 6. **Change a repository, with a PR** | "fix the redirect bug", "ship the doc as a PR" | **a visible worker** | a worker card that opens its chat and PR |

**The threshold sits between 5 and 6: a visible worker appears when the work writes to a repository.** Writing means a checkout, a
branch, a PR the owner reviews and merges, and a life after the turn: CI, reviews and deploys wake it (`prStore.ts` leads). A
transcript the owner can open, steer and audit is worth having then, which is what an Inspect session is: "one conversation plus an
isolated VM sandbox, with its own branch" and a PR ([Inspect sessions](https://docs.inspect.com/sessions)). Steps 1 to 5 are
read-only and finish inside a turn. The owner wants the answer, not the transcript, and Grok Bot shows such work inline: "The
transcript shows tool activity, computer use, created files… alongside normal messages"
([Grok Bot chat](https://docs.grok.com/grok-bot/chat-and-collaboration)). Under the curve, #809's research would be steps 3 and 4 in
the thread. A worker would have appeared only for "ship it as a PR", or the dork would have offered an "Open PR" card.

**Today the threshold is at step 3 or lower.** The box coordinator is told "When the goal needs a codebase… start a worker on it to
read the code" (`infra/bridge/src/guidance.ts`, `COORDINATOR_GUIDANCE`). The cloud brain registers only `dork_create` and is told
"anything that needs code, a repository, a shell or files goes to a worker" (`apps/cloud/src/runtime/brainPrompt.ts`). The tier-1
tools (`web_*`, `browser`, `codemode`) exist only in the spike (`apps/pi-brain/src/tier1.ts`).

**How the harness enforces it:**
- **Prompt:** the table above replaces the "start a worker to read the code" rule.
- **Tools:** `dork_create` requires a `repo` and a change to make. A read-only brief is refused with "answer it yourself".
  Research runs through code and subagents that have no chat of their own.
- **Budget:** Pi's `maxTurns` plus a per-turn budget of tool calls and wall-clock time. Work over budget is offered on a card
  ("Hand this to a worker?"). Work that must wait for an event becomes a routine, not a worker.
- **Evals:** `apps/pi-brain/evals/cases.ts` gains curve cases: research and repo questions must never call `dork_create`, and a fix
  must call it once.

### What Ramp's browser agent teaches tier 1

From "Browser Automation as a Code Optimization Problem" (2026-12-07,
[builders.ramp.com](https://builders.ramp.com/post/browser-automation-as-a-code-optimization-problem)):
- **One tool, which runs code.** Ramp replaced 13 tools with one, `RunCode` (Playwright-style), and it "more than doubled our eval pass
  rate": 33.5% to 81.5% on 28 sites, with 59% fewer tokens. Cloudflare's [Code Mode](https://blog.cloudflare.com/code-mode/) and
  Anthropic's [code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp) reach the same conclusion.
  **For us:** make `codemode` the brain's tier-1 entry point, with web, browser, repo reads and `dork_*` as functions inside it, not
  separate tools. Deploy it on `RemoteCodemodeSandbox`, because the inline sandbox blocks the object ([pi.md](pi.md)).
- **One markdown playbook per site.** A site's notes and its `site.*` functions load only when the agent reaches that domain.
  **For us:** playbooks are skills (`docs/skills.md`, `packages/core/src/skillRepo.ts`) keyed by site or task, loaded on demand.
- **Small subagents behind one tool.** `UseCloudBrowser(goal, site)` returns a short outcome. Jalen Xing's announcement says
  "one tool (run code), then let other agents optimize that code against real evals". Michael Chomsky's quote-post adds "the
  subagents will be fine-tuned" (*secondary*: read through Nitter, since x.com refused the fetch). **For us:** brain subagents are Pi
  sub-runs inside the Durable Object, with no `runtime_sessions` row and no chat.
- **Evals improve the playbooks.** Evals run hourly on real sites, sessions become new cases twice a week, and an optimiser accepts a
  playbook edit only if it beats run-to-run noise and passes held-out cases; an engineer approves each merge. Playbooks passed 19 of
  39 sites, with median latency down 41% and cost down 65%. **For us:** `apps/pi-brain/evals` grows playbook cases and the same
  accept-only-if-better loop.

## 1. Which product are we building?

**Decision:** a dork is a contact you text that remembers you, does read-only work itself, and gets code shipped by workers.

**Why:** this is what the code already leans toward. `screenKind` makes a top-level nerd a "dork you text" (`apps/web/src/lib/screenKind.ts`),
the iPhone home became "your dorks as a messaging inbox" (#802), and `dorkIdentity` says "I answer questions, look things up, and get
code work done by workers" (`packages/shared/src/dorkVoice.ts`). Grok Bot calls a Bot "a durable AI teammate with a name, a job, its
own conversation" ([Bots](https://docs.grok.com/grok-bot/bots)). OpenAI's dots are "always-on agents built to handle everything" that
"delegate tasks to ChatGPT Work or Codex" ([Introducing dots](https://openai.com/index/introducing-dots/), 2026-09-29;
[Meet dots](https://learn.chatgpt.com/docs/dots)).

**Lost:** a cloud coding agent you assign tasks to (that's Inspect, Devin and Codex; we would compete on sandboxes alone); a life
assistant (hark).

## 2. The atomic unit

**Decision: the dork.** A worker is a job inside a dork's work, like a ticket handed to a colleague.

**Why:** in every agent-first product the unit is the agent and its one conversation: dots ("without having to juggle separate
threads"), Grok Bot (the Bot and its chat), hark ("a single, persistent chat thread. No juggling 'agents'",
[Using Hark](https://hark.com/using-hark)). Workers stay one tap away, never in the main list. Dots: "Cloud threads appear as separate
conversations" reached from Activity. Grok Bot: handoffs show "in the conversation". The curve keeps workers rare, so they belong
under their dork.

**Lost:** the worker as the unit. It is today's sidebar, Claude Projects and Inspect, and it makes the owner a manager of coding
chats. It is still the right unit inside the Workers page (below).

## 3. One dork or many

**Decision:** one **primary** dork per user, created at first run. It is the only one that messages first, and it coordinates the
others. Further dorks are optional **specialists by job** (a product, a client, a recurring role), at most 10 per user. They are
not per repository, because that is what workers are, and not per person, because people are a team's members.

**Why:** Grok Bot: "Your primary Bot… is your main point of contact. It checks in with you on its own and coordinates your other Bots";
"Most Bots work best with one clear job" ([How Grok Bot works](https://docs.grok.com/grok-bot/how-grok-bot-works)). Grok Bot publishes
no cap, and its docs say to ask "before creating several Bots if you want to keep the roster small". Dots: "you can start with your
primary dot… Over time, we envision teams of dots". hark and Glass have one agent. The market goes from one agent toward one primary
plus specialists, and Dorks already has a roster (crews, `NewDorkDialog.tsx`). A cap of 10 keeps the inbox one screen tall and
crew fan-out bounded (`MAX_LIVE_WORKERS` in `docs/crew.md`).

**Lost:** a single dork (hark and dots today), which throws away existing rosters and the per-job memory and routines a specialist
keeps; one dork per project, which duplicates workers; an unbounded roster.

## 4. Coding product or general assistant?

**Decision:** a general assistant that can also ship code. General in what it answers, researches, makes and remembers; coding is
the one thing it carries all the way to a merged change.

**Why:** Ramp built the two halves as two products. "For now, they're separate products. We're planning integrations that let each
one pull relevant context from the other." Glass "connects the work and helps the team carry it forward; Inspect digs into the
implementation." The handoff between them is a person: a Glass brief becomes "a Linear ticket that an engineer hands to Inspect"
([Glass vs. Inspect](https://ramp.com/blog/glass-vs-inspect), 2026-11-23). Dorks has both halves already: the dork plays Glass and
the worker plays Inspect, and `dork_create` is the automatic handoff Ramp lacks. The curve marks where that handoff happens. hark
is general and "not optimizing for code". Its users are not ours, and its moats (email, payments, a cloud browser for errands) are
not ours either.

**Lost:** a pure coding product, which drops the dork, the curve and the brain; a life assistant on hark's ground.

### Inspect sessions next to our workers

| | Inspect ([docs](https://docs.inspect.com/), launched 2026-10-27, [post](https://ramp.com/blog/introducing-inspect), early access) | Dorks worker |
|---|---|---|
| A session is | one conversation, a sandbox VM, a branch, at most one PR per repository | a `runtime_sessions` row, a box, a branch, PRs it leads |
| Started from | web, Slack, email, Linear, GitHub, API, MCP, automations | a dork's `dork_create`, the app, automations |
| Multiplayer | "Every session is multiplayer by default"; anyone in the org can prompt it, and prompts are attributed to their author | one owner per session (`account_user_id`) |
| Steering | a prompt sent mid-turn redirects the turn, or is queued | the same (steer or queue) |
| Screen | transcript, Changes, PR actions, Deploys, Checks, Browser, Agents ([sessions](https://docs.inspect.com/sessions)) | transcript, PR panel, diff, checks, previews, verification |
| Self-check | a verification agent re-runs the app on each push and posts evidence | the verification flow (`docs/verification-fidelity.md`) |
| Models | the customer's provider API keys or Ramp Router, set per org | the user's Claude or Codex sign-in (see #809 on terms) |

Our worker screen is already close to an Inspect session. It lacks multiplayer attribution and an API or MCP entry point that other
agents can start workers through.

## 5. UI

| Surface | Today (`docs/modes.md`, `docs/mobile.md`) | Decision |
|---|---|---|
| Home (desktop) | `/dorks` with no chat: New dork plus the setup checklist | **The primary dork's thread** |
| Sidebar | Dorks and code workers in one list, with sections and pins | **Dorks only**: the primary pinned, then specialists. Workers leave the sidebar. |
| Dork thread | Bubbles, worker cards, card_show, Details panel | **Stays.** Adds artifact cards and research acks. |
| Workers | Tabs in the dork's Details, and their own pages | **Stay** as cards and tabs. Add one **Workers** page (every worker, by dork and status), the Inspect-like list. |
| New coding worker | The `+`'s right click, and repository links | Moves to the Workers page. |
| iPhone | Inbox of dorks, then code sessions by repository | **Inbox of dorks only.** It opens straight into the primary when that is the only dork, and adds push notifications. |
| Automations | A Settings page | **Routines** in each dork's Details. Settings keeps the team's code automations. |

## 6. Migration

In order. S is under a day, M a few days, L a week or more. **#809** marks overlap with that doc's refactor list (its item number).

| # | Change | Where | Effort | #809 |
|---|---|---|---|---|
| 1 | Write the curve into both prompts. `dork_create` requires a repo and a change. Add curve cases to the evals. | `infra/bridge/src/guidance.ts`, `apps/cloud/src/runtime/brainPrompt.ts`, `brain.ts` (`dorkCreate`), `apps/pi-brain/evals/cases.ts` | S | #3 |
| 2 | Bring tier 1 into the cloud brain as one `codemode` tool, with web, browser and `dork_*` as functions inside it, on `RemoteCodemodeSandbox` | `apps/pi-brain/src/tier1.ts` → `apps/cloud/src/runtime/brain.ts`, `wrangler.jsonc` | M | #5 |
| 3 | Read-only repository functions for the brain (tree, read, search) | `apps/cloud/src/github/gate.ts`, exposed in codemode | M | |
| 4 | Invisible research subagents: Pi sub-runs in the DO, with a budget and no session row | `brain.ts` | M | |
| 5 | Brain artifacts (a doc, a table) saved and shown as a card | `brain.ts`, `runtime/files.ts`, the web Artifacts tab | M | |
| 6 | Per-user model credential, and Pi as the default brain for new dorks (`PI_BRAIN` on) | `brain.ts`, `engine.ts`, `agentAccounts.ts` | M | #1 |
| 7 | Primary dork: a `primary_dork_id` per member and workspace, set at first run, and a specialist cap of 10 | new migration in `apps/cloud/migrations`, `runtime/api.ts`, `packages/shared` | S | |
| 8 | Onboarding: name and face the primary dork (`NewDorkDialog`), connect the model credential, and the dork introduces itself. Boat and GitHub are requested by card the first time a worker needs them, not up front (`engine.ts`'s `412 onboarding_incomplete` becomes a card). | `apps/web/src/components/SetupStatus.tsx`, `routes/_conn/onboarding.tsx`, `engine.ts`, `docs/onboarding.md` | M | #1, #8 |
| 9 | Naming: "nerd" leaves the UI and docs (`mode: "nerd"` stays as an identifier). Dork and worker are the only two words. | `packages/shared/src/modes.ts` labels, `docs/modes.md`, `docs/crew.md` | S | |
| 10 | Home opens the primary's thread. The sidebar lists dorks only. Add the Workers page, which takes New coding worker. | `apps/web/src/routes/_conn/_app/dorks.tsx`, `AppSidebar.tsx`, `ChatList.tsx`, `lib/sidebarSections.ts` | M | |
| 11 | Mobile: drop the code-sessions section, open on the primary, push notifications | `apps/mobile/src/app/(app)/index.tsx`, `apps/mobile`, `apps/cloud` | M | #9 |
| 12 | Routines per dork, a suggested-routine card, and only the primary speaks first | `apps/cloud/src/automations/jobTools.ts`, `standing.ts`, `DorkProfile.tsx` | M | #7 |
| 13 | Memory per dork plus shared owner facts | see #809 | L | #6 |
| 14 | Playbooks as skills, and an eval-gated optimiser | `packages/core/src/skillRepo.ts`, `apps/pi-brain/evals` | L | |
| 15 | Workers as Inspect-grade sessions: prompts attributed to their author in teams, and an API/MCP to start a worker | `apps/cloud/src/runtime/crew.ts`, `api.ts` | L | |

Items 1 to 5 are the curve and come first: until the dork can do steps 2 to 5 itself, every move toward one inbox of dorks leaves the
owner with workers they have to manage anyway.
