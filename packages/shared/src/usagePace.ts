import { z } from "zod";

// Provider subscription usage windows, ToS-compliant CLI parsers, and CodexBar-style depletion pacing.
// Never sends synthetic API requests: parsers read only what the unmodified official CLIs emit
// (`claude` stream-json `rate_limit_event` / `statusLine`, and `agy usage --json`).

export const SESSION_WINDOW_MINUTES = 300;
export const WEEKLY_WINDOW_MINUTES = 10_080;
export const MONTHLY_WINDOW_MINUTES = 43_200;
const RESET_TOLERANCE_MS = 2 * 60_000;

export const usageWindowSchema = z.object({
  /** Fraction of the window consumed, 0..1. */
  used: z.number().min(0).max(1),
  /** Epoch ms when the window resets, when known. */
  resetsAt: z.number().int().positive().optional(),
  /** Total window duration in minutes (300 for 5-hour session, 10080 for weekly, etc.). */
  windowMinutes: z.number().int().positive().optional(),
  /** Optional label for a scoped bucket. */
  label: z.string().max(64).optional(),
});
export type UsageWindow = z.infer<typeof usageWindowSchema>;

export const usageWindowGroupSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(64),
  session: usageWindowSchema.optional(),
  weekly: usageWindowSchema.optional(),
});
export type UsageWindowGroup = z.infer<typeof usageWindowGroupSchema>;

export const providerUsageSnapshotSchema = z.object({
  session: usageWindowSchema.optional(),
  weekly: usageWindowSchema.optional(),
  extra: z.array(usageWindowGroupSchema).max(12).optional(),
  /** Subscription tier when reported (e.g. "Pro", "Max", "Ultra"). */
  plan: z.string().max(40).optional(),
  /** Epoch ms when this snapshot was captured. */
  updatedAt: z.number().int().positive().optional(),
  /** Unmodified source that reported this snapshot (e.g. "claude-stream", "agy-cli"). */
  source: z.string().max(40).optional(),
  /** Observed median weekly % burned per full 5-hour session quota (CodexBar SessionEquivalentBurnEstimator). */
  sessionBurnWeeklyPct: z.number().positive().max(100).optional(),
  /** Number of session windows backing `sessionBurnWeeklyPct`. */
  sessionBurnSamples: z.number().int().nonnegative().optional(),
});
export type ProviderUsageSnapshot = z.infer<typeof providerUsageSnapshotSchema>;

export interface UsageHistorySample {
  at: number;
  sessionUsed?: number;
  sessionResetsAt?: number;
  weeklyUsed?: number;
  weeklyResetsAt?: number;
}

export type UsagePaceStage = "on_track" | "slightly_ahead" | "ahead" | "far_ahead" | "slightly_behind" | "behind" | "far_behind";

export interface UsagePace {
  stage: UsagePaceStage;
  /** `actualUsedPercent - expectedUsedPercent` (-100..100). Negative = in reserve, positive = in deficit. */
  deltaPercent: number;
  expectedUsed: number;
  expectedRemaining: number;
  actualUsed: number;
  remaining: number;
  elapsedMs: number;
  timeUntilResetMs: number;
  durationMs: number;
  willLastToReset: boolean;
  /** Projected ms until depletion when `!willLastToReset`; null otherwise. */
  etaMs: number | null;
  speedMultiplierToReset: number | null;
}

export interface UsagePaceDetail {
  deltaLabel: string;
  outlookLabel: string | null;
  text: string;
  tone: "reserve" | "on_track" | "warning" | "deficit";
}

export interface SessionBurnEstimate {
  medianWeeklyPercentPerWindow: number;
  sampleCount: number;
}

export interface SessionForecast {
  estimatedSessionQuotasLeft: number | null;
  windowsUntilReset: number;
  text: string;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));

