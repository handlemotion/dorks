import { describe, expect, it } from "vite-plus/test";
import { growPolicy, heavyStep, sizeWithMemory, theseusPolicy, usageBySize } from "../src/resize.ts";
import { limitsView, planResize, resolvePolicy } from "../src/theseus.ts";

// Boat's GET /limits as the $20 plan answers it (read from the real API on 2026-12-12): large is included, xlarge is not.
const PLAN_20 = limitsView({
  canStart: true,
  starts: { minute: { remaining: 12 }, hour: { remaining: 60 }, day: { remaining: 200 } },
  nextStartDollars: 0,
  machineTypes: [
    { type: "small", available: true, reason: null },
    { type: "default", available: true, reason: null },
    { type: "large", available: true, reason: null },
    { type: "xlarge", available: false, reason: "Needs the $100/month plan or higher." },
  ],
});
const build = (machineType: "small" | "default" | "large" | "xlarge", maxMachineType: "small" | "default" | "large" | "xlarge" | null = null, growOnDemand = true) => ({
  machineType,
  maxMachineType,
  growOnDemand,
});

describe("growPolicy", () => {
  it("starts on the build's size and stops one size up by default", () => {
    expect(growPolicy(build("small"), PLAN_20)).toMatchObject({ enabled: true, min: "small", max: "default", rungs: ["small", "default"], unavailable: [] });
    expect(growPolicy(build("default"), PLAN_20)).toMatchObject({ enabled: true, min: "default", max: "large" });
  });

  it("goes as far as the build's own ceiling", () => {
    expect(growPolicy(build("small", "large"), PLAN_20).rungs).toEqual(["small", "default", "large"]);
  });

  it("never goes above what the Boat plan includes: the size is skipped with Boat's reason", () => {
    const p = growPolicy(build("small", "xlarge"), PLAN_20);
    expect(p.max).toBe("large");
    expect(p.unavailable).toEqual([{ size: "xlarge", reason: "Needs the $100/month plan or higher." }]);
    // One size up from large is xlarge, which this plan lacks: nothing to grow to, so it is off, not an error.
    expect(growPolicy(build("large"), PLAN_20)).toMatchObject({ enabled: false, min: "large", max: "large", rungs: ["large"] });
  });

  it("is off when the build turned it off, at the largest size, or with a ceiling under the build's size", () => {
    expect(growPolicy(build("small", null, false), PLAN_20).enabled).toBe(false);
    expect(growPolicy(build("xlarge"), null)).toMatchObject({ enabled: false, max: "xlarge" });
    expect(growPolicy(build("large", "small"), PLAN_20)).toMatchObject({ enabled: false, min: "large", max: "large" });
  });

  it("keeps the build's ceiling when the plan cannot be read: Boat then refuses at resume time", () => {
    expect(growPolicy(build("small", "xlarge"), null).rungs).toEqual(["small", "default", "large", "xlarge"]);
  });

  it("gives theseus a plan that refuses a grow above the plan before anything stops", () => {
    const policy = resolvePolicy(theseusPolicy(growPolicy(build("small", "xlarge"), PLAN_20)));
    const up = planResize({ current: "small", direction: "grow", want: "large", policy, limits: PLAN_20, history: [], now: 0 });
    expect(up).toMatchObject({ ok: true, to: "large" });
    const top = planResize({ current: "large", direction: "grow", policy, limits: PLAN_20, history: [], now: 0 });
    expect(top).toMatchObject({ ok: false, reason: "at_max" });
  });

  it("stops at the per-day budget and when the account is short of starts", () => {
    const policy = resolvePolicy(theseusPolicy(growPolicy(build("small"), PLAN_20)));
    const now = 10 * 3600_000;
    const history = Array.from({ length: policy.maxResizesPerDay }, (_, i) => ({
      at: now - (i + 1) * 600_000,
      from: "small" as const,
      to: "default" as const,
      direction: "grow" as const,
      reason: "low_memory",
      ok: true,
    }));
    expect(planResize({ current: "small", direction: "grow", policy, limits: PLAN_20, history, now, urgent: true })).toMatchObject({ ok: false, reason: "daily_budget" });
    const short = { ...PLAN_20, startsRemaining: { minute: 12, hour: 3, day: 100 } };
    expect(planResize({ current: "small", direction: "grow", policy, limits: short, history: [], now })).toMatchObject({ ok: false, reason: "start_limit" });
  });
});

describe("heavyStep", () => {
  it.each([
    ["pnpm install --frozen-lockfile", "install"],
    ["cd apps/web && npm ci", "install"],
    ["yarn", "install"],
    ["pip install -r requirements.txt", "install"],
    ["pnpm -r typecheck", "typecheck"],
    ["npx tsc --noEmit", "typecheck"],
    ["pnpm --filter @acme/web test -- run", "test"],
    ["CI=1 timeout 300 npm run test:unit", "test"],
    ["bun test", "test"],
    ["pnpm exec vitest run src/a.test.ts", "test"],
    ["pytest -q", "test"],
    ["npm run build", "build"],
    ["next build", "build"],
    ["npx playwright install chromium", "browser"],
    ["google-chrome --headless --screenshot https://example.com", "browser"],
  ])("%s is a heavy %s", (command, kind) => {
    expect(heavyStep(command)).toEqual({ kind, minMemoryGB: 8 });
  });

  it.each([
    "git status",
    'git commit -m "fix npm test and pnpm install"',
    "rg -n vitest package.json",
    "cat tsconfig.json",
    "pnpm run dev",
    "npm view react version",
    "ls node_modules/.bin/tsc",
    "echo build",
  ])("%s is not", (command) => {
    expect(heavyStep(command)).toBeNull();
  });
});

describe("usage", () => {
  it("adds up the time and the cost on each size", () => {
    const h = 3600_000;
    const spans = [
      { size: "small" as const, startedAt: 0, endedAt: 2 * h },
      { size: "default" as const, startedAt: 2 * h, endedAt: 3 * h },
      { size: "small" as const, startedAt: 3 * h, endedAt: null },
    ];
    expect(usageBySize(spans, 4 * h)).toEqual([
      { size: "small", seconds: 3 * 3600, dollars: expect.closeTo(0.054, 5) },
      { size: "default", seconds: 3600, dollars: expect.closeTo(0.036, 5) },
    ]);
  });

  it("finds the smallest size with enough memory", () => {
    expect(sizeWithMemory(8, ["small", "default", "large"])).toBe("default");
    expect(sizeWithMemory(8, ["small"])).toBeNull();
  });
});
