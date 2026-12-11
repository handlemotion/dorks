import { describe, expect, it } from "vite-plus/test";
import { cachedShare, compactCount, sumUsage, usageDetail, usageLabel } from "./usage.ts";

describe("turn usage", () => {
  it("adds up turns, skipping those that reported none", () => {
    expect(sumUsage([undefined])).toBeNull();
    expect(sumUsage([{ input: 10, output: 5, cacheRead: 100, cacheWrite: 20, costUsd: 0.5 }, undefined, { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, costUsd: 0.25 }])).toEqual({
      input: 11,
      output: 6,
      cacheRead: 101,
      cacheWrite: 21,
      costUsd: 0.75,
    });
    // A cost is only summed when every turn has one.
    expect(
      sumUsage([
        { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
        { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, costUsd: 1 },
      ])?.costUsd,
    ).toBeUndefined();
  });

  it("labels the total and the share read from cache", () => {
    expect(compactCount(950)).toBe("950");
    expect(compactCount(8_400)).toBe("8.4k");
    expect(compactCount(85_000)).toBe("85k");
    expect(compactCount(1_200_000)).toBe("1.2M");
    expect(usageLabel({ input: 2_000, output: 8_000, cacheRead: 960_000, cacheWrite: 30_000 })).toBe("1M tokens");
    expect(cachedShare({ input: 2_000, output: 8_000, cacheRead: 960_000, cacheWrite: 30_000 })).toBe("96%");
    expect(cachedShare({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })).toBe("0%");
    expect(usageDetail({ input: 41_000, output: 3_200, cacheRead: 1_100_000, cacheWrite: 12_000, costUsd: 0.4234 })).toBe(
      "95% from cache: 41k new, 1.1M from cache, 12k written to cache, 3.2k out; $0.42 at API prices",
    );
  });
});
