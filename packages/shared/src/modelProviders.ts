// Who a dork thinks with (docs/model-credentials.md). A dork's *brain runtime* is where its loop runs (Pi Durable in the Worker's
// Durable Object: "pi"). Its *model provider* is whose model that loop calls, billed to the credential the dork's owner connected
// from chat. The two are separate: one runtime, any provider below. Workers (the box agents: Claude Code, Codex, Antigravity, Devin)
// are runtimes that bring their own sign-in (apps/cloud/src/runtime/agentAccounts.ts) and never use these credentials.
// Kept apart from the rest of @dorks/shared so the brain Worker can import just this (`@dorks/shared/modelProviders`).
import { DEFAULT_BRAIN_MODEL } from "./claudeModels.ts";

/** Where a dork's loop runs. Only Pi Durable today (apps/cloud/src/runtime/brain.ts). */
export type BrainRuntime = "pi";
/** The box agents a worker runs. */
export type WorkerRuntime = "claude" | "codex" | "antigravity" | "devin";
/** A cloud session's `provider` column: a worker's agent or a dork's brain runtime. */
export type SessionRuntime = WorkerRuntime | BrainRuntime;

/** The providers a member can connect today, in the order the connect card lists them. */
export const MODEL_PROVIDERS = ["anthropic", "openrouter", "xai", "google"] as const;
export type ModelProvider = (typeof MODEL_PROVIDERS)[number];

export type ModelProviderInfo = {
  /** What the card and the dork call it. */
  label: string;
  /** "key": a secure field on the connect card; "oauth": a sign-in button on it. */
  connect: "key" | "oauth";
  /** The model a dork runs on with this provider (pi-ai's id for it). */
  model: string;
  /** The env name pi-ai reads this provider's key from (its env-api-keys map). */
  env: string;
  /** Where the owner makes a key. */
  keyUrl?: string;
  /** The key's usual start, for a typo check before any request. */
  prefix?: string;
};

export const MODEL_PROVIDER_INFO: Record<ModelProvider, ModelProviderInfo> = {
  anthropic: { label: "Anthropic API key", connect: "key", model: DEFAULT_BRAIN_MODEL, env: "ANTHROPIC_API_KEY", keyUrl: "https://platform.claude.com/settings/keys", prefix: "sk-ant-" },
  openrouter: { label: "OpenRouter", connect: "oauth", model: "anthropic/claude-opus-5.5", env: "OPENROUTER_API_KEY", prefix: "sk-or-" },
  xai: { label: "xAI API key", connect: "key", model: "grok-4.7", env: "XAI_API_KEY", keyUrl: "https://console.x.ai", prefix: "xai-" },
  google: { label: "Gemini API key", connect: "key", model: "gemini-3.1-pro-preview", env: "GEMINI_API_KEY", keyUrl: "https://aistudio.google.com/apikey" },
};

/**
 * Providers with a place kept for them but not offered yet. Sign in with ChatGPT: OpenAI's terms let a hosted app use a member's
 * ChatGPT plan only once OpenAI approves it (docs/research/dork-architecture-2026.md). When it does, it moves into MODEL_PROVIDERS as
 * an "oauth" provider (pi-ai's openai-codex provider speaks its Responses API).
 */
export const PENDING_MODEL_PROVIDERS = { openai: { label: "Sign in with ChatGPT", connect: "oauth", waitingOn: "OpenAI's approval of Sign in with ChatGPT for hosted apps" } } as const;

export const isModelProvider = (p: unknown): p is ModelProvider => typeof p === "string" && (MODEL_PROVIDERS as readonly string[]).includes(p);

/** The custody of the connect card's input request (apps/cloud/src/runtime/inputs.ts): the platform keeps the key, the dork never sees it. */
export const MODEL_CREDENTIAL_CUSTODY = "model_credential";
/** The connect card's field for a key provider. */
export const modelKeyField = (p: ModelProvider) => p.toUpperCase() + "_KEY";
