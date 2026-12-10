// The model and effort a new session starts at, shared by every client so the picker shows what the first message sends.

import { DEFAULT_CLAUDE_MODEL } from "./claudeModels.ts";

/** The model a new Claude session starts on when nothing else is chosen: Opus, the family's current version. */
export const PREFERRED_CLAUDE_MODEL = DEFAULT_CLAUDE_MODEL;
/** Codex's model when a new session names none: the short list's first GPT (Codex lists its models only once a session runs). */
export const PREFERRED_CODEX_MODEL = "gpt-6.2-sol";
/** Codex's efforts before the plan has listed any. */
export const CODEX_EFFORTS = ["low", "medium", "high", "xhigh"] as const;

const ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * The maker's recommended effort for a model (as of November 2026): Claude Opus 5.5 and Haiku 5.5 medium, every other Claude model
 * high, everything else medium. `hint` is what an alias resolves to, such as `claude-opus-5-5` for `opus`.
 */
export function recommendedEffort(provider: string, model: string | undefined, hint?: string): string {
  if (provider !== "claude") return "medium";
  return /^(claude-)?(opus|haiku)(-5|$)/.test(hint || model || "") ? "medium" : "high";
}

/** The nearest effort to `want` among `efforts` (the higher one on a tie). */
export function nearestEffort(efforts: readonly string[], want: string): string | undefined {
  if (efforts.includes(want)) return want;
  const at = ORDER.indexOf(want);
  return [...efforts].sort((a, b) => Math.abs(ORDER.indexOf(a) - at) - Math.abs(ORDER.indexOf(b) - at) || ORDER.indexOf(b) - ORDER.indexOf(a))[0];
}
