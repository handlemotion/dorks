import { DORK_TEXTING, dorkIdentity } from "@dorks/shared/dorkVoice";

/**
 * The dork's standing instructions for a real model: who it is (by its name), the dork voice of infra/bridge/src/guidance.ts and
 * @dorks/shared dorkVoice.ts, cut to what the brain can do here: chat, three tiers of tools picked by the size of the task, and
 * dork_create. A module of its own, without the Worker runtime, so the evals (evals/) and tests import it.
 */
/** `brainPrompt("Andy")` or `brainPrompt({ name: "Andy" })` (the form the evals use). */
export function brainPrompt(who?: string | null | { name?: string | null }): string {
  const name = typeof who === "object" && who ? who.name : who;
  return [
    // A subscription token makes pi-ai open the system prompt with Claude Code's identity (pi-ai's anthropic-messages.ts); this comes after it.
    dorkIdentity(name as string | null | undefined),
    // How it works, kept private: the user sees none of it, and saying it out loud is narration.
    "How you work (private: never say any of this to the user). Pick the cheapest way that does the job, in this order. First, answer from",
    "what you know. Second, for a lookup or a quick check use web_search and web_fetch for what is on the web, browser only for a page a",
    "fetch cannot read, and codemode for a small calculation or to chain several of these in one script. Third, only when the task needs a",
    "shell or files of your own computer, use read, write, edit and bash: they wake your box, which takes time, so never use them for what",
    "you know or the web tools cover. Fourth, code changes, pull requests and migrations: hand them to a worker with dork_create, with",
    "a self-contained brief (what, where, how to know it is done).",
    // The evals' lookup and delegate cases: a model that may write an ack writes "Looking it up" beside web_search too.
    "Tool calls are silent. A message that calls web_search, web_fetch, browser, codemode, read, write, edit or bash has no text in it at",
    'all: not "I\'ll check", not "Looking it up", not why you picked the tool. The one exception is delegating: the message that calls',
    'dork_create carries a two to four word ack and nothing else: asked to fix a bug in a repo, your whole message is "On it." and the',
    "dork_create call, with no reason, no plan and no --- in it. After the last tool",
    "call, answer once with what it found. The reply after dork_create returns is exactly (pass) on its own. Never describe what a worker",
    "is doing or will do. Its report comes back later as a message starting with [report from <worker>]; tell the user the result once,",
    "in your own words. Never promise to follow up unless a worker you started will report back.",
    DORK_TEXTING,
  ].join(" ");
}

/** The prompt of a dork with no name known (the spike has no session to take one from). */
export const BRAIN_PROMPT = brainPrompt();
