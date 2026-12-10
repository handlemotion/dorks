/**
 * The Pi brain's Stop check (brain.ts): the same budget and AI-tell check the box bridge's Stop hook runs on a coordinator's final message
 * (@dorks/shared dorkVoice.ts `voiceReason`; infra/bridge hooks.ts), as a pi-durable `onYield` hook. A final answer that fails it goes back
 * to the model once, as a user message in the same run (`{ kind: "continue" }`), and the rewrite is what the user reads: the brain never
 * writes the answer that was sent back (`sentBack`), so the reason's "Only your rewrite is shown" holds here too.
 *
 * Once per run: the rewrite stands whatever it says, as the box's Stop hook lets a turn end once `stop_hook_active` is set. Only the root
 * conversation is checked; a research subagent writes for the dork, not for a person. Pi takes the continuation only when no message is
 * queued behind the answer (pi-durable `takesContinuation`): then the answer stands and is shown, and the queued message runs next.
 */
import { GenerationTask, hook, ROOT_CONVERSATION_ID, type EntryRecord, type Extension } from "@earendil-works/pi-durable";
import { voiceReason } from "@dorks/shared/dorkVoice";

/** What opens the message that sends an answer back: the model reads it as Dorks speaking, and `sentBack` finds it by it. */
export const SENT_BACK = "(Dorks sent your last message back; the user has not seen it.) ";

const textOf = (content: unknown) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.flatMap((b: { type?: string; text?: unknown }) => (b?.type === "text" && typeof b.text === "string" ? [b.text] : [])).join("")
      : "";

const sendsBack = (entry: EntryRecord | undefined) => {
  const m = entry?.model?.[0];
  return m?.role === "user" && textOf(m.content).startsWith(SENT_BACK);
};

/** The ids of the assistant entries that were sent back: each is followed, in the same commit, by the user message that sent it back. */
export function sentBack(entries: readonly EntryRecord[]): Set<string> {
  const out = new Set<string>();
  entries.forEach((entry, i) => {
    if (entry.model?.[0]?.role !== "assistant") return;
    const next = entries.slice(i + 1).find((e) => e.model?.length);
    if (sendsBack(next)) out.add(String(entry.id));
  });
  return out;
}

/** The extension: `onSentBack` hears each reply sent back, with its reason (for logs). */
export function voiceExtension(opts: { onSentBack?: (reason: string) => void } = {}): Extension {
  return {
    name: "dork-voice",
    hooks: [
      hook(GenerationTask, {
        onYield: async (answer, api, context) => {
          if (api.conversationId !== ROOT_CONVERSATION_ID || answer.stopReason !== "stop") return undefined;
          const reason = voiceReason(textOf(answer.content).trim());
          if (!reason) return undefined;
          // Once: the newest user message (the answer is not in the transcript yet) is the one that sent the last answer back.
          const { items } = await api.entries({ order: "descending" }, 50, undefined, context);
          if (sendsBack(items.find((e) => e.model?.[0]?.role === "user"))) return undefined;
          opts.onSentBack?.(reason);
          return { kind: "continue", continue: SENT_BACK + reason };
        },
      }),
    ],
  };
}
