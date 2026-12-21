import type { ResizeConfig, ResizeReply, ResizeRequest, ResizeStep } from "@dorks/shared";
import type { Sample } from "@dorks/core/theseus";
import { errTag, type Log } from "../redact";
import type { Transport } from "../transport";
import { bootId, checkpointPath, readCheckpoint, removeCheckpoint, writeCheckpoint, type Checkpoint } from "./checkpoint";
import { HeavyGate } from "./heavy";
import { ResizeWatcher } from "./watcher";

/** What a checkpoint saves besides the machine's own facts: what the bridge knows of the turn. */
export interface TurnFacts {
  turn: boolean;
  text?: string;
  sessionId?: string;
}

export interface ResizeDeps {
  transport: Pick<Transport, "resize">;
  stateDir: string;
  log: Log;
  /** True while a turn is running (or being recovered/continued): the memory watcher stays quiet while idle. */
  busy?: () => boolean;
  /** Tests: samples to watch instead of /proc. */
  sampler?: { read(now: number): Sample };
  now?: () => number;
  /** Tests: how long a hook waits for the machine to stop. */
  hookWaitMs?: number;
}

/**
 * Grow on demand, the bridge's side (docs/resize.md): the settings from configure, the watcher and the heavy-step check that ask for
 * a bigger machine, the checkpoint file, and the hold on new messages between a `checkpoint` command and its `restore`.
 */
export class ResizeCoordinator {
  private cfg: ResizeConfig | null = null;
  private held = false;
  readonly file: string;
  readonly gate: HeavyGate;
  private readonly watcher: ResizeWatcher;
  /** Asks the Worker for a resize; null when it gave no answer. */
  readonly ask: (req: ResizeRequest) => Promise<ResizeReply | null>;

  constructor(private d: ResizeDeps) {
    this.file = checkpointPath(d.stateDir);
    const ask = (this.ask = async (req: ResizeRequest): Promise<ResizeReply | null> => (await d.transport.resize(req)) ?? null);
    this.watcher = new ResizeWatcher({ config: () => this.cfg, ask, log: d.log, held: () => this.held, busy: d.busy, sampler: d.sampler, now: d.now });
    this.gate = new HeavyGate({ config: () => this.cfg, ask, log: d.log, held: () => this.held, now: d.now, waitMs: d.hookWaitMs });
  }

  /** From each configure. Absent or off: nothing is watched or asked. */
  configure(cfg: ResizeConfig | undefined) {
    this.cfg = cfg?.enabled ? cfg : null;
    if (this.cfg) this.watcher.start();
    else this.watcher.stop();
  }

  /** A size above the one the box is on exists for it: asking to grow can help. */
  get canGrow() {
    return !!this.cfg?.enabled && this.cfg.size !== this.cfg.max;
  }

  /** The size the box is on, as the last configure (or resize) said. */
  get size() {
    return this.cfg?.size ?? null;
  }

  /** New messages wait while true. */
  get holding() {
    return this.held;
  }

  /** The checkpoint a bridge that just started found on disk (the box was resized under the last one), or null. */
  found(): Checkpoint | null {
    const cp = readCheckpoint(this.file, (this.d.now ?? Date.now)());
    if (!cp) this.clear(); // a stale or broken file must not speak at a later start
    return cp;
  }

  /** The command and request the box was stopped under, for a checkpoint. */
  step(): ResizeStep | undefined {
    return this.gate.step();
  }

  /**
   * Starts holding and saves the checkpoint (fsynced). A disk that refuses is logged: the box stops anyway, and the Worker's own
   * record of the turn is what is left.
   */
  checkpoint(direction: "grow" | "shrink", to: Checkpoint["to"], facts: TurnFacts) {
    this.held = true;
    const step = this.gate.step();
    try {
      writeCheckpoint(this.file, {
        v: 1,
        at: (this.d.now ?? Date.now)(),
        bootId: bootId(),
        direction,
        to,
        turn: facts.turn,
        ...(facts.text ? { text: facts.text } : {}),
        ...(step ? { step } : {}),
        ...(facts.sessionId ? { sessionId: facts.sessionId } : {}),
      });
    } catch (e) {
      this.d.log("could not write the resize checkpoint:", errTag(e));
    }
  }

  /** The resize ended on this machine: nothing was lost. Releases a held hook with "allow" and stops holding. */
  restore(resized: boolean, size: ResizeConfig["size"]) {
    this.held = false;
    this.clear();
    this.gate.release();
    if (!resized) return;
    if (this.cfg) this.cfg = { ...this.cfg, size };
    this.watcher.noteResize("grow");
  }

  /** Deletes the file once it was acted on. */
  clear() {
    try {
      removeCheckpoint(this.file);
    } catch {
      /* a file that stays is read again at the next start: the agent hears the continuation twice at worst */
    }
  }

  stop() {
    this.watcher.stop();
    this.gate.release();
  }
}
