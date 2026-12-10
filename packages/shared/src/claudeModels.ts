// Claude's known models, apart from the rest of @dorks/shared so the brain Worker can import just this (`@dorks/shared/claudeModels`).

/**
 * Claude's current models by their stable aliases, for before any Claude agent has reported the account's own list (a first session,
 * or a cloud org, whose server keeps none): the composer names a real model and offers its efforts from the start, never "Default".
 * The list the CLI reports replaces this as soon as one arrives.
 */
const CLAUDE_EFFORTS: ("low" | "medium" | "high" | "xhigh" | "max")[] = ["low", "medium", "high", "xhigh", "max"];
export const KNOWN_CLAUDE_MODELS: { model: string; name: string; resolved: string; efforts: typeof CLAUDE_EFFORTS; fast?: boolean }[] = [
  { model: "opus", name: "Opus 5.5", resolved: "claude-opus-5-5", efforts: CLAUDE_EFFORTS, fast: true },
  { model: "fable", name: "Fable 5.2", resolved: "claude-fable-5-2", efforts: CLAUDE_EFFORTS, fast: true },
  { model: "sonnet", name: "Sonnet 5.5", resolved: "claude-sonnet-5-5", efforts: CLAUDE_EFFORTS },
  { model: "haiku", name: "Haiku 5.5", resolved: "claude-haiku-5-5", efforts: CLAUDE_EFFORTS },
];

/**
 * Why `model` is not a Claude model a dork may run on, or undefined when it is one (or none is named: the agent's default). A model is a
 * known alias (`opus`) or the full id it resolves to (`claude-opus-5-5`). Servers check this before they store a model, so a typo
 * fails at creation instead of when the agent starts.
 */
export function claudeModelError(model: unknown): string | undefined {
  if (model === undefined || model === null || model === "" || model === "default") return undefined;
  const known = KNOWN_CLAUDE_MODELS.flatMap((c) => [c.model, ...(c.resolved ? [c.resolved] : [])]);
  if (typeof model === "string" && known.includes(model)) return undefined;
  const aliases = KNOWN_CLAUDE_MODELS.map((c) => c.model).join(", ");
  return `model must be one of ${aliases} (or a full id such as ${KNOWN_CLAUDE_MODELS[0]!.resolved}), not ${typeof model === "string" ? JSON.stringify(model.slice(0, 64)) : typeof model}`;
}

/** The model a new Claude dork or worker runs on when none is named (`opus`: Opus 5.5 today). An explicit choice always wins. */
export const DEFAULT_CLAUDE_MODEL = "opus";

/** The model a dork's always-on brain runs on until one is stored for it. */
export const DEFAULT_BRAIN_MODEL = "claude-opus-5-5";

/** The full model id behind a known alias or id (`sonnet` is `claude-sonnet-5-5`), or undefined when `model` is none or not known. */
export function claudeModelId(model: unknown): string | undefined {
  if (claudeModelError(model) || !model || model === "default") return undefined;
  return KNOWN_CLAUDE_MODELS.find((c) => c.model === model || c.resolved === model)?.resolved;
}
