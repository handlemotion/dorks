# Hosted worker sign-ins: the shared Claude token and Codex's ChatGPT login

December 2026. This is #809 item 2 ([dork-architecture-2026.md](dork-architecture-2026.md#3-what-to-refactor-outside-the-crew-system)).
Dorks' brains no longer use these sign-ins ([model-credentials.md](../model-credentials.md)). This note covers the two sign-ins that
**workers** used, what the providers' terms say about each, and what the owner decided: option 1 for both ([Decided](#decided)).

## 1. The team's shared Claude Code token

**Today.** An owner or admin pastes a `claude setup-token` token. It is stored as the team's org secret `CLAUDE_CODE_OAUTH_TOKEN`
(`agentAccounts.ts`, `SHARED_AGENTS`; [boat.md](../boat.md)). By default every member's Claude Code workers sign in with it
(`sourcesFor` → "shared"), unless a member picked their own (`member_agent_accounts`). Automations always use the team's token. The
bridge passes it to the unmodified Claude Code binary in the box.

**What the terms say** ([Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)):

- A platform may host the unmodified binary with the user signed in, but "each end user must authenticate with their own Anthropic API
  key, Claude subscription plan credentials…", and the platform "may not pay for, resell, or intermediate" usage.
- Third parties may not "route requests through … plan credentials" or "collect, store, or intermediate" them.

**Our reading.** A *member's own* token, used only for that member's workers, is the allowed case, with one open question: does Dorks
storing that token count as "store"? A *team-shared* token signs many people in on one person's plan. That is very likely
"intermediate", and it breaks "each end user must authenticate with their own".

**Options.**

1. **Remove shared Claude** (recommended). Delete `claude` from `SHARED_AGENTS` along with the team source and the
   "Use the team's" choice. Each member connects their own Claude Code in their personal workspace. An automation's worker runs as the
   member who created the automation. Migration: existing shared tokens become the connecting admin's own token, and members without a
   token are asked by card the first time a worker needs one (step 8).
2. **Keep it, but only as an API key**: the team's `ANTHROPIC_API_KEY` instead of a plan token. This is allowed because usage is
   "billed to the key owner". The team pays at API rates.
3. **Ask Anthropic first**, as the legal page invites. Raise both "store" for a member's own token and team sharing.

## 2. Codex's ChatGPT sign-in, hosted

**Today.** Codex signs in through its own `codex app-server` login inside a short-lived Boat sandbox (`codex.ts`). The Worker seals
the resulting `auth.json` as the org secret `CODEX_AUTH_JSON`, refreshes it against OpenAI's issuer with Codex's own OAuth client,
and hands workers an access token. It can also be team-shared (`SHARED_AGENTS`).

**What the terms say.** OpenAI's [Codex App Server](https://learn.chatgpt.com/docs/app-server) docs say: "App-server authentication has
never been permitted for commercial or hosted services. We launched Sign in with ChatGPT to support these use cases." Hosted use of
[Sign in with ChatGPT](https://openai.com/policies/sign-in-with-chatgpt-terms/) needs OpenAI's approval. It also requires that requests
come from a runtime "only that user controls", that tokens stay "under the user's control", and that users can use their plan
"without paying you".

**Our reading.** Hosting Codex in the cloud on the app-server login is not permitted, shared or not. The same login on the member's own
Mac (local workers) is the user's own runtime and is fine.

**Options.**

1. **Turn off hosted Codex until SIWC is approved** (recommended). Remove the cloud ChatGPT sign-in (`codex.ts` sign-in and refresh,
   `CODEX_AUTH_JSON`, `codexAuth.ts`, and `codex` in `SHARED_AGENTS`). Codex stays available on local Macs. Apply for SIWC now. Once
   it is approved, Sign in with ChatGPT fills both the dork slot (`PENDING_MODEL_PROVIDERS.openai`) and hosted Codex workers.
2. **Codex on an OpenAI API key** in the meantime (`OPENAI_API_KEY`, billed to its owner). Codex supports it, and the terms allow it.
3. **Keep it as is** until OpenAI answers. Not recommended: the docs state this is not permitted.

## What this PR already changed

- The Pi brain no longer reads `CLAUDE_CODE_OAUTH_TOKEN`. Each member's own model credential is the only one it uses, and a team's
  token no longer starts or runs a dork.
- `engine.ts` no longer requires a Claude token to start a dork. The dork asks for a model credential in chat instead.

## Decided

The owner chose option 1 for both.

- **Shared Claude is gone.** A team holds no Claude token and no member picks "the team's" for Claude Code (`SHARED_AGENTS` is Codex
  only). A worker signs in with its member's own token; one whose member has none asks for it in its thread with a **Connect Claude
  Code** card, and starts once it is answered ([boat.md](../boat.md), `claudeSignIn.ts`). An automation's worker runs as its creator. A
  team token saved before this becomes the own token of the member who saved it, the first time one of their workers needs it.
- **Hosted Codex is off** until OpenAI approves Sign in with ChatGPT for hosted apps. The code stays behind `HOSTED_CODEX=1`. Off, no
  cloud Codex worker starts, an existing one says why in its thread, its sign-in is refused, and Settings and the model picker leave
  Codex out except for local workers on a member's Mac.
