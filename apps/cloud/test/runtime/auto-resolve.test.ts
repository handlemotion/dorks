import { describe, expect, it } from "vite-plus/test";
import { autoResolveHours, DEFAULT_AUTO_RESOLVE_HOURS, resolveReason, type ResolveCandidate } from "../../src/runtime/autoResolve";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const w = (over: Partial<ResolveCandidate> = {}): ResolveCandidate => ({ state: "idle", queued: 0, needs_you: null, last_activity_at: NOW - HOUR, auto_resolved_at: null, ...over });
const pr = (state: "open" | "merged" | "closed", source = "auto") => ({ state, source });

describe("auto-resolve", () => {
  it("resolves a settled worker whose own PRs all merged or closed, at once", () => {
    expect(resolveReason(w(), [pr("merged")], 24, NOW)).toBe("pr_merged");
    expect(resolveReason(w({ state: "sleeping" }), [pr("closed")], 24, NOW)).toBe("pr_closed");
    expect(resolveReason(w(), [pr("closed"), pr("merged")], 24, NOW)).toBe("pr_merged");
  });

  it("keeps a worker with an open PR, one still working, queued or waiting on the owner", () => {
    expect(resolveReason(w({ last_activity_at: NOW - 100 * HOUR }), [pr("merged"), pr("open")], 24, NOW)).toBeNull();
    expect(resolveReason(w({ state: "working" }), [pr("merged")], 24, NOW)).toBeNull();
    expect(resolveReason(w({ queued: 1 }), [pr("merged")], 24, NOW)).toBeNull();
    expect(resolveReason(w({ needs_you: "Which plan?" }), [pr("merged")], 24, NOW)).toBeNull();
  });

  it("resolves a worker with nothing open only after the dork's threshold; a PR it only watches does not count", () => {
    expect(resolveReason(w({ last_activity_at: NOW - 23 * HOUR }), [], 24, NOW)).toBeNull();
    expect(resolveReason(w({ last_activity_at: NOW - 24 * HOUR }), [], 24, NOW)).toBe("idle");
    expect(resolveReason(w({ last_activity_at: NOW - 7 * HOUR }), [pr("open", "manual")], 6, NOW)).toBe("idle");
  });

  it("does nothing when off, or for a worker the owner brought back", () => {
    expect(resolveReason(w(), [pr("merged")], 0, NOW)).toBeNull();
    expect(resolveReason(w({ auto_resolved_at: NOW - HOUR }), [pr("merged")], 24, NOW)).toBeNull();
  });

  it("reads a stored threshold, out of range as the default", () => {
    expect(autoResolveHours(null)).toBe(DEFAULT_AUTO_RESOLVE_HOURS);
    expect(autoResolveHours(0)).toBe(0);
    expect(autoResolveHours(48)).toBe(48);
    expect(autoResolveHours(-1)).toBe(DEFAULT_AUTO_RESOLVE_HOURS);
    expect(autoResolveHours(10_000)).toBe(DEFAULT_AUTO_RESOLVE_HOURS);
  });
});
