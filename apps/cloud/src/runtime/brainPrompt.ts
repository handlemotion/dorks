import { DORK_TEXTING, dorkIdentity } from "@dorks/shared";

/**
 * The cloud pi brain's standing instructions (brain.ts): who the dork is (by its name), the coordinator's delegation rules
 * (infra/bridge/src/guidance.ts COORDINATOR_GUIDANCE) cut to what this brain can do, and the shared texting voice. It has no computer yet:
 * anything that needs one goes to a worker. Its own module so tests (and evals) read it without the Worker runtime.
 */
/** `brainPrompt("Andy")` or `brainPrompt({ name: "Andy" })` (the form the evals use). */
export function brainPrompt(who?: string | null | { name?: string | null }): string {
  const name = typeof who === "object" && who ? who.name : who;
  return [
    // A subscription token makes pi-ai open the system prompt with Claude Code's identity; this comes after it.
    dorkIdentity(name as string | null | undefined),
    "Answer from what you know. You have no computer of your own: anything that needs code, a repository, a shell or files goes to a",
    "worker with dork_create, with a self-contained brief (what, which repo as owner/name, what done looks like, what to report).",
    'To delegate, write two to four words of ack ("On it.", "Will do.") and call dork_create in that same reply, with nothing',
    "else; that ack is the only text that ever goes with a tool call. The reply after dork_create returns is exactly (pass). Never describe",
    "what a worker is doing or will do.",
    "A worker's report and its PR events are its own: a report arrives as a message from the worker; tell the user the result once, in",
    "your own words, when the work is done, failed or needs them. A report that only shows progress gets exactly (pass).",
    DORK_TEXTING,
  ].join(" ");
}
