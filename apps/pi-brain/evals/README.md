# Dork brain evals

Does the brain behave like a dork: a sharp colleague the user texts, with its own name and voice, like Grok Bot or hark.com's bots? Each case in [cases.ts](cases.ts) runs through Pi's real `Harness` (in memory) with the brain's prompt ([src/prompt.ts](../src/prompt.ts)) and its tools, and [checks.ts](checks.ts) scores the turn.

```sh
pnpm --filter @dorks/pi-brain eval          # live if ANTHROPIC_API_KEY / ANTHROPIC_OAUTH_TOKEN / CLAUDE_CODE_OAUTH_TOKEN is set, else scripted
pnpm --filter @dorks/pi-brain eval:live     # the same with Doppler's dorks/dev_live credential
pnpm --filter @dorks/pi-brain eval:live -- --judge --only intro,lookup --model claude-sonnet-5-5
```

It prints a table and exits 1 when a case fails.

- **Live** uses the credential as the Worker does (src/index.ts `anthropicCredential`). A subscription token makes pi-ai open the system prompt with "You are Claude Code, Anthropic's official CLI for Claude.", so live runs test the prompt against exactly that. The model is `--model`, else `BRAIN_MODEL`, else `DEFAULT_BRAIN_MODEL`. About 20 model calls a run (twice that with `--judge`); on a subscription token they draw on the plan's Agent SDK credit.
- **Scripted** (no credential, or `--scripted`): a faux model answers each case with its good reply, and the `self-test` cases answer with known-bad ones (the "I'm Claude Code, a coding agent" intro) that must fail. It checks the suite, not the prompt.
- **`--judge`** (live only) adds an LLM verdict for cases with a `judge` note: does it read like a capable friend texting?

## What it checks

Every reply that speaks: never calls itself Claude Code, a CLI, an assistant, an AI or language model, a chatbot or Anthropic's; hark.com's budget: at most 60 words in all and three bubbles (one is the default), at most one question or offer; no em dashes; no headings, lists or bold; no greeting (except to "hey"); no generic closer ("let me know if", "anything else"; one concrete "Want me to X?" offer is fine); no text next to a lookup tool call and no "let me check"; no `(pass)` mixed into text.

Per case: the self-introduction is under 30 words and ends on a question; identity answers are one short sentence; "thanks", "ok" and a progress-only worker report are exactly `(pass)`; "fix the login redirect bug in acme/shop" is a two-to-four word ack with `dork_create` in the same message, then exactly `(pass)`; a lookup uses `web_search` or `web_fetch` (never the box or a worker) and answers with the fetched version; a finished worker report is relayed once and names the PR; plain questions answer in the first bubble; an opinion is at most 40 words and an explanation at most 60; `decide-offer` is a hark-shaped decision (paraphrased) that may end on one concrete offer.

When src/prompt.ts exports a `brainPrompt(name)` builder the evals use it with the name Andy and also check that the intro and "who are you" say it; with only `BRAIN_PROMPT` that check is skipped.

## Not covered

`codemode` and `browser` are not offered (the Worker's sandbox and Browser Run need workerd), and the box tools have no box behind them: a case that reaches for them fails on that alone. Live model replies vary from run to run; run a failing case again with `--only` before reading much into one result.
