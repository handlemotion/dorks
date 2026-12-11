import { AgentBase, type AgentCapabilities, type AgentContext } from "./agent";
import { ATTACHED } from "./claude";
import { errTag } from "./redact";
import { Transcript } from "./transcript";
import { TurnUsageMeter, type TurnTotals } from "./usage";

/** The autonomy briefing as the agent reads it: a system reminder ahead of the turn's text. */
export const systemReminder = (context: string) => `<system-reminder>\n${context}\n</system-reminder>`;

/**
 * An agent the bridge runs turn by turn (Codex, OpenCode, Antigravity), where Claude Code's own hooks and queue are not there to do it:
 * the messages that wait for a turn go in as one, the first turn of a session carries the briefing (hook.sessionStart), and when a turn
 * ends the done gate (hook.stop) may send it back once with a reason, which becomes the next turn. A subclass speaks its CLI's protocol:
 * it starts a turn, steers one when it can, and reports each turn's end with `endTurn`.
 */
export abstract class TurnRunner extends AgentBase {
  protected readonly out: Transcript;
  /** The turn running now (the messages it was started with), or null. */
  protected current: string | null = null;
  /** Settles once the turn being started has been handed to the agent (or failed to start): a steer waits for it. */
  protected starting: Promise<void> | null = null;
  protected startedAt = 0;
  /** The session had the briefing; cleared when a compaction drops it. */
  protected briefed = false;
  private queue: string[] = [];
  /** Messages steered into the running turn, for a resend if the agent dies before it ends. */
  private steered: string[] = [];
  private finishing = false;
  /** The turn running now was started by the done gate (Claude Code's `stop_hook_active`): it is not sent back again. */
  private continuing = false;
  /** The running turn's tokens so far, for agents that report them (`spent`): sent as it grows, and on the turn's result. */
  private readonly meter: TurnUsageMeter;

  constructor(
    ctx: AgentContext,
    /** The agent's name in log lines and notes. */
    protected readonly name: string,
    private readonly can: AgentCapabilities,
  ) {
    super(ctx);
    this.out = new Transcript((e) => ctx.host.onRaw(e), ctx.redactor);
    this.meter = new TurnUsageMeter((e) => ctx.host.onRaw(e));
  }

  /** What the running turn has spent so far, as its agent reports it. Outside a turn it is nobody's. */
  protected spent(total: TurnTotals) {
    if (this.current !== null && !this.finishing) this.meter.set(total);
  }

  /** Hands a turn to the agent: the messages as one text, and the briefing for a session's first turn. */
  protected abstract startTurn(text: string, briefing: string | null): Promise<void>;

  /** Stops the running turn the agent's own way; it then ends through `endTurn`. */
  protected abstract stopTurn(): Promise<void>;

  /** Stops the running turn. What waits for the next turn is taken out unread, so nothing starts after the Stop. */
  async interrupt(): Promise<string[]> {
    const unread = this.queue.splice(0);
    if (unread.length && this.current === null && !this.finishing) this.goIdle();
    await this.stopTurn();
    return unread;
  }

  /** Puts a message into the running turn; false when it cannot (it is queued for the next turn instead). Agents with `steering`. */
  protected steer(_text: string): Promise<boolean> {
    return Promise.resolve(false);
  }

  /** Whether a turn can start now (beyond being ready, alive and between turns). */
  protected canStart() {
    return this.ready;
  }

  async sendUserMessage(text: string) {
    if (!this.alive) throw new Error(`${this.name} is not running`);
    if (this.can.steering && this.current !== null && !this.finishing) {
      await this.starting;
      if (this.current !== null && !this.finishing) {
        try {
          if (await this.steer(text)) return void this.steered.push(text);
        } catch (e) {
          this.ctx.log(`${this.name}: steer missed the turn, queued instead:`, errTag(e)); // the turn ended meanwhile
        }
      }
    }
    this.queue.push(text);
    this.idle = false; // busy from the moment it is queued, so a restart waits for it (waitIdle) instead of dropping it
    await this.pump();
  }

  /**
   * Starts the next turn. Everything that waited goes in as one: messages sent while the agent worked (and a done-gate reason with what
   * came while the turn ended), so it never answers them one by one, late.
   */
  protected async pump() {
    if (!this.canStart() || !this.alive || this.current !== null || this.finishing || !this.queue.length) return;
    const text = this.queue.splice(0).join("\n\n");
    this.current = text;
    this.idle = false;
    this.startedAt = Date.now();
    let started!: () => void;
    this.starting = new Promise<void>((resolve) => (started = resolve));
    try {
      const brief = !this.briefed;
      this.briefed = true;
      const briefing = brief ? await this.ctx.host.sessionContext().catch(() => null) : null;
      await this.startTurn(this.can.images ? text : this.withoutImages(text), briefing);
    } finally {
      started();
      this.starting = null;
    }
  }

  private withoutImages(text: string) {
    return text.replace(ATTACHED, (_all, name: string) => `[${name.trim() || "image"}: attached, but ${this.name} takes text only]`);
  }

  /** The turn ended: its result, then the done gate, then the next turn or idle. */
  protected async endTurn(o: { failed: boolean; text: string; durationMs?: number }) {
    if (this.finishing) return;
    this.finishing = true;
    this.out.result({ failed: o.failed, text: o.text, durationMs: o.durationMs ?? Date.now() - this.startedAt, sessionId: this.sessionId, usage: this.meter.end() });
    const turn = { stop_hook_active: this.continuing, last_assistant_message: this.out.lastText };
    this.current = null;
    this.steered = [];
    this.startedAt = 0;
    this.out.lastText = "";
    this.continuing = false;
    if (!o.failed && this.sessionId) {
      const reason = await this.ctx.host.turnFinished(this.sessionId, turn).catch(() => null);
      if (reason) {
        this.queue.unshift(reason);
        this.continuing = true;
      }
    }
    this.finishing = false;
    if (!this.queue.length) this.goIdle();
    else void this.pump();
  }

  /** The turn was cut short without a result of its own (the process it ran in was restarted): it ends as interrupted, ungated. */
  protected abortTurn() {
    if (this.current !== null) {
      this.out.result({ failed: true, text: "interrupted", durationMs: Date.now() - this.startedAt, sessionId: this.sessionId, usage: this.meter.end() });
      this.current = null;
      this.steered = [];
      this.continuing = false;
    }
    if (!this.queue.length) this.goIdle();
  }

  private goIdle() {
    this.idle = true;
    this.out.idle();
    this.settle();
  }

  /** The messages the agent was given and never answered. */
  protected pending(): string[] {
    return [this.current, ...this.steered, ...this.queue].filter((s): s is string => s !== null);
  }

  protected exitWith(code: number | null) {
    this.exit({ code, pending: this.pending() });
  }
}
