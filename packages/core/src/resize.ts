import { MACHINE_MEMORY_GB, oneSizeUp, type MachineType } from "@dorks/shared";
import { ladder, sizeIndex, SIZE_SPECS, type LimitsView, type PolicyInput } from "./theseus/index.ts";

// Grow on demand (docs/resize.md), the parts the Worker and the bridge share: which sizes a build's boxes may move between, which
// commands are worth a bigger machine before they start, and what the time on each size costs. The resize itself is theseus
// (./theseus): its controller in the Worker, its sampler and decision engine in the bridge.

/** A build's settings that decide how its boxes resize (BuildView). */
export interface GrowSetting {
  machineType: MachineType;
  growOnDemand: boolean;
  /** null: one size above `machineType`. */
  maxMachineType: MachineType | null;
}

export interface GrowPolicy {
  /** Off when the build turned it off, or when no size above the build's is available. */
  enabled: boolean;
  /** The build's size: a box never goes below it. */
  min: MachineType;
  /** The largest size a box may reach: the build's ceiling, or below it when the Boat plan lacks the sizes above. */
  max: MachineType;
  /** The sizes a box may be on, smallest first. */
  rungs: MachineType[];
  /** Sizes under the build's ceiling that the Boat plan does not include, with Boat's reason: they are skipped, never tried. */
  unavailable: { size: MachineType; reason: string }[];
}

/**
 * The sizes a build's boxes may move between. The build's size is the floor. The ceiling is the build's own, one size up by default,
 * and never a size the member's Boat plan does not include (`limits`: Boat's GET /limits through theseus' limitsView; null when it
 * could not be read, and then Boat refuses the size at resume time and the box comes back on the size it had).
 */
export function growPolicy(build: GrowSetting, limits: Pick<LimitsView, "machineTypes"> | null): GrowPolicy {
  const min = build.machineType;
  const asked = build.maxMachineType ?? oneSizeUp(min);
  const ceiling = sizeIndex(asked) < sizeIndex(min) ? min : asked;
  const wanted = ladder(min, ceiling);
  const plan = limits?.machineTypes ?? null;
  // The build's own size always counts: the box already runs on it.
  const rungs = plan ? wanted.filter((s) => s === min || plan.some((t) => t.type === s && t.available)) : wanted;
  const unavailable = wanted.filter((s) => !rungs.includes(s)).map((size) => ({ size, reason: plan?.find((t) => t.type === size)?.reason ?? "not in the Boat plan" }));
  const max = rungs.at(-1) ?? min;
  return { enabled: build.growOnDemand && max !== min, min, max, rungs, unavailable };
}

/** Resizes one box may make in any 24 hours. Each costs one Boat start, and the account's start limits are shared with every wake. */
export const RESIZES_PER_DAY = 8;

/**
 * theseus' policy for a worker's box. The budget and the start reserve keep resizes inside Boat's start limits; a resize never pays
 * for an extra start. theseus never shrinks a worker by itself (the 24 h idle time): a worker's box goes back to the build's size
 * when it sleeps, which costs no start of its own.
 */
export const theseusPolicy = (p: GrowPolicy): PolicyInput => ({
  minSize: p.min,
  maxSize: p.max,
  maxResizesPerDay: RESIZES_PER_DAY,
  cooldownSec: 120,
  startReserve: 10,
  payForStarts: false,
  shrink: { afterIdleMin: 24 * 60 },
  timeouts: { checkpointSec: 15, stopSec: 180, resumeSec: 120 },
});

export type HeavyKind = "install" | "typecheck" | "test" | "build" | "browser";
/** What a heavy step should have before it starts. The small size (4 GB) is the one that runs out during these. */
export const HEAVY_MEMORY_GB = 8;

