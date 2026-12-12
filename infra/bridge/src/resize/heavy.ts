import { heavyStep, sizeWithMemory } from "@dorks/core/resize";
import { ladder } from "@dorks/core/theseus";
import { MACHINE_MEMORY_GB, type ResizeConfig, type ResizeReply, type ResizeRequest, type ResizeStep } from "@dorks/shared";
import { errTag, type Log } from "../redact";

// Grow before a heavy command, not after the box ran out of memory under it (docs/resize.md). Claude Code's PreToolUse hook calls this
// before it answers; the other agents have no hook that runs before a command, so only the watcher (watcher.ts) grows their box.

/** How long a hook waits for the machine to stop under it before the command is let through. */
const WAIT_MS = 15_000;
/** How long a refused grow is not asked for again (the Worker's `retryAfterSec` wins). */
const REFUSED_SEC = 600;
/** The ask itself: the hook has to answer inside Claude Code's own limit (hook-cli.ts). */
const ASK_MS = 2000;
/** A step older than this belongs to a resize that did not happen. */
const STEP_TTL_MS = 2 * 60_000;

export interface HeavyDeps {
  config: () => ResizeConfig | null;
  ask: (req: ResizeRequest) => Promise<ResizeReply | null>;
  log: Log;
  held?: () => boolean;
  now?: () => number;
  waitMs?: number;
}

export class HeavyGate {
  private noAskUntil = 0;
  private remembered: { step: ResizeStep; at: number } | null = null;
  private waiting = new Set<() => void>();
  private readonly now: () => number;

  constructor(private d: HeavyDeps) {
    this.now = d.now ?? (() => Date.now());
  }

  /** The command a grow was asked for, until the machine stops (it goes into the checkpoint) or the resize is over. */
  step(): ResizeStep | undefined {
    const r = this.remembered;
    return r && this.now() - r.at < STEP_TTL_MS ? r.step : undefined;
  }

  /** The resize ended with this process alive, or the bridge is stopping: every held hook is answered. */
  release() {
    this.remembered = null;
    for (const done of [...this.waiting]) done();
  }

  private wait(): Promise<void> {
    return new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiting.delete(done);
        resolve();
      };
      const timer = setTimeout(done, this.d.waitMs ?? WAIT_MS);
      timer.unref();
      this.waiting.add(done);
    });
  }

  private needsGrow(command: string): { kind: string; minMemoryGB: number } | null {
    const cfg = this.d.config();
    if (!cfg?.enabled) return null;
    const heavy = heavyStep(command);
    if (!heavy || MACHINE_MEMORY_GB[cfg.size] >= heavy.minMemoryGB) return null;
    // Only when a size from this one up to the build's largest has the memory: otherwise asking cannot help.
    if (!sizeWithMemory(heavy.minMemoryGB, ladder(cfg.size, cfg.max))) return null;
    return heavy;
  }

  /**
   * Called before a Bash command runs. Resolves when the command may run: at once for most, or after the machine failed to stop under
   * it (15 s) or came back (`release`). It never denies and never throws.
   */
  async before(command: string): Promise<void> {
    try {
      if (this.d.held?.()) return await this.wait(); // the box is already stopping
      const heavy = this.needsGrow(command);
      if (!heavy || this.now() < this.noAskUntil) return;
      const step: ResizeStep = { tool: "Bash", command: command.slice(0, 4000) };
      const reply = await this.ask({ direction: "grow", reason: "heavy_step", detail: heavy.kind, minMemoryGB: heavy.minMemoryGB, step });
      if (reply?.action === "resizing") {
        this.remembered = { step, at: this.now() };
        await this.wait(); // the machine stops under this hook; if it does not, the command runs
        this.noAskUntil = this.now() + 60_000;
        return;
      }
      this.noAskUntil = this.now() + (reply ? (reply.retryAfterSec ?? REFUSED_SEC) : 60) * 1000;
    } catch (e) {
      this.d.log("heavy step check failed:", errTag(e));
    }
  }

  private async ask(req: ResizeRequest): Promise<ResizeReply | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([this.d.ask(req), new Promise<null>((r) => (timer = setTimeout(() => r(null), ASK_MS)))]);
    } catch (e) {
      this.d.log("heavy step: resize request failed:", errTag(e));
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