function stageForDelta(deltaPercent: number): UsagePaceStage {
  const abs = Math.abs(deltaPercent);
  if (abs <= 2) return "on_track";
  if (abs <= 6) return deltaPercent >= 0 ? "slightly_ahead" : "slightly_behind";
  if (abs <= 12) return deltaPercent >= 0 ? "ahead" : "behind";
  return deltaPercent >= 0 ? "far_ahead" : "far_behind";
}

function projectDepletion(actualUsed: number, remaining: number, elapsedMs: number, timeUntilResetMs: number) {
  let etaMs: number | null = null;
  let willLastToReset = false;
  let speedMultiplierToReset: number | null = null;

  if (elapsedMs > 0 && actualUsed > 0) {
    const projectedRemaining = (actualUsed * timeUntilResetMs) / elapsedMs;
    const ratio = projectedRemaining > 0 ? remaining / projectedRemaining : NaN;
    if (remaining > 0 && Number.isFinite(ratio)) speedMultiplierToReset = ratio;
  }

  if (actualUsed >= 1) {
    etaMs = 0;
  } else if (elapsedMs > 0 && actualUsed > 0) {
    const candidate = remaining / (actualUsed / elapsedMs);
    if (candidate >= timeUntilResetMs) willLastToReset = true;
    else etaMs = candidate;
  } else if (elapsedMs > 0) {
    willLastToReset = true;
  }
  return { etaMs, willLastToReset, speedMultiplierToReset };
}

/**
 * Computes CodexBar-style depletion pacing across a timed quota window (5-hour session, 7-day weekly, or monthly period).
 * Returns null when the reset timestamp is missing, already elapsed, or outside the window's duration.
 */
export function computeUsagePace(window: UsageWindow, now = Date.now(), defaultWindowMinutes = WEEKLY_WINDOW_MINUTES): UsagePace | null {
  const resetsAt = window.resetsAt;
  const minutes = window.windowMinutes ?? defaultWindowMinutes;
  if (resetsAt === undefined || !Number.isFinite(resetsAt) || !Number.isFinite(minutes) || minutes <= 0) return null;

  const durationMs = minutes * 60_000;
  const timeUntilResetMs = resetsAt - now;
  if (timeUntilResetMs <= 0 || timeUntilResetMs > durationMs + RESET_TOLERANCE_MS) return null;

  const elapsedMs = Math.min(durationMs, Math.max(0, durationMs - timeUntilResetMs));
  const actualUsed = clamp01(window.used);
  if (elapsedMs === 0 && actualUsed > 0) return null;

  const expectedUsed = clamp01(elapsedMs / durationMs);
  const deltaPercent = (actualUsed - expectedUsed) * 100;
  const remaining = clamp01(1 - actualUsed);
  const projection = projectDepletion(actualUsed, remaining, elapsedMs, timeUntilResetMs);

  return {
    stage: stageForDelta(deltaPercent),
    deltaPercent,
    expectedUsed,
    expectedRemaining: clamp01(1 - expectedUsed),
    actualUsed,
    remaining,
    elapsedMs,
    timeUntilResetMs,
    durationMs,
    ...projection,
  };
}

