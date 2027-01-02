import type { Usage } from "@dorks/client";
import {
  computeUsagePace,
  formatCountdown,
  formatPaceDetail,
  MONTHLY_WINDOW_MINUTES,
  SESSION_WINDOW_MINUTES,
  WEEKLY_WINDOW_MINUTES,
  type ProviderUsageSnapshot,
  type UsageWindow,
} from "@dorks/shared";
import type { UsageWidgetSnapshot, WidgetUsageProvider, WidgetUsageRing, WidgetUsageTone } from "./types";

const MAX_WIDGET_RINGS = 4;

const clamp01 = (n: number) => Math.min(Math.max(Number.isFinite(n) ? n : 0, 0), 1);

function allWindows(snap: ProviderUsageSnapshot | undefined): UsageWindow[] {
  if (!snap) return [];
  const list: UsageWindow[] = [];
  if (snap.session) list.push(snap.session);
  if (snap.weekly) list.push(snap.weekly);
  for (const group of snap.extra ?? []) {
    if (group.session) list.push(group.session);
    if (group.weekly) list.push(group.weekly);
  }
  return list;
}

function windowTone(used: number, paceTone: "reserve" | "on_track" | "warning" | "deficit" | undefined): WidgetUsageTone {
  if (used >= 0.9 || paceTone === "deficit") return "deficit";
  if (used >= 0.75 || paceTone === "warning") return "warning";
  return "healthy";
}

function compactOutlook(pace: ReturnType<typeof computeUsagePace>, detail: ReturnType<typeof formatPaceDetail> | null, resetsAt: number | undefined, now: number): string | undefined {
  if (pace && detail) {
    if (!pace.willLastToReset) {
      if (pace.etaMs !== null && pace.etaMs > 0) return formatCountdown(pace.etaMs);
      return "Depleted";
    }
    if (detail.tone === "on_track") return "On pace";
    return "Lasts";
  }
  if (resetsAt && resetsAt > now) return formatCountdown(resetsAt - now);
  return undefined;
}

function buildRingFromWindow(opts: {
  id: string;
  provider: WidgetUsageProvider;
  label: string;
  window: string;
  used: number;
  resetsAt?: number;
  windowMinutes: number;
  resetNoun?: "reset" | "renewal";
  now: number;
}): WidgetUsageRing {
  const used = clamp01(opts.used);
  const remainingPercent = Math.round(clamp01(1 - used) * 100);
  const pace = opts.resetsAt ? computeUsagePace({ used, resetsAt: opts.resetsAt, windowMinutes: opts.windowMinutes }, opts.now, opts.windowMinutes) : null;
  const detail = pace ? formatPaceDetail(pace, { resetNoun: opts.resetNoun }) : null;
  const expectedRemainingPercent = pace && pace.expectedUsed >= 0.03 && pace.expectedRemaining > 0.03 && pace.expectedRemaining < 0.97 ? Math.round(pace.expectedRemaining * 100) : undefined;
  const outlook = compactOutlook(pace, detail, opts.resetsAt, opts.now);

  return {
    id: opts.id,
    provider: opts.provider,
    label: opts.label,
    window: opts.window,
    remainingPercent,
    ...(expectedRemainingPercent !== undefined ? { expectedRemainingPercent } : {}),
    tone: windowTone(used, detail?.tone),
    ...(outlook ? { outlook } : {}),
  };
}

function monthEndFrom(since: number): { end: number; minutes: number } {
  const d = new Date(since);
  const end = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
  return { end, minutes: Math.round((end - since) / 60_000) };
}

function computeRings(usage: Usage, now: number): WidgetUsageRing[] {
  const rings: WidgetUsageRing[] = [];
  const cloud = usage.cloud;
  if (cloud?.usedHours !== undefined && cloud.includedHours) {
    rings.push(
      buildRingFromWindow({
        id: "boat-machine",
        provider: "boat",
        label: "Boat",
        window: "30d",
        used: cloud.blocked ? 1 : cloud.usedHours / cloud.includedHours,
        resetsAt: cloud.periodEnd,
        windowMinutes: MONTHLY_WINDOW_MINUTES,
        resetNoun: "renewal",
        now,
      }),
    );
  }
  const runtimeWindow = usage.runtimes ? monthEndFrom(usage.runtimes.since) : undefined;
  for (const kind of usage.runtimes?.kinds ?? []) {
    if (!(kind.billing || kind.minutes > 0) || kind.caps.monthlyMinutes <= 0) continue;
    rings.push(
      buildRingFromWindow({
        id: `runtime-${kind.kind}`,
        provider: kind.kind === "mac" ? "mac" : "simulator",
        label: kind.kind === "mac" ? "Mac" : "Sim",
        window: "30d",
        used: kind.minutes / kind.caps.monthlyMinutes,
        resetsAt: runtimeWindow?.end,
        windowMinutes: runtimeWindow?.minutes ?? MONTHLY_WINDOW_MINUTES,
        resetNoun: "renewal",
        now,
      }),
    );
  }
  return rings;
}

