// What a turn has spent while it still runs. Agents say what a turn cost only when it ends (Claude Code's result), or never (Codex,
// Antigravity), and a first turn can run twenty minutes: the bridge adds up what each agent already reports along the way and sends
// the turn's running total as a transcript line, `system/turn_usage`, a few seconds apart. No model is called for it.
//
// - Claude Code: every model call's `usage` on its stream (`message_start`, `message_delta`) and on each `assistant` line, subagents'
//   included. The cost is an estimate at list prices until the result brings the CLI's own figure.
// - Codex: `thread/tokenUsage/updated`, the thread's totals after each model call. Tokens only.
// - Antigravity: the `usage` on each prompt's reply (ACP), so a turn with steered prompts counts up as each one ends. Its mid-prompt
//   `usage_update` is the context window's fill, not what was spent, and is not read.

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

/** A turn's tokens so far (@dorks/shared `turnUsage`); `costUsd` only when the agent's tokens can be priced. */
export type TurnTotals = { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd?: number };

/** The least time between two `turn_usage` lines. */
export const USAGE_EVERY_MS = 5000;

const tokens = (t: TurnTotals) => t.input + t.output + t.cacheRead + t.cacheWrite;

/**
 * Sends a turn's running total as `system/turn_usage`, at most once every `everyMs`: the first one at once, a later one when the
 * wait is over (the newest total by then), and none that repeats the last one sent.
 */
export class TurnUsageMeter {
  private latest: TurnTotals | null = null;
  private sent = "";
  private sentAt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly emit: (raw: { type: "system"; subtype: "turn_usage"; usage: TurnTotals }) => void,
    private readonly everyMs = USAGE_EVERY_MS,
  ) {}

  /** The running turn's total so far. */
  set(total: TurnTotals) {
    this.latest = total;
    const wait = this.sentAt + this.everyMs - Date.now();
    if (wait <= 0) this.flush();
    else if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), wait);
      this.timer.unref?.();
    }
  }

  /** The turn ended: nothing more is sent for it. Returns the last total it had, or null. */
  end(): TurnTotals | null {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const last = this.latest;
    this.latest = null;
    this.sent = "";
    return last;
  }

  private flush() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const usage = this.latest;
    if (!usage || !tokens(usage)) return;
    const key = JSON.stringify(usage);
    if (key === this.sent) return;
    this.sent = key;
    this.sentAt = Date.now();
    this.emit({ type: "system", subtype: "turn_usage", usage });
  }
}

/**
 * Claude's list prices in USD per million tokens (platform.claude.com pricing, 2026-11): input, output and cache reads. A cache write
 * costs 1.25x the input price when kept five minutes and 2x when kept an hour. A model not listed here is not priced.
 */
const CLAUDE_PRICES: [prefix: string, input: number, output: number, cacheRead: number][] = [
  ["claude-fable-5-2", 8, 40, 0.2],
  ["claude-mythos-5-2", 8, 40, 0.2],
  ["claude-opus-5-6", 4, 20, 0.2],
  ["claude-opus-5-5", 4, 20, 0.2],
  ["claude-sonnet-5-6", 2, 10, 0.1],
  ["claude-sonnet-5-5", 2, 10, 0.1],
  ["claude-haiku-5-5", 0.1, 0.5, 0.01],
];

type Call = { model: string; input: number; output: number; cacheRead: number; cacheWrite: number; cacheWrite1h: number };

function callCost(c: Call): number | undefined {
  const price = CLAUDE_PRICES.find(([prefix]) => c.model.startsWith(prefix));
  if (!price) return undefined;
  const [, input, output, cacheRead] = price;
  const write5m = Math.max(0, c.cacheWrite - c.cacheWrite1h);
  return (c.input * input + c.output * output + c.cacheRead * cacheRead + write5m * input * 1.25 + c.cacheWrite1h * input * 2) / 1e6;
}

/**
 * Adds up a Claude Code turn from its stream-json lines: each model call (a message id) counts once, at the largest figures seen for
 * it, since its start carries the input and its later lines the output so far. Subagents' calls arrive as `assistant` lines.
 */
export class ClaudeTurnUsage {
  private calls = new Map<string, Call>();
  /** The message each conversation (the main one, or a subagent's by its parent call) is streaming. */
  private streaming = new Map<string, string>();

  /** Reads one line; true when it changed the turn's total. */
  note(raw: unknown): boolean {
    const m = obj(raw);
    if (!m) return false;
    const parent = typeof m.parent_tool_use_id === "string" ? m.parent_tool_use_id : "";
    if (m.type === "assistant") {
      const msg = obj(m.message);
      return this.add(msg?.id, msg?.model, msg?.usage);
    }
    if (m.type !== "stream_event") return false;
    const e = obj(m.event);
    if (e?.type === "message_start") {
      const msg = obj(e.message);
      if (typeof msg?.id === "string") this.streaming.set(parent, msg.id);
      return this.add(msg?.id, msg?.model, msg?.usage);
    }
    if (e?.type === "message_delta") return this.add(this.streaming.get(parent), undefined, e.usage);
    return false;
  }