/** Compact countdown matching CodexBar ("4d 7h", "3h 20m", "42m", "< 1m"). */
export function formatCountdown(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "now";
  if (ms < 60_000) return "< 1m";
  const totalMinutes = Math.round(ms / 60_000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

/** Relative update timestamp ("Updated just now", "Updated 4m ago", "Updated 2h ago"). */
export function formatUpdatedAgo(updatedAt: number, now = Date.now()): string {
  const diff = Math.max(0, now - updatedAt);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return "Updated just now";
  if (mins < 60) return `Updated ${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `Updated ${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `Updated ${days}d ago`;
}

/** Formats CodexBar's reserve/deficit + survival outlook ("34% in reserve · Lasts until reset"). */
export function formatPaceDetail(pace: UsagePace, opts: { resetNoun?: "reset" | "renewal" } = {}): UsagePaceDetail {
  const noun = opts.resetNoun ?? "reset";
  const roundedDelta = Math.round(Math.abs(pace.deltaPercent));
  let deltaLabel: string;
  let tone: UsagePaceDetail["tone"];

  if (pace.stage === "on_track" || roundedDelta === 0) {
    deltaLabel = "On pace";
    tone = "on_track";
  } else if (pace.deltaPercent < 0) {
    deltaLabel = `${roundedDelta}% in reserve`;
    tone = "reserve";
  } else {
    deltaLabel = `${roundedDelta}% in deficit`;
    tone = pace.stage === "slightly_ahead" && pace.actualUsed < 0.9 ? "warning" : "deficit";
  }

  let outlookLabel: string | null = null;
  if (pace.willLastToReset) {
    outlookLabel = `Lasts until ${noun}`;
  } else if (pace.etaMs !== null) {
    const eta = formatCountdown(pace.etaMs);
    outlookLabel = eta === "now" ? "Depleted" : `Runs out in ${eta}`;
  }

  return {
    deltaLabel,
    outlookLabel,
    text: outlookLabel ? `${deltaLabel} · ${outlookLabel}` : deltaLabel,
    tone,
  };
}

type SessionGroup = { resetsAt: number; entries: UsageHistorySample[] };

function isValidReset(at: number, reset: number | undefined, durationMs: number): boolean {
  return reset !== undefined && reset > at && reset - at <= durationMs + RESET_TOLERANCE_MS;
}

function groupSessionSamples(samples: readonly UsageHistorySample[]): SessionGroup[] {
  const sessionMs = SESSION_WINDOW_MINUTES * 60_000;
  const weeklyMs = WEEKLY_WINDOW_MINUTES * 60_000;
  const sorted = [...samples].filter((s) => Number.isFinite(s.at)).sort((a, b) => a.at - b.at);
  const groups: SessionGroup[] = [];
  for (const s of sorted) {
    if (s.sessionUsed === undefined || s.weeklyUsed === undefined) continue;
    if (!isValidReset(s.at, s.sessionResetsAt, sessionMs) || !isValidReset(s.at, s.weeklyResetsAt, weeklyMs)) continue;
    const reset = s.sessionResetsAt!;
    const last = groups[groups.length - 1];
    if (last && Math.abs(last.resetsAt - reset) <= RESET_TOLERANCE_MS) {
      last.entries.push(s);
    } else {
      if (last && last.resetsAt > reset) groups.length = 0;
      groups.push({ resetsAt: reset, entries: [s] });
    }
  }
  return groups;
}

function sessionBurnRatio(g: SessionGroup, isCurrent: boolean): number | null {
  if (g.entries.length < 2) return null;
  const first = g.entries[0]!;
  const last = g.entries[g.entries.length - 1]!;
  if (Math.abs((first.weeklyResetsAt ?? 0) - (last.weeklyResetsAt ?? 0)) > RESET_TOLERANCE_MS) return null;
  const sessionDelta = (last.sessionUsed! - first.sessionUsed!) * 100;
  const weeklyDelta = (last.weeklyUsed! - first.weeklyUsed!) * 100;
  if (sessionDelta < (isCurrent ? 15 : 10) || weeklyDelta <= 0) return null;
  const ratio = (weeklyDelta / sessionDelta) * 100;
  return Number.isFinite(ratio) && ratio > 0 && ratio <= 100 ? ratio : null;
}

/**
 * CodexBar's SessionEquivalentBurnEstimator: estimates how much of the weekly limit one full 5-hour
 * session window consumes, using the median over recent recorded session windows.
 */
export function estimateSessionBurn(samples: readonly UsageHistorySample[], currentSessionResetsAt?: number, now = Date.now()): SessionBurnEstimate | null {
  if (samples.length < 2) return null;
  const groups = groupSessionSamples(samples);
  const ratios: number[] = [];
  for (let i = groups.length - 1; i >= 0 && ratios.length < 7; i--) {
    const g = groups[i]!;
    const isCurrent = currentSessionResetsAt !== undefined && Math.abs(g.resetsAt - currentSessionResetsAt) <= RESET_TOLERANCE_MS && g.resetsAt > now;
    const ratio = sessionBurnRatio(g, isCurrent);
    if (ratio !== null) ratios.push(ratio);
  }
  if (ratios.length < 2) return null;
  ratios.sort((a, b) => a - b);
  const mid = Math.floor(ratios.length / 2);
  const median = ratios.length % 2 === 1 ? ratios[mid]! : (ratios[mid - 1]! + ratios[mid]!) / 2;
  return { medianWeeklyPercentPerWindow: Math.round(median * 100) / 100, sampleCount: ratios.length };
}

/** CodexBar's SessionEquivalentForecast ("Est. 6.3 session quotas left · 20 windows until reset"). */
export function computeSessionForecast(weekly: UsageWindow, burn: SessionBurnEstimate | null, now = Date.now()): SessionForecast | null {
  if (!weekly.resetsAt || weekly.resetsAt <= now) return null;
  const sessionMs = SESSION_WINDOW_MINUTES * 60_000;
  const windowsUntilReset = Math.floor((weekly.resetsAt - now) / sessionMs);
  if (windowsUntilReset < 0) return null;

  const remainingPct = clamp01(1 - weekly.used) * 100;
  let estimated: number | null = null;
  if (burn && burn.medianWeeklyPercentPerWindow > 0 && burn.sampleCount >= 2) {
    const raw = remainingPct / burn.medianWeeklyPercentPerWindow;
    if (Number.isFinite(raw)) estimated = Math.round(Math.min(raw, 999) * 10) / 10;
  }

  const windowsPart = `${windowsUntilReset} ${windowsUntilReset === 1 ? "window" : "windows"} until reset`;
  if (estimated !== null) {
    const estLabel = Number.isInteger(estimated) ? String(estimated) : estimated.toFixed(1);
    const quotaNoun = estimated > 0 && estimated <= 1 ? "session quota" : "session quotas";
    return {
      estimatedSessionQuotasLeft: estimated,
      windowsUntilReset,
      text: `Est. ${estLabel} ${quotaNoun} left · ${windowsPart}`,
    };
  }
  if (windowsUntilReset === 0) return null;
  return { estimatedSessionQuotasLeft: null, windowsUntilReset, text: windowsPart };
}

/** Drops any window whose reset timestamp is already in the past, so expired usage never reads as full. */
export function pruneExpiredWindows(snapshot: ProviderUsageSnapshot, now = Date.now()): ProviderUsageSnapshot | undefined {
  const keep = (w: UsageWindow | undefined): UsageWindow | undefined => {
    if (!w) return undefined;
    if (w.resetsAt !== undefined && w.resetsAt <= now) return undefined;
    return w;
  };
  const session = keep(snapshot.session);
  const weekly = keep(snapshot.weekly);
  const extra = snapshot.extra?.map((g) => ({ ...g, session: keep(g.session), weekly: keep(g.weekly) })).filter((g) => g.session || g.weekly);
  if (!session && !weekly && !extra?.length) return undefined;
  return {
    ...(session ? { session } : {}),
    ...(weekly ? { weekly } : {}),
    ...(extra?.length ? { extra } : {}),
    ...(snapshot.plan ? { plan: snapshot.plan } : {}),
    ...(snapshot.updatedAt ? { updatedAt: snapshot.updatedAt } : {}),
    ...(snapshot.source ? { source: snapshot.source } : {}),
    ...(snapshot.sessionBurnWeeklyPct !== undefined ? { sessionBurnWeeklyPct: snapshot.sessionBurnWeeklyPct } : {}),
    ...(snapshot.sessionBurnSamples !== undefined ? { sessionBurnSamples: snapshot.sessionBurnSamples } : {}),
  };
}

function mergeExtraGroups(base: readonly UsageWindowGroup[] | undefined, incoming: readonly UsageWindowGroup[] | undefined): UsageWindowGroup[] {
  const extraMap = new Map<string, UsageWindowGroup>();
  for (const g of base ?? []) extraMap.set(g.id, g);
  for (const g of incoming ?? []) {
    const existing = extraMap.get(g.id);
    const session = g.session ?? existing?.session;
    const weekly = g.weekly ?? existing?.weekly;
    extraMap.set(g.id, {
      id: g.id,
      label: g.label,
      ...(session ? { session } : {}),
      ...(weekly ? { weekly } : {}),
    });
  }
  return [...extraMap.values()];
}

/** Merges a partial incoming snapshot (e.g. Claude's 5h-only rate_limit_event) into the previous unexpired snapshot. */
export function mergeProviderUsage(prev: ProviderUsageSnapshot | undefined, incoming: ProviderUsageSnapshot, now = Date.now()): ProviderUsageSnapshot {
  const base = prev ? pruneExpiredWindows(prev, now) : undefined;
  const session = incoming.session ?? base?.session;
  const weekly = incoming.weekly ?? base?.weekly;
  const extra = mergeExtraGroups(base?.extra, incoming.extra);
  const plan = incoming.plan ?? base?.plan;
  const source = incoming.source ?? base?.source;
  return {
    ...(session ? { session } : {}),
    ...(weekly ? { weekly } : {}),
    ...(extra.length ? { extra } : {}),
    ...(plan ? { plan } : {}),
    updatedAt: incoming.updatedAt ?? now,
    ...(source ? { source } : {}),
  };
}

// ---------------------------------------------------------------- ToS-compliant CLI parsers

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

function parseResetMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === "string" && value.trim()) {
    const ms = Date.parse(value.trim());
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return undefined;
}

function normalizeFraction(v: unknown): number | undefined {
  const n = num(v);
  if (n === undefined || n < 0) return undefined;
  return clamp01(n > 1 ? n / 100 : n);
}

function agyGroupLabel(name: string, description: string): string {
  const lower = name.toLowerCase();
  if (lower.includes("gemini") && !/\d/.test(name)) return "Gemini";
  const thirdParty = (s: string) => {
    const hasClaude = s.includes("claude");
    const hasGpt = s.includes("gpt") || s.includes("openai");
    if (hasClaude && hasGpt) return "Claude & GPT";
    if (hasClaude) return "Claude";
    if (hasGpt) return "GPT";
    return null;
  };
  const prefix = "models within this group:";
  const descLower = description.toLowerCase();
  if (descLower.startsWith(prefix)) {
    const roster = descLower.slice(prefix.length);
    const parts = roster
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length && parts.every((p) => thirdParty(p) !== null)) {
      const family = thirdParty(roster);
      if (family) return family;
    }
  }
  return thirdParty(lower) ?? (name || "Quota");
}

function agyCadence(bucket: Json): "session" | "weekly" | null {
  const candidates = [str(bucket.window), str(bucket.id), str(bucket.name)].filter(Boolean).map((s) => s.toLowerCase().replaceAll("_", "-"));
  for (const c of candidates) {
    if (c === "5h" || c === "5-hour" || c === "five-hour" || c === "session" || c.endsWith("-5h") || c.includes("five hour")) return "session";
    if (c === "weekly" || c.endsWith("-weekly") || c.includes("weekly")) return "weekly";
  }
  return null;
}

function decodeJsonLine(raw: string): Json | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    return obj(JSON.parse(trimmed));
  } catch {
    const lastLine = trimmed
      .split("\n")
      .reverse()
      .find((l) => l.trim().startsWith("{"));
    if (!lastLine) return undefined;
    try {
      return obj(JSON.parse(lastLine));
    } catch {
      return undefined;
    }
  }
}