function ringFromUsageWindow(id: string, provider: WidgetUsageProvider, label: string, kind: "session" | "weekly", w: UsageWindow, now: number): WidgetUsageRing {
  return buildRingFromWindow({
    id,
    provider,
    label,
    window: kind === "session" ? "5h" : "7d",
    used: w.used,
    resetsAt: w.resetsAt,
    windowMinutes: w.windowMinutes ?? (kind === "session" ? SESSION_WINDOW_MINUTES : WEEKLY_WINDOW_MINUTES),
    now,
  });
}

function collectClaudeRings(claude: ProviderUsageSnapshot | undefined, now: number): WidgetUsageRing[] {
  const rings: WidgetUsageRing[] = [];
  if (claude?.session) rings.push(ringFromUsageWindow("claude-session", "claude", "Claude", "session", claude.session, now));
  if (claude?.weekly) rings.push(ringFromUsageWindow("claude-weekly", "claude", "Claude", "weekly", claude.weekly, now));
  return rings;
}

function collectGoogleRings(google: ProviderUsageSnapshot | undefined, now: number): { primary: WidgetUsageRing[]; secondary: WidgetUsageRing[] } {
  const primary: WidgetUsageRing[] = [];
  const secondary: WidgetUsageRing[] = [];
  if (!google) return { primary, secondary };

  if (google.weekly) {
    primary.push(ringFromUsageWindow("google-gemini-weekly", "gemini", "Gemini", "weekly", google.weekly, now));
    if (google.session) secondary.push(ringFromUsageWindow("google-gemini-session", "gemini", "Gemini", "session", google.session, now));
  } else if (google.session) {
    primary.push(ringFromUsageWindow("google-gemini-session", "gemini", "Gemini", "session", google.session, now));
  }

  for (const group of google.extra ?? []) {
    const kind = group.weekly ? "weekly" : "session";
    const lead = group.weekly ?? group.session;
    if (!lead) continue;
    primary.push(ringFromUsageWindow(`google-${group.id}-${kind}`, "antigravity", group.label, kind, lead, now));
  }

  return { primary, secondary };
}

/**
 * Builds the compact Battery-style ring snapshot pushed to the iOS Usage widget (up to 4 rings:
 * Claude 5h/7d, Antigravity Gemini + extra pools, and Boat/Compute caps).
 */
export function buildUsageWidgetSnapshot(usage: Usage | undefined, now = Date.now()): UsageWidgetSnapshot {
  if (!usage) return { rings: [] };
  const claudeRings = collectClaudeRings(usage.claude, now);
  const googleRings = collectGoogleRings(usage.google, now);
  const compute = computeRings(usage, now);
  const rings = [...claudeRings, ...googleRings.primary, ...googleRings.secondary, ...compute].slice(0, MAX_WIDGET_RINGS);
  const updatedAt = Math.max(usage.claude?.updatedAt ?? 0, usage.google?.updatedAt ?? 0) || undefined;
  return {
    rings,
    ...(updatedAt ? { updatedAt } : {}),
  };
}

/** Whether any subscription or compute limit has data or is connected. */
export function hasAnyUsage(usage: Usage | undefined): boolean {
  if (!usage) return false;
  const hasRuntime = usage.runtimes?.kinds.some((k) => k.billing || k.minutes > 0) ?? false;
  return !!(usage.claude || usage.google || usage.connected?.claude || usage.connected?.google || usage.cloud || hasRuntime);
}

function isWindowAlert(w: UsageWindow, now: number): boolean {
  if (clamp01(w.used) >= 0.9) return true;
  const pace = computeUsagePace(w, now, w.windowMinutes ?? WEEKLY_WINDOW_MINUTES);
  return !!(pace && !pace.willLastToReset && pace.deltaPercent > 12);
}

function computeUsedValues(usage: Usage): number[] {
  const values: number[] = [];
  if (usage.cloud?.usedHours !== undefined && usage.cloud.includedHours) {
    values.push(clamp01(usage.cloud.usedHours / usage.cloud.includedHours));
  }
  for (const k of usage.runtimes?.kinds ?? []) {
    if ((k.billing || k.minutes > 0) && k.caps.monthlyMinutes > 0) {
      values.push(clamp01(k.minutes / k.caps.monthlyMinutes));
    }
  }
  return values;
}

/** Tightest remaining percentage and deficit-alert status across all active limits. */
export function usageSummaryStats(usage: Usage | undefined, now = Date.now()): { hasAny: boolean; tightestLeft?: number; hasAlert: boolean } {
  if (!usage || !hasAnyUsage(usage)) return { hasAny: false, hasAlert: false };
  const windows = [...allWindows(usage.claude), ...allWindows(usage.google)];
  const usedValues = [...windows.map((w) => clamp01(w.used)), ...computeUsedValues(usage)];
  const hasAlert = !!usage.cloud?.blocked || windows.some((w) => isWindowAlert(w, now));
  const tightestLeft = usedValues.length ? Math.round(clamp01(1 - Math.max(...usedValues)) * 100) : undefined;
  return { hasAny: true, tightestLeft, hasAlert };
}
