import { describe, expect, it } from "vite-plus/test";
import {
  computeSessionForecast,
  computeUsagePace,
  estimateSessionBurn,
  formatCountdown,
  formatPaceDetail,
  formatUpdatedAgo,
  mergeProviderUsage,
  parseAgyUsageJson,
  parseClaudeRateLimitEvent,
  parseClaudeStatusLineJson,
  pruneExpiredWindows,
  SESSION_WINDOW_MINUTES,
  WEEKLY_WINDOW_MINUTES,
} from "./usagePace.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2027, 0, 2, 14, 35, 0);

describe("usage pacing (CodexBar model)", () => {
  it("computes reserve and lasts-until-reset when spending below linear pace", () => {
    // 4d 7h left out of 7d -> ~38.7% elapsed, only 4% used -> ~34.7% in reserve.
    const resetsAt = NOW + 4 * DAY + 7 * HOUR;
    const pace = computeUsagePace({ used: 0.04, resetsAt, windowMinutes: WEEKLY_WINDOW_MINUTES }, NOW);
    expect(pace).not.toBeNull();
    expect(pace!.willLastToReset).toBe(true);
    expect(pace!.etaMs).toBeNull();
    expect(pace!.stage).toBe("far_behind");
    expect(Math.round(pace!.deltaPercent)).toBe(-35);
    const detail = formatPaceDetail(pace!);
    expect(detail.deltaLabel).toBe("35% in reserve");
    expect(detail.outlookLabel).toBe("Lasts until reset");
    expect(detail.tone).toBe("reserve");
  });

  it("computes deficit and projected run-out countdown when burning ahead of pace", () => {
    // Halfway through the week (3.5d elapsed, 3.5d left), already 75% used -> 25% in deficit, runs out in ~1d 4h.
    const resetsAt = NOW + 3.5 * DAY;
    const pace = computeUsagePace({ used: 0.75, resetsAt, windowMinutes: WEEKLY_WINDOW_MINUTES }, NOW);
    expect(pace).not.toBeNull();
    expect(pace!.willLastToReset).toBe(false);
    expect(pace!.stage).toBe("far_ahead");
    expect(Math.round(pace!.deltaPercent)).toBe(25);
    const detail = formatPaceDetail(pace!);
    expect(detail.deltaLabel).toBe("25% in deficit");
    expect(detail.outlookLabel).toBe("Runs out in 1d 4h");
    expect(detail.tone).toBe("deficit");
  });

  it("reports on-pace within ±2%", () => {
    const resetsAt = NOW + 3.5 * DAY;
    const pace = computeUsagePace({ used: 0.51, resetsAt, windowMinutes: WEEKLY_WINDOW_MINUTES }, NOW);
    expect(pace?.stage).toBe("on_track");
    expect(formatPaceDetail(pace!).deltaLabel).toBe("On pace");
    expect(formatPaceDetail(pace!).tone).toBe("on_track");
  });

  it("returns null for expired or invalid reset windows", () => {
    expect(computeUsagePace({ used: 0.2, resetsAt: NOW - 1000 }, NOW)).toBeNull();
    expect(computeUsagePace({ used: 0.2, resetsAt: NOW + 10 * DAY, windowMinutes: WEEKLY_WINDOW_MINUTES }, NOW)).toBeNull();
    expect(computeUsagePace({ used: 0.2 }, NOW)).toBeNull();
  });

  it("formats countdowns and relative update times cleanly", () => {
    expect(formatCountdown(4 * DAY + 7 * HOUR)).toBe("4d 7h");
    expect(formatCountdown(3 * HOUR + 25 * 60_000)).toBe("3h 25m");
    expect(formatCountdown(42 * 60_000)).toBe("42m");
    expect(formatCountdown(15_000)).toBe("< 1m");
    expect(formatUpdatedAgo(NOW - 20_000, NOW)).toBe("Updated just now");
    expect(formatUpdatedAgo(NOW - 40 * 60_000, NOW)).toBe("Updated 40m ago");
    expect(formatUpdatedAgo(NOW - 3 * HOUR, NOW)).toBe("Updated 3h ago");
  });
});