function parseAgyGroup(rawGroup: unknown): { label: string; session?: UsageWindow; weekly?: UsageWindow } | null {
  const g = obj(rawGroup);
  if (!g) return null;
  const label = agyGroupLabel(str(g.name) || str(g.displayName), str(g.description));
  const buckets = Array.isArray(g.buckets) ? g.buckets : [];
  let session: UsageWindow | undefined;
  let weekly: UsageWindow | undefined;

  for (const rawBucket of buckets) {
    const b = obj(rawBucket);
    if (!b || b.disabled === true) continue;
    const remaining = normalizeFraction(b.remaining_fraction ?? b.remainingFraction);
    const cadence = agyCadence(b);
    if (remaining === undefined || !cadence) continue;
    const resetsAt = parseResetMs(b.reset_time ?? b.resetTime);
    const win: UsageWindow = {
      used: clamp01(1 - remaining),
      windowMinutes: cadence === "session" ? SESSION_WINDOW_MINUTES : WEEKLY_WINDOW_MINUTES,
      ...(resetsAt ? { resetsAt } : {}),
    };
    if (cadence === "session") session = win;
    else weekly = win;
  }
  return session || weekly ? { label, ...(session ? { session } : {}), ...(weekly ? { weekly } : {}) } : null;
}

function extractAgyPlan(data: Json, root: Json): string | undefined {
  const planObj = obj(data.planInfo ?? data.plan_info ?? root.planInfo);
  const plan = str(planObj?.planShortName ?? planObj?.planDisplayName ?? planObj?.planName ?? data.plan);
  return plan ? plan.slice(0, 40) : undefined;
}