const WRAPPERS = /^(?:sudo|time|nice|exec|command|env|timeout\s+\S+|npx(?:\s+(?:-y|--yes))?|pnpm\s+(?:exec|dlx)|bunx|yarn\s+dlx|uv\s+run|poetry\s+run|doppler\s+run\s+--|xvfb-run(?:\s+-a)?)\s+/;
const SCRIPT: [HeavyKind, RegExp][] = [
  ["install", /^(?:ci|i|install|add|rebuild)$/],
  ["typecheck", /type-?check|^tsc$|^check$|^lint:types$/],
  ["test", /test|e2e|spec|playwright|cypress/],
  ["build", /build|compile|bundle/],
];
const TOOL: [HeavyKind, RegExp][] = [
  [
    "install",
    /^(?:pip3?\s+install|uv\s+(?:sync|pip\s+install)|poetry\s+install|bundle\s+install|composer\s+install|cargo\s+(?:build|install|check|clippy)|go\s+(?:build|mod\s+download)|mvn\s|gradlew?\s|\.\/gradlew\s|docker\s+(?:build|compose\s+build))/,
  ],
  ["browser", /^(?:playwright|puppeteer|chromium|chromium-browser|google-chrome\S*|chrome|cypress)\b/],
  ["typecheck", /^(?:tsc|tsgo|vue-tsc|mypy|pyright)\b/],
  ["test", /^(?:vitest|jest|pytest|mocha|rspec|ava|vp\s+test|cargo\s+test|go\s+test|python3?\s+-m\s+pytest)\b/],
  ["build", /^(?:next\s+build|vite\s+build|vp\s+(?:build|pack|check)|turbo\s|nx\s|webpack|rollup|esbuild|wrangler\s+(?:deploy|build))\b/],
];
/** Options of npm, pnpm, yarn and bun that take a value, so the word after them is not the script. */
const VALUE_FLAGS = new Set(["--filter", "-F", "-C", "--dir", "--prefix", "--cwd", "-w", "--workspace"]);

function scriptKind(words: string[]): HeavyKind | null {
  const rest: string[] = [];
  for (let i = 1; i < words.length; i++) {
    const w = words[i]!;
    if (VALUE_FLAGS.has(w)) i++;
    else if (!w.startsWith("-")) rest.push(w);
  }
  if (!rest.length) return words[0] === "yarn" ? "install" : null;
  const script = rest[0] === "run" || rest[0] === "run-script" ? rest[1] : rest[0];
  if (!script) return null;
  if (rest[0] !== "run" && (script === "exec" || script === "dlx" || script === "x")) return heavyKind(rest.slice(1).join(" "));
  return SCRIPT.find(([, re]) => re.test(script))?.[0] ?? null;
}

function heavyKind(part: string): HeavyKind | null {
  let cmd = part.trim().replace(/^[({]\s*/, "");
  for (let before = ""; before !== cmd;) {
    before = cmd;
    cmd = cmd.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, "").replace(WRAPPERS, "");
  }
  const words = cmd.split(/\s+/);
  if (/^(?:npm|pnpm|yarn|bun)$/.test(words[0] ?? "")) return scriptKind(words);
  return TOOL.find(([, re]) => re.test(cmd))?.[0] ?? null;
}

/**
 * Whether a shell command is one of the steps that run a small box out of memory (an install, a typecheck, a test suite, a build,
 * a headless browser), read from how each part of the command line starts: `git commit -m "fix npm test"` is not one. The bridge
 * asks for a machine with `minMemoryGB` before such a step starts, rather than have the box die in the middle of it.
 */
export function heavyStep(command: string): { kind: HeavyKind; minMemoryGB: number } | null {
  for (const part of command.split(/&&|\|\||[;\n|]/)) {
    const kind = heavyKind(part);
    if (kind) return { kind, minMemoryGB: HEAVY_MEMORY_GB };
  }
  return null;
}

/** The smallest of `rungs` with at least `gb` of memory, or null when none has. */
export const sizeWithMemory = (gb: number, rungs: readonly MachineType[]): MachineType | null => rungs.find((s) => MACHINE_MEMORY_GB[s] >= gb) ?? null;

/** What Boat charges for `seconds` on a size (its price list; `small` is half of `default`, `large` twice: checked against /usage). */
export const machineDollars = (size: MachineType, seconds: number) => (seconds / 3600) * SIZE_SPECS[size].dollarsPerHour;

export interface SizeUsage {
  size: MachineType;
  seconds: number;
  dollars: number;
}

/** Time and cost per size, smallest first, from the spans a box ran on each (`endedAt` null: still running at `now`). */
export function usageBySize(spans: readonly { size: MachineType; startedAt: number; endedAt: number | null }[], now: number): SizeUsage[] {
  const seconds = new Map<MachineType, number>();
  for (const s of spans) seconds.set(s.size, (seconds.get(s.size) ?? 0) + Math.max(0, ((s.endedAt ?? now) - s.startedAt) / 1000));
  return [...seconds].sort(([a], [b]) => sizeIndex(a) - sizeIndex(b)).map(([size, secs]) => ({ size, seconds: Math.round(secs), dollars: machineDollars(size, secs) }));
}