describe("session-equivalent burn estimator and forecast", () => {
  it("estimates median weekly burn per 5-hour session and forecasts remaining session quotas", () => {
    const weeklyReset = NOW + 4 * DAY + 7 * HOUR;
    const s1Reset = NOW - 10 * HOUR;
    const s2Reset = NOW - 4 * HOUR;
    // Window 1: session 0% -> 50% caused weekly 10% -> 18% (8% / 0.5 = 16% weekly per full session)
    // Window 2: session 10% -> 60% caused weekly 20% -> 27% (7% / 0.5 = 14% weekly per full session)
    // Median = 15% weekly per full session.
    const burn = estimateSessionBurn(
      [
        { at: s1Reset - 4 * HOUR, sessionUsed: 0, sessionResetsAt: s1Reset, weeklyUsed: 0.1, weeklyResetsAt: weeklyReset },
        { at: s1Reset - 1 * HOUR, sessionUsed: 0.5, sessionResetsAt: s1Reset, weeklyUsed: 0.18, weeklyResetsAt: weeklyReset },
        { at: s2Reset - 4 * HOUR, sessionUsed: 0.1, sessionResetsAt: s2Reset, weeklyUsed: 0.2, weeklyResetsAt: weeklyReset },
        { at: s2Reset - 1 * HOUR, sessionUsed: 0.6, sessionResetsAt: s2Reset, weeklyUsed: 0.27, weeklyResetsAt: weeklyReset },
      ],
      NOW + 3 * HOUR,
      NOW,
    );
    expect(burn).toEqual({ medianWeeklyPercentPerWindow: 15, sampleCount: 2 });

    // 96% left / 15% per session = 6.4 session quotas left; 4d 7h = 103h -> floor(103/5) = 20 windows.
    const forecast = computeSessionForecast({ used: 0.04, resetsAt: weeklyReset, windowMinutes: WEEKLY_WINDOW_MINUTES }, burn, NOW);
    expect(forecast).toEqual({
      estimatedSessionQuotasLeft: 6.4,
      windowsUntilReset: 20,
      text: "Est. 6.4 session quotas left · 20 windows until reset",
    });
  });

  it("falls back to windows until reset when burn history is not yet established", () => {
    const weeklyReset = NOW + 4 * DAY + 7 * HOUR;
    const forecast = computeSessionForecast({ used: 0.04, resetsAt: weeklyReset, windowMinutes: WEEKLY_WINDOW_MINUTES }, null, NOW);
    expect(forecast).toEqual({
      estimatedSessionQuotasLeft: null,
      windowsUntilReset: 20,
      text: "20 windows until reset",
    });
  });
});

describe("ToS-compliant CLI usage parsers", () => {
  it("parses real `agy usage --json` output into Gemini and Claude & GPT groups", () => {
    const raw = JSON.stringify({
      status: "SUCCESS",
      num_turns: 0,
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              description: "Models within this group: Gemini Neon, Gemini Carbon",
              buckets: [
                { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.99, reset_time: "2027-01-08T18:22:32Z" },
                { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.95, reset_time: "2027-01-02T19:35:22Z" },
              ],
            },
            {
              name: "Claude and GPT models",
              description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
              buckets: [
                { id: "3p-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.86, reset_time: "2027-01-02T18:56:18Z" },
                { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1 },
              ],
            },
          ],
        },
      },
    });
    const snap = parseAgyUsageJson(raw, NOW);
    expect(snap).not.toBeNull();
    expect(snap!.source).toBe("agy-cli");
    expect(snap!.session?.used).toBeCloseTo(0.05, 5);
    expect(snap!.session?.windowMinutes).toBe(SESSION_WINDOW_MINUTES);
    expect(snap!.weekly?.used).toBeCloseTo(0.01, 5);
    expect(snap!.weekly?.windowMinutes).toBe(WEEKLY_WINDOW_MINUTES);
    expect(snap!.extra).toHaveLength(1);
    expect(snap!.extra![0]!.label).toBe("Claude");
    expect(snap!.extra![0]!.weekly?.used).toBeCloseTo(0.14, 5);
    expect(snap!.extra![0]!.session?.used).toBe(0);
    expect(snap!.extra![0]!.session?.resetsAt).toBeUndefined();
  });

  it("merges Claude stream-json rate_limit_event updates across 5h and 7d windows", () => {
    const fiveHourResetSec = Math.floor((NOW + 3 * HOUR) / 1000);
    const weeklyResetSec = Math.floor((NOW + 4 * DAY) / 1000);

    const s1 = parseClaudeRateLimitEvent(
      { type: "rate_limit_event", rate_limit_info: { rateLimitType: "five_hour", status: "allowed", utilization: 0.22, resetsAt: fiveHourResetSec } },
      undefined,
      NOW,
    );
    expect(s1?.session).toEqual({ used: 0.22, windowMinutes: SESSION_WINDOW_MINUTES, resetsAt: fiveHourResetSec * 1000 });
    expect(s1?.weekly).toBeUndefined();

    const s2 = parseClaudeRateLimitEvent(
      { type: "rate_limit_event", rate_limit_info: { rateLimitType: "seven_day", status: "allowed", utilization: 0.41, resetsAt: weeklyResetSec } },
      s1 ?? undefined,
      NOW + 1000,
    );
    expect(s2?.session?.used).toBe(0.22);
    expect(s2?.weekly).toEqual({ used: 0.41, windowMinutes: WEEKLY_WINDOW_MINUTES, resetsAt: weeklyResetSec * 1000 });
  });

  it("parses Claude statusLine JSON and prunes expired windows", () => {
    const snap = parseClaudeStatusLineJson(
      {
        rate_limits: {
          five_hour: { used_percentage: 34, resets_at: Math.floor((NOW + 2 * HOUR) / 1000) },
          seven_day: { used_percentage: 12, resets_at: Math.floor((NOW + 5 * DAY) / 1000) },
        },
      },
      undefined,
      NOW,
    );
    expect(snap?.session?.used).toBeCloseTo(0.34, 5);
    expect(snap?.weekly?.used).toBeCloseTo(0.12, 5);

    const pruned = pruneExpiredWindows(snap!, NOW + 3 * HOUR);
    expect(pruned?.session).toBeUndefined();
    expect(pruned?.weekly?.used).toBeCloseTo(0.12, 5);

    const merged = mergeProviderUsage(pruned, { session: { used: 0.05, windowMinutes: SESSION_WINDOW_MINUTES, resetsAt: NOW + 8 * HOUR } }, NOW + 3 * HOUR);
    expect(merged.session?.used).toBe(0.05);
    expect(merged.weekly?.used).toBeCloseTo(0.12, 5);
  });
});
