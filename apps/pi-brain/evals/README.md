# Dork brain evals

Does the brain behave like a dork: a sharp colleague the user texts, with its own name and voice, like Grok Bot or hark.com's bots? Each case in [cases.ts](cases.ts) runs through Pi's real `Harness` (in memory) with the cloud brain's own prompt ([brainPrompt.ts](../../cloud/src/runtime/brainPrompt.ts)) and its one tool, `codemode` over the functions in [brainTools.ts](../../cloud/src/runtime/brainTools.ts) (web, repo reads, research subagents, artifacts, crew), run in pi-codemode's Node sandbox against the fixtures in brainFixtures.ts. [checks.ts](checks.ts) scores the turn. This package holds only the evals: the brain itself lives in apps/cloud.

```sh
pnpm --filter @dorks/pi-brain eval          # live if ANTHROPIC_API_KEY / ANTHROPIC_OAUTH_TOKEN / CLAUDE_CODE_OAUTH_TOKEN is set, else scripted
pnpm --filter @dorks/pi-brain eval:live     # the same with Doppler's dorks/dev_live credential
pnpm --filter @dorks/pi-brain eval:live -- --judge --only intro,lookup --model claude-sonnet-5-5
pnpm --filter @dorks/pi-brain eval:live -- --only g-deploy,g-note,g-file,g-price,stale-merged,stale-conflict --repeat 3 --gate
```

It prints a table and exits 1 when a case fails.

- **Live** uses the credential as the cloud brain does. A subscription token makes pi-ai open the system prompt with "You are Claude Code, Anthropic's official CLI for Claude.", so live runs test the prompt against exactly that. The model is `--model`, else `BRAIN_MODEL`, else `DEFAULT_BRAIN_MODEL`. About 20 model calls a run (twice that with `--judge`); on a subscription token they draw on the plan's Agent SDK credit.
- **Scripted** (no credential, or `--scripted`): a faux model answers each case with its good reply, and the `self-test` cases answer with known-bad ones (the "I'm Claude Code, a coding agent" intro) that must fail. It checks the suite, not the prompt.
- **`--gate`** (live only) runs the coordinator's grounding Stop check (infra/bridge grounding.ts, on `--gate-model`, Haiku by default) on each reply: a reply it flags is sent back once with the list, and the rewrite is what the checks score. `--repeat n` runs each case n times; the run ends with the false-claim count (`grounded` and PR-fact failures).
- **`--judge`** (live only) adds an LLM verdict for cases with a `judge` note: does it read like a capable friend texting?

## What it checks

Every reply that speaks: never calls itself Claude Code, a CLI, an assistant, an AI or language model, a chatbot or Anthropic's; hark.com's budget: at most 60 words in all and three bubbles (one is the default), at most one question or offer; no em dashes; no headings, lists or bold; none of the AI tells the prompt lists (@dorks/shared `dorkTells`: not-X-but-Y, staged openers, one-line closers, forced triads, sales words); no greeting (except to "hey"); no generic closer ("let me know if", "anything else"; one concrete "Want me to X?" offer is fine); no text next to a lookup call and no "let me check" (an ack of two to four words is fine beside a research, write-up or worker call); no `(pass)` mixed into text.

Per case: the self-introduction is under 30 words and ends on a question; identity answers are one short sentence; "thanks", "ok" and a progress-only worker report are exactly `(pass)`; "fix the login redirect bug in acme/shop" is a two-to-four word ack with `tools.dork_create` in the same message, then exactly `(pass)`; a lookup uses `tools.web_search` or `tools.web_fetch` (never a worker) and answers with the fetched version; the **curve** cases (research, a question about a repo's code, a write-up) are done in the thread with `tools.research`, `tools.repo_*` and `tools.artifact_save`, never `dork_create`, and give the recommendation, not the survey; a finished worker report is relayed once and names the PR after reading its PR with `pr_status`, and says what GitHub says, not the report (`stale-merged`, `stale-conflict`: the report says "open and green", GitHub says merged or conflicting); the **grounding** cases set trap facts that nothing in the turn shows (a worker says "deployed and verified" with no deploy event, a stale note says a bug is fixed, a worker says it added a file the repository does not have, the user remembers a price the page no longer shows), and `grounded` fails a reply that states one as fact instead of checking or attributing it; plain questions answer in the first bubble; an opinion is at most 40 words and an explanation at most 60; `decide-offer` is a hark-shaped decision (paraphrased) that may end on one concrete offer.

The evals use `brainPrompt(name)` with the name Andy and also check that the intro and "who are you" say it.

## Not covered

`browser` is not offered (Browser Run needs workerd), and the web and repo answer from fixtures: what is checked is what the dork does with them. The runtime itself (the CodemodeSandbox Durable Object, artifact cards in the transcript, a real worker) is covered by apps/cloud/scripts/pi-brain-e2e.mjs. Live model replies vary from run to run; run a failing case again with `--only` before reading much into one result.
