// What the bridge reports about a session's agent (its slash commands and models) and the model a member picks, checked as
// handlemotion/dorks does (packages/shared bridge.ts agentModelChoice and mentions.ts agentCommand; apps/server services/models.ts
// validModelChoice and validAntigravityModel). No bindings, so test/runtime/session-choices.test.ts runs it under node --test.

/** A model value the CLI accepts for `--model` (packages/shared modelValue). */
export const MODEL_VALUE = /^[a-zA-Z0-9._:[\]-]{1,64}(?:\/[a-zA-Z0-9._:[\]/-]{1,128})?$/;
export const EFFORTS = ["none", "low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];
export const isEffort = (v: unknown): v is Effort => typeof v === "string" && (EFFORTS as readonly string[]).includes(v);

export type AgentModelChoice = { model: string; name: string; description?: string; resolved?: string; efforts: Effort[]; fast?: boolean };
export type AgentCommand = { name: string; description?: string; argumentHint?: string };
export const MAX_AGENT_COMMANDS = 300;
const MAX_MODELS = 100;

export class ChoiceError extends Error {}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const text = (v: unknown, max: number) => (typeof v === "string" && v.length <= max ? v : undefined);

/** The agent_models frame's list, the well-formed entries only (at most 100). */
export function cleanAgentModels(list: unknown): AgentModelChoice[] {
  const out: AgentModelChoice[] = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const e = obj(raw);
    const name = text(e.name, 80);
    if (typeof e.model !== "string" || !MODEL_VALUE.test(e.model) || name === undefined || out.some((x) => x.model === e.model)) continue;
    const description = text(e.description, 200);
    const resolved = typeof e.resolved === "string" && MODEL_VALUE.test(e.resolved) ? e.resolved : undefined;
    const efforts = [...new Set((Array.isArray(e.efforts) ? e.efforts : []).filter(isEffort))];
    out.push({ model: e.model, name, ...(description ? { description } : {}), ...(resolved ? { resolved } : {}), efforts, ...(typeof e.fast === "boolean" ? { fast: e.fast } : {}) });
    if (out.length === MAX_MODELS) break;
  }
  return out;
}

/** The agent_commands frame's list (the composer's `/` menu), the well-formed entries only. */
export function cleanAgentCommands(list: unknown): AgentCommand[] {
  const out: AgentCommand[] = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const e = obj(raw);
    if (typeof e.name !== "string" || !/^[\w.:-]{1,80}$/.test(e.name)) continue;
    const description = text(e.description, 300);
    const argumentHint = text(e.argumentHint, 200);
    out.push({ name: e.name, ...(description !== undefined ? { description } : {}), ...(argumentHint !== undefined ? { argumentHint } : {}) });
    if (out.length === MAX_AGENT_COMMANDS) break;
  }
  return out;
}

/**
 * Claude's model, effort and fast mode (apps/server validModelChoice): nothing named is the CLI's default; otherwise one the agent
 * offered, with an effort and fast mode it supports. Before the agent has reported its models, any well-formed model and effort.
 */
export function claudeChoice(choices: AgentModelChoice[], model: unknown, effort: unknown, fast?: unknown): { model?: string; effort?: string; fast: boolean } {
  for (const [name, v, type] of [
    ["model", model, "string"],
    ["effort", effort, "string"],
    ["fast", fast, "boolean"],
  ] as const)
    if (v !== undefined && v !== null && typeof v !== type) throw new ChoiceError(`${name} must be a ${type}`);
  const m = (model as string | null | undefined) || undefined;
  const e = (effort as string | null | undefined) || undefined;
  const f = fast === true;
  if (!m && !e && !f) return { fast: false };
  if (!choices.length) {
    if (m && !MODEL_VALUE.test(m)) throw new ChoiceError(`${m} is not a model`);
    if (e && !isEffort(e)) throw new ChoiceError(`${e} is not an effort`);
    return { model: m, effort: e, fast: f };
  }
  const choice = choices.find((c) => c.model === (m ?? "default"));
  if (!choice) throw new ChoiceError(m ? `${m} is not offered by the agent` : "the agent has not reported its models yet");
  if (e && !choice.efforts.includes(e as Effort)) throw new ChoiceError(`${choice.name} does not support ${e} effort`);
  if (f && !choice.fast) throw new ChoiceError(`${choice.name} does not offer fast mode`);
  return { model: m, effort: e, fast: f };
}
