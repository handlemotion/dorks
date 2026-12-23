import type { Log } from "./redact";

// Keeps the user's Artifacts to the dev servers that run. A preview is stored by the Worker when it is shown; nothing there knows when
// its server ends. The bridge does: it probes every port it showed, takes a dead one's preview down, and puts it back (same URL, the
// proxy keeps its port) when the port answers again.

const SWEEP_MS = 15_000;
/** Dead this many sweeps in a row before its preview goes: a dev server that restarts itself keeps it. */
const MISSES = 2;

export interface WatchedPreview {
  port: number;
  title?: string;
  localhost?: boolean;
}

interface Entry extends WatchedPreview {
  misses: number;
  hidden: boolean;
}

export class PreviewWatch {
  private entries = new Map<number, Entry>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private sweeping = false;

  constructor(
    private d: {
      /** The dev server behind this port accepts connections. */
      alive: (port: number) => Promise<boolean>;
      hide: (ports: number[]) => Promise<unknown>;
      show: (p: WatchedPreview) => Promise<unknown>;
      log: Log;
    },
  ) {}

  /** A preview the user's Artifacts lists now. */
  track(p: WatchedPreview) {
    this.entries.set(p.port, { ...p, misses: 0, hidden: false });
  }

  /** The user's Artifacts lists this port now. */
  isListed(port: number) {
    return this.entries.get(port)?.hidden === false;
  }

  start() {
    this.timer ??= setInterval(() => void this.sweep(), SWEEP_MS);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** The service on this port was stopped: its preview goes at once, and whatever listens there next is not shown in its place. */
  async gone(port: number) {
    const e = this.entries.get(port);
    if (!e) return;
    await this.hide([port]);
    if (e.hidden && this.entries.get(port) === e) this.entries.delete(port);
  }

  async sweep() {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const probed = await Promise.all([...this.entries.values()].map(async (e) => ({ e, alive: await this.d.alive(e.port) })));
      const dead: number[] = [];
      for (const { e, alive } of probed) {
        if (this.entries.get(e.port) !== e) continue; // shown again meanwhile
        if (!alive) {
          if (!e.hidden && ++e.misses >= MISSES) dead.push(e.port);
        } else if (e.hidden) {
          await this.show(e);
        } else {
          e.misses = 0;
        }
      }
      if (dead.length) await this.hide(dead);
    } finally {
      this.sweeping = false;
    }
  }

  private async show(e: Entry) {
    try {
      await this.d.show({ port: e.port, title: e.title, localhost: e.localhost });
      e.hidden = false;
      e.misses = 0;
    } catch (err) {
      this.d.log("could not show a preview again:", String((err as Error)?.message ?? err));
    }
  }

  private async hide(ports: number[]) {
    let hidden = true;
    try {
      await this.d.hide(ports);
    } catch (err) {
      hidden = false; // still listed: the next sweeps try again
      this.d.log("could not take previews down:", String((err as Error)?.message ?? err));
    }
    // Read again: a port shown while the call was out is hidden now too, and the next sweep that finds it alive puts it back.
    for (const port of ports) {
      const e = this.entries.get(port);
      if (e) Object.assign(e, { hidden, misses: 0 });
    }
  }
}
