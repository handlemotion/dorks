/**
 * A pi dork's turn budget (brain.ts). A run (one message to its answer) takes at most MAX_TURNS tool rounds (pi-durable `maxTurns`). Its
 * scripts batch lookups (one `codemode` round can call many tools), so a round is a step of work, and long research or a multi-step task
 * fits. The round that reaches the limit still runs its tools and then Pi ends the run with no answer (`turn_limit`), which the owner
 * would read as silence; so the request before it carries LAST_ROUND (a `beforeRequest` hook, for that request only: it never enters the
 * transcript), and the model answers with what it has instead of calling another tool. Research subagents get the same note on their
 * own, smaller budget (brainTools.ts `research`).
 *
 * Compaction (pi-durable settings): a long-lived dork's context grows with every message. Pi summarizes older entries in the background
 * once the context is within `backgroundTokens` of the blocking threshold (the window less `reserveTokens`), and keeps the newest
 * `keepRecentTokens` verbatim, so a dork never stops to wait for a summary and the recent thread stays word for word.
 */
import { AgentDoc, GenerationTask, hook, LiveDoc, type CompactionSettings, type Extension } from "@earendil-works/pi-durable";

/** Tool rounds one run takes at most (was 8, which cut long tasks off before they answered). */
export const MAX_TURNS = 40;

/** Pi's compaction for a pi dork: summarize early and in the background, keep the recent thread verbatim. */
export const COMPACTION: CompactionSettings = { enabled: true, reserveTokens: 20_000, keepRecentTokens: 40_000, backgroundTokens: 40_000 };

/** What the last request of a run's budget carries. */
export const LAST_ROUND = "(Dorks: this is your last step for this message. Do not call a tool: answer now with what you have, and say in a few words what is left undone.)";

/** The extension: on the request before the round that reaches `maxTurns`, the model is told to answer. */
export function budgetExtension(): Extension {
  return {
    name: "dork-budget",
    hooks: [
      hook(GenerationTask, {
        beforeRequest: async (request, api, context) => {
          const [live, agent] = await Promise.all([api.snapshot(LiveDoc, api.conversationId, context), api.snapshot(AgentDoc, api.conversationId, context)]);
          const max = agent?.maxTurns;
          const turns = live?.run?.turns;
          if (!max || turns === undefined || turns < max - 1) return undefined;
          return { messages: [...request.messages, { role: "user" as const, content: LAST_ROUND, timestamp: Date.now() }] };
        },
      }),
    ],
  };
}
