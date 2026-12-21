import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  applyCgroupLimit,
  ladder,
  newEngineState,
  nextUp,
  noteResize,
  REQUEST_RETRY_SEC,
  resolvePolicy,
  sizeFromMemTotalKb,
  step,
  type CgroupFiles,
  type Decision,
  type EngineContext,
  type Policy,
  type Sample,
} from "@dorks/core/theseus";
import type { ResizeConfig, ResizeReply, ResizeRequest } from "@dorks/shared";
import type { Log } from "../redact";
import { errTag } from "../redact";
import { BOAT_WORK_CGROUP, Sampler } from "./sampler";

// theseus' in-box agent (https://github.com/handlemotion/theseus, src/node/agent.ts), run inside the bridge: it needs no install and
// reports over the bridge's own channel. It asks to grow only; a worker's box goes back to its build's size when it sleeps.
// Claude Code also gets a check before each heavy command (heavy.ts). Codex, OpenCode and Antigravity have no pre-tool hook, so this
// watcher is the only thing that grows their box.

const SLOW_MS = 2000;
const FAST_MS = 500;
/** After the Worker said it is resizing: the machine stops soon, and a second ask would only race the first. */
const RESIZING_QUIET_MS = 10 * 60_000;
/** Reasons that mean no bigger machine is coming for a while: the engine is told to stay out of it for the whole wait. */
const CEILING = new Set(["at_max", "size_unavailable", "above_max"]);

/**
 * Tightens a host sample with the Boat work cgroup (`user.slice`), keeping host swap when the host—not the cgroup—is the tighter
 * side. Boat's `ascii-lazyfs` runs as root outside `user.slice` and temporarily eats ~1.5 GB while hydrating; `user.slice` has
 * `memory.swap.max = 0`, so zeroing host swap when `user.slice` still has plenty of headroom makes theseus treat swap as 100% full
 * and grow a 4 GB box during hydration even with ~1.8 GB of free host swap.
 */
export function applyWorkCgroup(host: Sample, files: CgroupFiles, name: string): Sample {
  const limited = applyCgroupLimit(host, files, name);
  const cgroupHeadroomKb = limited.limit ? Math.max(0, limited.limit.maxKb - limited.limit.usedKb) : Infinity;
  if (cgroupHeadroomKb < host.memAvailableKb) return limited;
  return {
    ...limited,
    swapTotalKb: host.swapTotalKb,
    swapFreeKb: host.swapFreeKb,
    ...(limited.limit ? { limit: { ...limited.limit, swap: host.swapTotalKb > 0 } } : {}),
  };
}

function readCgroupFiles(dir: string): CgroupFiles | null {
  const read = (file: string): string | null => {
    try {
      return readFileSync(join(dir, file), "utf8");
    } catch {
      return null;
    }
  };
  const memoryCurrent = read("memory.current");
  const memoryMax = read("memory.max");
  if (memoryCurrent === null || memoryMax === null) return null;
  return {
    memoryCurrent,
    memoryMax,
    memoryStat: read("memory.stat"),
    memorySwapCurrent: read("memory.swap.current"),
    memorySwapMax: read("memory.swap.max"),
    memoryEvents: read("memory.events"),
    memoryPressure: read("memory.pressure"),
    cpuPressure: read("cpu.pressure"),
  };
}

function boatSampler(limitCgroup = BOAT_WORK_CGROUP): { read(now: number): Sample } {
  const host = new Sampler({ limitCgroup: false });
  return {
    read(now: number): Sample {
      const sample = host.read(now);
      const files = readCgroupFiles(limitCgroup);
      return files ? applyWorkCgroup(sample, files, basename(limitCgroup)) : sample;
    },
  };
}

export interface WatcherDeps {
  /** The latest configure's resize settings (they can change with a reconfigure). */
  config: () => ResizeConfig | null;
  ask: (req: ResizeRequest) => Promise<ResizeReply | null>;
  log: Log;
  /** True while the box is being checkpointed: nothing is asked then. */
  held?: () => boolean;
  /** True while a turn is running (or recovering): idle boxes do not grow. */
  busy?: () => boolean;
  /** Tests feed samples; the real one reads /proc and the Boat work cgroup. */
  sampler?: { read(now: number): Sample };
  now?: () => number;
}

