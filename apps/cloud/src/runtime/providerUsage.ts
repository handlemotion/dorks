// Subscription usage snapshots and burn-rate history per personal workspace (credentialOrg) and provider.
// All readings come exclusively from unmodified official agent CLIs:
//   - Claude Code: passive `rate_limit_event` stream-json lines from running workers
//   - Antigravity: `agy usage --json` (zero-token official subcommand) from running workers or an ephemeral NerdContainer
import { estimateSessionBurn, mergeProviderUsage, providerUsageSnapshotSchema, pruneExpiredWindows, type ProviderUsageSnapshot, type UsageHistorySample } from "@dorks/shared";
import type { RuntimeEnv } from "./env";

export type UsageProviderKey = "claude" | "google";

const MAX_HISTORY_ROWS = 120;
const MIN_HISTORY_INTERVAL_MS = 2 * 60_000;
const RESET_SHIFT_MS = 2 * 60_000;

type SnapshotRow = { snapshot: string; updated_at: number };
type HistoryRow = {
  captured_at: number;
  session_used: number | null;
  session_resets_at: number | null;
  weekly_used: number | null;
  weekly_resets_at: number | null;
};

function parseStoredSnapshot(raw: string | undefined): ProviderUsageSnapshot | undefined {
  if (!raw) return undefined;
  try {
    const parsed = providerUsageSnapshotSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function shouldRecordSample(prev: HistoryRow | null, snap: ProviderUsageSnapshot, now: number): boolean {
  if (snap.session === undefined && snap.weekly === undefined) return false;
  if (!prev) return true;
  if (now - prev.captured_at >= MIN_HISTORY_INTERVAL_MS) return true;
  const sUsed = snap.session?.used ?? null;
  const wUsed = snap.weekly?.used ?? null;
  if (sUsed !== null && (prev.session_used === null || Math.abs(sUsed - prev.session_used) >= 0.01)) return true;
  if (wUsed !== null && (prev.weekly_used === null || Math.abs(wUsed - prev.weekly_used) >= 0.01)) return true;
  const sReset = snap.session?.resetsAt ?? null;
  const wReset = snap.weekly?.resetsAt ?? null;
  if (sReset !== null && (prev.session_resets_at === null || Math.abs(sReset - prev.session_resets_at) > RESET_SHIFT_MS)) return true;
  if (wReset !== null && (prev.weekly_resets_at === null || Math.abs(wReset - prev.weekly_resets_at) > RESET_SHIFT_MS)) return true;
  return false;
}

/**
 * Merges an incoming CLI usage reading into the member workspace's stored snapshot and appends a burn-history sample
 * when usage moved or enough time passed. Invalid payloads are ignored cleanly.
 */
export async function recordProviderUsage(env: RuntimeEnv, orgId: string, provider: UsageProviderKey, incoming: unknown, now = Date.now()): Promise<ProviderUsageSnapshot | null> {
  const parsed = providerUsageSnapshotSchema.safeParse(incoming);
  if (!parsed.success) return null;

  const currentRow = await env.DB.prepare("select snapshot, updated_at from provider_usage_snapshots where org_id = ? and provider = ?").bind(orgId, provider).first<SnapshotRow>();
  const merged = mergeProviderUsage(parseStoredSnapshot(currentRow?.snapshot), { ...parsed.data, updatedAt: parsed.data.updatedAt ?? now }, now);

  await env.DB.prepare(
    "insert into provider_usage_snapshots (org_id, provider, snapshot, updated_at) values (?1, ?2, ?3, ?4) on conflict (org_id, provider) do update set snapshot = ?3, updated_at = ?4",
  )
    .bind(orgId, provider, JSON.stringify(merged), now)
    .run();

  const latestHistory = await env.DB.prepare(
    "select captured_at, session_used, session_resets_at, weekly_used, weekly_resets_at from provider_usage_history where org_id = ? and provider = ? order by captured_at desc limit 1",
  )
    .bind(orgId, provider)
    .first<HistoryRow>();

  if (shouldRecordSample(latestHistory, merged, now)) {
    await env.DB.prepare("insert into provider_usage_history (org_id, provider, captured_at, session_used, session_resets_at, weekly_used, weekly_resets_at) values (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
      .bind(orgId, provider, now, merged.session?.used ?? null, merged.session?.resetsAt ?? null, merged.weekly?.used ?? null, merged.weekly?.resetsAt ?? null)
      .run();

    // Keep the history table bounded per (org, provider).
    await env.DB.prepare(
      `delete from provider_usage_history
       where org_id = ?1 and provider = ?2
         and id not in (
           select id from provider_usage_history
           where org_id = ?1 and provider = ?2
           order by captured_at desc
           limit ?3
         )`,
    )
      .bind(orgId, provider, MAX_HISTORY_ROWS)
      .run();
  }

  return merged;
}

/**
 * Reads the member workspace's stored snapshot, drops already-expired windows, and enriches it with the
 * session-equivalent weekly burn rate computed from recorded history.
 */
export async function readProviderUsage(env: RuntimeEnv, orgId: string | null | undefined, provider: UsageProviderKey, now = Date.now()): Promise<ProviderUsageSnapshot | undefined> {
  if (!orgId) return undefined;
  const [snapRow, historyRes] = await Promise.all([
    env.DB.prepare("select snapshot, updated_at from provider_usage_snapshots where org_id = ? and provider = ?")
      .bind(orgId, provider)
      .first<SnapshotRow>()
      .catch(() => null),
    env.DB.prepare("select captured_at, session_used, session_resets_at, weekly_used, weekly_resets_at from provider_usage_history where org_id = ? and provider = ? order by captured_at desc limit ?")
      .bind(orgId, provider, MAX_HISTORY_ROWS)
      .all<HistoryRow>()
      .catch(() => ({ results: [] as HistoryRow[] })),
  ]);

  const stored = parseStoredSnapshot(snapRow?.snapshot);
  if (!stored) return undefined;
  const pruned = pruneExpiredWindows({ ...stored, updatedAt: stored.updatedAt ?? snapRow?.updated_at }, now);
  if (!pruned) return undefined;

  const samples: UsageHistorySample[] = historyRes.results.map((r) => ({
    at: r.captured_at,
    ...(r.session_used !== null ? { sessionUsed: r.session_used } : {}),
    ...(r.session_resets_at !== null ? { sessionResetsAt: r.session_resets_at } : {}),
    ...(r.weekly_used !== null ? { weeklyUsed: r.weekly_used } : {}),
    ...(r.weekly_resets_at !== null ? { weeklyResetsAt: r.weekly_resets_at } : {}),
  }));
  const burn = estimateSessionBurn(samples, pruned.session?.resetsAt, now);
  return {
    ...pruned,
    ...(burn ? { sessionBurnWeeklyPct: burn.medianWeeklyPercentPerWindow, sessionBurnSamples: burn.sampleCount } : {}),
  };
}