function slugifyGroup(label: string, index: number): string {
  return (
    label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || `group-${index}`
  );
}

function collectAgyGroups(rawGroups: unknown[]): { session?: UsageWindow; weekly?: UsageWindow; extra: UsageWindowGroup[] } {
  let session: UsageWindow | undefined;
  let weekly: UsageWindow | undefined;
  const extra: UsageWindowGroup[] = [];

  for (const rawGroup of rawGroups) {
    const parsed = parseAgyGroup(rawGroup);
    if (!parsed) continue;
    if (parsed.label === "Gemini" && !session && !weekly) {
      session = parsed.session;
      weekly = parsed.weekly;
    } else {
      const id = slugifyGroup(parsed.label, extra.length + 1);
      extra.push({ id, label: parsed.label, ...(parsed.session ? { session: parsed.session } : {}), ...(parsed.weekly ? { weekly: parsed.weekly } : {}) });
    }
  }

  if (!session && !weekly && extra.length) {
    const first = extra.shift()!;
    session = first.session;
    weekly = first.weekly;
  }
  return { session, weekly, extra };
}

/**
 * Parses `agy usage --json` (unmodified official Antigravity CLI, v1.5.22+; zero tokens spent).
 * Follows CodexBar's AntigravityStatusProbe mapping: Gemini Models fill top-level `session`/`weekly`;
 * third-party model groups (Claude & GPT) and versioned model groups land in `extra`.
 */
