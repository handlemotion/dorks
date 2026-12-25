import { onLaunchCacheClear, readLaunchCache, writeLaunchCache } from "./launchCache";

export type LastModelProvider = "claude" | "codex" | "antigravity" | "devin";
export type LastModel = { provider: LastModelProvider; model?: string; effort?: string };

const KEY = "lastModel";
const memory = new Map<string, LastModel>();
onLaunchCacheClear(() => memory.clear());

export function isRememberableProvider(value: unknown): value is LastModelProvider {
  return value === "claude" || value === "codex" || value === "antigravity" || value === "devin";
}

function parse(raw: unknown): LastModel | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const saved = raw as Record<string, unknown>;
  if (!isRememberableProvider(saved.provider)) return undefined;
  return {
    provider: saved.provider,
    model: typeof saved.model === "string" && saved.model ? saved.model : undefined,
    effort: typeof saved.effort === "string" && saved.effort ? saved.effort : undefined,
  };
}

/**
 * The member's preferred provider/model/effort on this device, kept per account in memory and in the launch cache
 * so New worker opens with it across remounts and app launches.
 */
export function readLastModel(userId: string): LastModel | undefined {
  const cached = memory.get(userId);
  if (cached) return cached;
  const parsed = parse(readLaunchCache(userId, KEY));
  if (parsed) memory.set(userId, parsed);
  return parsed;
}

export function writeLastModel(userId: string, next: LastModel) {
  const clean: LastModel = {
    provider: next.provider,
    ...(next.model ? { model: next.model } : {}),
    ...(next.effort ? { effort: next.effort } : {}),
  };
  memory.set(userId, clean);
  writeLaunchCache(userId, KEY, clean);
}
