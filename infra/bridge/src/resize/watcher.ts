import {
  ladder,
  newEngineState,
  nextUp,
  noteResize,
  REQUEST_RETRY_SEC,
  resolvePolicy,
  sizeFromMemTotalKb,
  step,
  type Decision,
  type EngineContext,
  type Policy,
  type Sample,
} from "@dorks/core/theseus";
import type { ResizeConfig, ResizeReply, ResizeRequest } from "@dorks/shared";
import type { Log } from "../redact";
import { errTag } from "../redact";
import { Sampler } from "./sampler";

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

export interface WatcherDeps {
  /** The latest configure's resize settings (they can change with a reconfigure). */
  config: () => ResizeConfig | null;
  ask: (req: ResizeRequest) => Promise<ResizeReply | null>;
  log: Log;
  /** True while the box is being checkpointed: nothing is asked then. */
  held?: () => boolean;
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
    this.sampler = d.sampler ?? new Sampler();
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

  /** One sample and what it decides. Null when there is nothing to watch: the box may not grow, is at its largest size, or is held. */
  async tick(): Promise<Decision | null> {
    const cfg = this.d.config();
    if (!cfg?.enabled || this.d.held?.()) return null;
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
