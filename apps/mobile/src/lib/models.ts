import type { Settings } from "@dorks/client";
import { CODEX_EFFORTS, claudeModelChoices, modelLabel, nearestEffort, PREFERRED_CLAUDE_MODEL, PREFERRED_CODEX_MODEL, recommendedEffort, type AgentModelChoice } from "@dorks/shared";

// The new chat's model menu: every agent's models in one list (the agent follows from the model), each at the effort its maker
// recommends until one is picked, the way the desktop's model menu works.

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

/** What a chat runs: an agent, one of its models and the effort it starts at. */
export interface ModelPick {
  provider: Agent;
  model: string;
  effort?: string;
}

const key = (o: { provider: Agent; model: string }) => `${o.provider}:${o.model}`;
export const optionKey = key;

/** Codex lists its models only once a session has run; until then these two are named, as on the desktop. */
const CODEX_KNOWN: AgentModelChoice[] = [
  { model: "gpt-6.2-sol", name: "GPT Sol 6.2", efforts: [...CODEX_EFFORTS] },
  { model: "gpt-6.2-astra", name: "GPT Astra 6.2", efforts: [...CODEX_EFFORTS] },
];
/** Antigravity names its effort in the model's id: before `agy` lists the plan's models, each family at medium. */
const ANTIGRAVITY_KNOWN: AgentModelChoice[] = [
  { model: "gemini-4-carbon-medium", name: "Gemini Carbon (Medium)", efforts: [] },
  { model: "gemini-4-neon-medium", name: "Gemini Neon (Medium)", efforts: [] },
];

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

/** Which agents a new chat may use: Claude always, the others once connected; a paired Mac's chats are Claude's only. */
export function connectedAgents(settings: Settings | undefined, cloud: boolean): Agent[] {
  if (!cloud) return ["claude"];
  return ["claude", ...(settings?.codexAccount ? (["codex"] as const) : []), ...(settings?.antigravityReady ? (["antigravity"] as const) : []), ...(settings?.devinReady ? (["devin"] as const) : [])];
}

/** Every model a new chat can start on, Claude's first. */
export function newChatModels(settings: Settings | undefined, cloud: boolean): ModelOption[] {
  const choices: Record<Agent, readonly AgentModelChoice[]> = {
    // Devin picks its own model: one entry names it.
    devin: [{ model: "", name: "Devin", efforts: [] }],
    claude: claudeModelChoices(settings?.claudeModels),
    codex: settings?.codexModels?.length ? settings.codexModels : CODEX_KNOWN,
    antigravity: settings?.antigravityModels?.length ? settings.antigravityModels : ANTIGRAVITY_KNOWN,
  };
  return connectedAgents(settings, cloud).flatMap((a) => (a === "devin" ? choices.devin.map((c) => ({ provider: a, model: c.model, name: c.name, efforts: [] })) : optionsFrom(a, choices[a])));
}

/** The effort a model starts at: its maker's recommendation, or the nearest the model offers. None for a model without efforts. */
export function startingEffort(o: ModelOption): string | undefined {
  return o.efforts.length ? nearestEffort(o.efforts, recommendedEffort(o.provider, o.model, o.resolved)) : undefined;
}

/** The agent a new chat starts on when none is picked: Claude when connected (or when nothing else is), else the one that is. */
export function firstAgent(settings: Settings | undefined): Agent {
  if (settings?.claudeToken) return "claude";
  if (settings?.codexAccount) return "codex";
  if (settings?.antigravityReady) return "antigravity";
  return settings?.devinReady ? "devin" : "claude";
}

/** The model a new chat starts on: Opus for Claude, GPT Sol for Codex, else the agent's first. */
export function defaultOption(options: ModelOption[], agent: Agent): ModelOption | undefined {
  const own = options.filter((o) => o.provider === agent);
  const preferred = agent === "claude" ? PREFERRED_CLAUDE_MODEL : agent === "codex" ? PREFERRED_CODEX_MODEL : undefined;
  return own.find((o) => o.model === preferred) ?? own[0] ?? options[0];
}

/** What the menu shows and the first message sends: the pick when it is still offered (at its effort), else the default. */
export function resolvePick(options: ModelOption[], pick: ModelPick | undefined, agent: Agent): { option: ModelOption; effort?: string } | undefined {
  const picked = pick && options.find((o) => key(o) === key(pick));
  const option = picked || defaultOption(options, agent);
  if (!option) return undefined;
  const effort = picked && pick.effort && option.efforts.includes(pick.effort) ? pick.effort : startingEffort(option);
  return { option, effort };
}

/** The menu trigger's label: the model, and its effort when it has one. */
export const modelTitle = (o: Pick<ModelOption, "name">, effort?: string) => (effort ? `${o.name.replace(/^Claude /, "")} · ${effortName(effort)}` : o.name.replace(/^Claude /, ""));