  private add(id: unknown, model: unknown, usage: unknown): boolean {
    const u = obj(usage);
    if (typeof id !== "string" || !id || !u || model === "<synthetic>") return false;
    const c = this.calls.get(id) ?? { model: "", input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 };
    const before = JSON.stringify(c);
    if (typeof model === "string" && model) c.model = model;
    c.input = Math.max(c.input, num(u.input_tokens) ?? 0);
    c.output = Math.max(c.output, num(u.output_tokens) ?? 0);
    c.cacheRead = Math.max(c.cacheRead, num(u.cache_read_input_tokens) ?? 0);
    c.cacheWrite = Math.max(c.cacheWrite, num(u.cache_creation_input_tokens) ?? 0);
    c.cacheWrite1h = Math.max(c.cacheWrite1h, num(obj(u.cache_creation)?.ephemeral_1h_input_tokens) ?? 0);
    this.calls.set(id, c);
    return JSON.stringify(c) !== before;
  }

  /** The turn so far. The cost is left out when a call's model has no list price here. */
  total(): TurnTotals {
    const t: TurnTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let cost: number | undefined = 0;
    for (const c of this.calls.values()) {
      t.input += c.input;
      t.output += c.output;
      t.cacheRead += c.cacheRead;
      t.cacheWrite += c.cacheWrite;
      const price = callCost(c);
      cost = cost === undefined || price === undefined ? undefined : cost + price;
    }
    return { ...t, ...(cost !== undefined && this.calls.size ? { costUsd: Math.round(cost * 1e6) / 1e6 } : {}) };
  }

  /** A new turn starts from nothing. */
  reset() {
    this.calls.clear();
    this.streaming.clear();
  }
}

/** Codex's `TokenUsageBreakdown` as a turn's tokens: its input counts cached tokens too, and its total is input plus output. */
function codexBreakdown(v: unknown): TurnTotals | null {
  const b = obj(v);
  const total = num(b?.totalTokens);
  const output = num(b?.outputTokens);
  if (!b || total === undefined || output === undefined) return null;
  const cacheRead = num(b.cachedInputTokens) ?? 0;
  const cacheWrite = num(b.cacheWriteInputTokens) ?? 0;
  return { input: Math.max(0, total - output - cacheRead - cacheWrite), output, cacheRead, cacheWrite };
}

/**
 * A Codex turn from `thread/tokenUsage/updated`: the thread's totals now, less the totals when the turn began. The first report of
 * a process has nothing before it (a resumed thread's totals hold its earlier turns), so it counts as its own last call.
 */
export class CodexTurnUsage {
  /** The thread's totals at the newest report. */
  private now: TurnTotals | null = null;
  /** The thread's totals when the running turn began. */
  private base: TurnTotals | null = null;

  /** Reads a report's `tokenUsage`; the turn's total so far, or null when it says nothing. */
  note(tokenUsage: unknown): TurnTotals | null {
    const u = obj(tokenUsage);
    const total = codexBreakdown(u?.total);
    if (!total) return null;
    const keys = ["input", "output", "cacheRead", "cacheWrite"] as const;
    if (!this.base || keys.some((k) => total[k] < this.base![k])) {
      const last = codexBreakdown(u?.last) ?? total;
      this.base = {
        input: Math.max(0, total.input - last.input),
        output: Math.max(0, total.output - last.output),
        cacheRead: Math.max(0, total.cacheRead - last.cacheRead),
        cacheWrite: Math.max(0, total.cacheWrite - last.cacheWrite),
      };
    }
    this.now = total;
    const base = this.base;
    return { input: total.input - base.input, output: total.output - base.output, cacheRead: total.cacheRead - base.cacheRead, cacheWrite: total.cacheWrite - base.cacheWrite };
  }

  /** The turn ended: the next one counts from the totals now. */
  endTurn() {
    this.base = this.now;
  }
}

/** An ACP prompt reply's `usage` (its token kinds are counted apart; thinking is output), or null when it has none. */
export function acpUsage(v: unknown): TurnTotals | null {
  const u = obj(v);
  const input = num(u?.inputTokens);
  const output = num(u?.outputTokens);
  if (!u || input === undefined || output === undefined) return null;
  return { input, output: output + (num(u.thoughtTokens) ?? 0), cacheRead: num(u.cachedReadTokens) ?? 0, cacheWrite: num(u.cachedWriteTokens) ?? 0 };
}

export const addUsage = (a: TurnTotals | null, b: TurnTotals): TurnTotals =>
  a ? { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite } : b;