export function parseAgyUsageJson(raw: string, now = Date.now()): ProviderUsageSnapshot | null {
  const root = decodeJsonLine(raw);
  if (!root) return null;
  const data = obj(obj(root.command)?.data) ?? obj(root.data) ?? root;
  if (!Array.isArray(data.groups) || !data.groups.length) return null;

  const { session, weekly, extra } = collectAgyGroups(data.groups);
  if (!session && !weekly && !extra.length) return null;

  const plan = extractAgyPlan(data, root);
  return {
    ...(session ? { session } : {}),
    ...(weekly ? { weekly } : {}),
    ...(extra.length ? { extra } : {}),
    ...(plan ? { plan } : {}),
    updatedAt: now,
    source: "agy-cli",
  };
}

const CLAUDE_SCOPED_LABELS: Record<string, string> = {
  seven_day_opus: "Opus",
  seven_day_sonnet: "Sonnet",
  seven_day_oauth_apps: "OAuth apps",
};

function claudeBucketFromType(type: string, status: string, used: number, resetsAt: number | undefined, now: number): ProviderUsageSnapshot | null {
  const base: ProviderUsageSnapshot = { updatedAt: now, source: "claude-stream" };
  if (type === "five_hour" || type === "5h" || type === "session") {
    return { ...base, session: { used, windowMinutes: SESSION_WINDOW_MINUTES, ...(resetsAt ? { resetsAt } : {}) } };
  }
  if (type === "seven_day" || type === "7d" || type === "weekly") {
    return { ...base, weekly: { used, windowMinutes: WEEKLY_WINDOW_MINUTES, ...(resetsAt ? { resetsAt } : {}) } };
  }
  if (type.startsWith("seven_day_")) {
    const label = CLAUDE_SCOPED_LABELS[type] ?? type.replace(/^seven_day_/, "").replaceAll("_", " ");
    return { ...base, extra: [{ id: type, label, weekly: { used, windowMinutes: WEEKLY_WINDOW_MINUTES, ...(resetsAt ? { resetsAt } : {}) } }] };
  }
  if (status === "rejected" && resetsAt) {
    const isSession = resetsAt - now <= SESSION_WINDOW_MINUTES * 60_000 + RESET_TOLERANCE_MS;
    return isSession ? { ...base, session: { used: 1, windowMinutes: SESSION_WINDOW_MINUTES, resetsAt } } : { ...base, weekly: { used: 1, windowMinutes: WEEKLY_WINDOW_MINUTES, resetsAt } };
  }
  return null;
}