export class ResizeWatcher {
  private readonly engine = newEngineState();
  private readonly sampler: { read(now: number): Sample };
  private readonly now: () => number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private ceilingUntil = 0;
  private policyKey = "";
  private policy: Policy | null = null;

  constructor(private d: WatcherDeps) {
    this.sampler = d.sampler ?? boatSampler();
    this.now = d.now ?? (() => Date.now());
  }

  /** Starts the loop when the box may grow; a second call is a no-op. */
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule(SLOW_MS);
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** A resize ended on this machine (the Worker's `restore`): the engine's cooldown starts from it. */
  noteResize(direction: "grow" | "shrink") {
    noteResize(this.engine, this.now(), direction);
  }

  private schedule(ms: number) {
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.loop(), ms);
    this.timer.unref();
  }

  private async loop() {
    let fast = false;
    try {
      const d = await this.tick();
      fast = !!d && (d.view.pressure || d.view.low || d.view.availablePct <= 2 * (this.policy?.grow.availablePct ?? 0));
    } catch (e) {
      this.d.log("resize watcher tick failed:", errTag(e)); // never into the bridge
    }
    this.schedule(fast ? FAST_MS : SLOW_MS);
  }

  private policyFor(cfg: ResizeConfig): Policy {
    const key = `${cfg.min}/${cfg.max}`;
    if (key !== this.policyKey || !this.policy) {
      this.policyKey = key;
      this.policy = resolvePolicy({ minSize: cfg.min, maxSize: cfg.max, shrink: { afterIdleMin: 24 * 60 } });
    }
    return this.policy;
  }

  /** One sample and what it decides. Null when there is nothing to watch: the box may not grow, is at its largest size, is held, or is idle. */
  async tick(): Promise<Decision | null> {
    const cfg = this.d.config();
    if (!cfg?.enabled || this.d.held?.()) return null;
    if (this.d.busy && !this.d.busy()) {
      // Clear carried-over pressure/rate state so idle background spikes (e.g. lazyfs hydration) cannot trip a grow at the start of the next turn.
      this.engine.growSince = null;
      this.engine.cpuSince = null;
      this.engine.recent = [];
      this.engine.prev = null;
      return null;
    }
    const now = this.now();
    const sample = this.sampler.read(now);
    const size = sizeFromMemTotalKb(sample.memTotalKb) ?? cfg.size;
    const policy = this.policyFor(cfg);
    const rungs = ladder(policy.minSize, policy.maxSize);
    if (nextUp(size, rungs) === null) return null;
    // Never a shrink: with no smaller size to move to and shrinking inhibited the engine cannot ask for one.
    const ctx: EngineContext = { current: size, canGrow: now >= this.ceilingUntil, smaller: null, shrinkInhibited: true };
    const decision = step(this.engine, sample, policy, ctx);
    const a = decision.action;
    if (a.kind !== "grow") return decision;
    this.d.log("resize watcher: asking to grow:", a.reason);
    const reply = await this.d.ask({ direction: "grow", reason: a.reason, detail: a.detail.slice(0, 300), urgent: a.urgent }).catch((e) => {
      this.d.log("resize request failed:", errTag(e));
      return null;
    });
    this.noteReply(reply, now);
    return decision;
  }

  /** The Worker's answer decides how long to stay quiet; with none, the engine's own retry time stands. */
  private noteReply(reply: ResizeReply | null, now: number) {
    if (!reply) return;
    if (reply.action === "resizing") {
      this.engine.quietUntil = now + RESIZING_QUIET_MS;
      return;
    }
    const waitSec = reply.retryAfterSec ?? REQUEST_RETRY_SEC;
    this.engine.quietUntil = now + waitSec * 1000;
    if (reply.reason && CEILING.has(reply.reason)) this.ceilingUntil = now + waitSec * 1000;
  }
}
