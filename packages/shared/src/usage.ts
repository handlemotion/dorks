import type { TurnUsage } from "./events.ts";

// What an agent's turns spent (turn_complete.usage), as the app and a crew report show it (docs/research/usage-limits.md). Plan limits
// weigh tokens by kind and model in ways that are not published; the cost at API list prices is the closest single measure.

/** The turns' usage added up; null when none of them reported any. */
export function sumUsage(list: readonly (TurnUsage | undefined)[]): TurnUsage | null {
  const some = list.filter((u): u is TurnUsage => !!u);
  if (!some.length) return null;
  const cost = some.every((u) => u.costUsd !== undefined) ? some.reduce((a, u) => a + u.costUsd!, 0) : undefined;
  return {
    input: some.reduce((a, u) => a + u.input, 0),
    output: some.reduce((a, u) => a + u.output, 0),
    cacheRead: some.reduce((a, u) => a + u.cacheRead, 0),
    cacheWrite: some.reduce((a, u) => a + u.cacheWrite, 0),
    ...(cost !== undefined ? { costUsd: cost } : {}),
  };
}

export const usageTotal = (u: TurnUsage) => u.input + u.output + u.cacheRead + u.cacheWrite;

/** 950, 85k, 1.2M. */
export function compactCount(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 1e6) return `${n < 1e4 ? (n / 1e3).toFixed(1).replace(/\.0$/, "") : Math.round(n / 1e3)}k`;
  return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
}

/** "1.2M tokens": every token the turns sent or got back. */
export const usageLabel = (u: TurnUsage): string => `${compactCount(usageTotal(u))} tokens`;

/** The share of those tokens read back from the prompt cache, which count far less against a plan's limits: "96%". */
export const cachedShare = (u: TurnUsage): string => `${usageTotal(u) ? Math.round((u.cacheRead / usageTotal(u)) * 100) : 0}%`;

/** "96% from cache: 41k new, 1.1M from cache, 12k written to cache, 3.2k out; $0.42 at API prices". */
export function usageDetail(u: TurnUsage): string {
  const parts = [`${compactCount(u.input)} new`, `${compactCount(u.cacheRead)} from cache`, `${compactCount(u.cacheWrite)} written to cache`, `${compactCount(u.output)} out`];
  return `${cachedShare(u)} from cache: ${parts.join(", ")}` + (u.costUsd !== undefined ? `; $${u.costUsd < 0.01 ? u.costUsd.toFixed(4) : u.costUsd.toFixed(2)} at API prices` : "");
}
