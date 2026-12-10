import { CODEX_EFFORTS, modelLabel, nearestEffort, recommendedEffort, type AgentModelChoice } from "@dorks/shared";

// A running chat's model menu: its agent's models, each at the effort its maker recommends until one is picked, the way the desktop's
// model menu works.

export type Agent = "claude" | "codex" | "antigravity" | "devin";

export const AGENT_NAMES: Record<Agent, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity", devin: "Devin" };

export const EFFORT_NAMES: Record<string, string> = { none: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
export const effortName = (effort: string) => EFFORT_NAMES[effort] ?? effort;

export interface ModelOption {
  provider: Agent;
  /** The model id sent to the server; "" is the agent's own default. */
  model: string;
  name: string;
  efforts: string[];
  /** What an alias resolves to, for the effort recommendation. */
  resolved?: string;
}

const key = (o: { provider: Agent; model: string }) => `${o.provider}:${o.model}`;
export const optionKey = key;

/** An agent's reported choices as menu options. Claude's keep the model's version in the name (`modelLabel`). */
export function optionsFrom(provider: Agent, choices: readonly AgentModelChoice[]): ModelOption[] {
  return choices
    .filter((c) => c.model !== "default")
    .map((c) => ({
      provider,
      model: c.model,
      name: provider === "claude" ? modelLabel(c) : c.name || c.model,
      efforts: provider === "codex" && !c.efforts.length ? [...CODEX_EFFORTS] : [...c.efforts],
      resolved: c.resolved,
    }));
}

/** The effort a model starts at: its maker's recommendation, or the nearest the model offers. None for a model without efforts. */
export function startingEffort(o: ModelOption): string | undefined {
  return o.efforts.length ? nearestEffort(o.efforts, recommendedEffort(o.provider, o.model, o.resolved)) : undefined;
}

/** The menu trigger's label: the model, and its effort when it has one. */
export const modelTitle = (o: Pick<ModelOption, "name">, effort?: string) => (effort ? `${o.name.replace(/^Claude /, "")} · ${effortName(effort)}` : o.name.replace(/^Claude /, ""));