/**
 * Parses Claude Code's native `stream-json` `rate_limit_event` emitted passively by the unmodified `claude` binary.
 * Merges into `prev` so receiving a 5-hour event keeps the latest 7-day window (and vice versa).
 */
export function parseClaudeRateLimitEvent(raw: unknown, prev?: ProviderUsageSnapshot, now = Date.now()): ProviderUsageSnapshot | null {
  const m = obj(raw);
  const info = m?.type === "rate_limit_event" ? obj(m.rate_limit_info) : undefined;
  if (!info) return null;

  const type = str(info.rateLimitType ?? info.rate_limit_type).toLowerCase();
  const status = str(info.status).toLowerCase();
  const used = normalizeFraction(info.utilization) ?? (status === "rejected" ? 1 : undefined);
  if (used === undefined) return null;

  const incoming = claudeBucketFromType(type, status, used, parseResetMs(info.resetsAt ?? info.resets_at), now);
  return incoming ? mergeProviderUsage(prev, incoming, now) : null;
}

/**
 * Parses Claude Code's native `statusLine` stdin JSON (`rate_limits.five_hour` / `rate_limits.seven_day`),
 * emitted passively by the unmodified `claude` CLI (>= 2.1.80) after each assistant turn.
 */
export function parseClaudeStatusLineJson(raw: unknown, prev?: ProviderUsageSnapshot, now = Date.now()): ProviderUsageSnapshot | null {
  const m = obj(raw);
  const limits = obj(m?.rate_limits);
  if (!limits) return null;

  const readWin = (v: unknown, windowMinutes: number): UsageWindow | undefined => {
    const w = obj(v);
    if (!w) return undefined;
    const used = normalizeFraction(w.used_percentage ?? w.utilization);
    if (used === undefined) return undefined;
    const resetsAt = parseResetMs(w.resets_at ?? w.resetsAt);
    return { used, windowMinutes, ...(resetsAt ? { resetsAt } : {}) };
  };

  const session = readWin(limits.five_hour, SESSION_WINDOW_MINUTES);
  const weekly = readWin(limits.seven_day, WEEKLY_WINDOW_MINUTES);
  if (!session && !weekly) return null;

  return mergeProviderUsage(
    prev,
    {
      ...(session ? { session } : {}),
      ...(weekly ? { weekly } : {}),
      updatedAt: now,
      source: "claude-statusline",
    },
    now,
  );
}
