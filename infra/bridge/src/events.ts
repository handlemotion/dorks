import { INTERRUPTED_CALL, type FromBridge } from "@dorks/shared";
import type { Outbox } from "./outbox";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined);

const CLIP = 16 * 1024;
/** Hard cap for one event as sent; the backend rejects a single event over 256 KB (`event_too_large`) and a rejected event blocks the stream. */
export const MAX_EVENT_BYTES = 200 * 1024;
const clipTo = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const clipDeep = (v: unknown, n = CLIP): unknown => {
  if (typeof v === "string") return clipTo(v, n);
  if (Array.isArray(v)) return v.map((x) => clipDeep(x, n));
  const o = obj(v);
  return o ? Object.fromEntries(Object.entries(o).map(([k, x]) => [k, clipDeep(x, n)])) : v;
};
const size = (v: unknown) => JSON.stringify(v).length;

/** Shrinks an oversized event: clip every string harder until it fits, finally a stub. Assistant text is only touched past the cap. */
function capSize(m: Json): Json {
  if (size(m) <= MAX_EVENT_BYTES) return m;
  for (const n of [64 * 1024, 16 * 1024, 4 * 1024, 1024]) {
    const c = clipDeep(m, n) as Json;
    if (size(c) <= MAX_EVENT_BYTES) return c;
  }
  return { type: m.type, truncated: true };
}

const isTextDelta = (raw: Json) => {
  const e = obj(raw.event);
  return raw.type === "stream_event" && e?.type === "content_block_delta" && obj(e.delta)?.type === "text_delta" && typeof obj(e.delta)?.text === "string";
};

const TASK_SUBTYPES = new Set(["task_started", "task_progress", "task_updated", "task_notification"]);
const text = (v: unknown, n: number) => (typeof v === "string" ? clipTo(v, n) : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/**
 * A task line (a subagent or background command running beside the turn) cut down to what the chat shows. Never its prompt, output
 * file or result: those carry the task's whole input and output, and paths. `task_updated` keeps only a status change, flattened.
 */
function task(m: Json): Json | null {
  const status = m.subtype === "task_updated" ? obj(m.patch)?.status : m.status;
  if (m.subtype === "task_updated" && typeof status !== "string") return null;
  const usage = obj(m.usage);
  const out: Json = {
    type: "system",
    subtype: m.subtype,
    task_id: text(m.task_id, 128),
    tool_use_id: text(m.tool_use_id, 128),
    description: text(m.description, 200),
    subagent_type: text(m.subagent_type, 64),
    task_type: text(m.task_type, 32),
    is_backgrounded: typeof m.is_backgrounded === "boolean" ? m.is_backgrounded : undefined,
    status: text(status, 32),
    last_tool_name: text(m.last_tool_name, 64),
    summary: text(m.summary, 300),
    usage: usage ? { total_tokens: num(usage.total_tokens), tool_uses: num(usage.tool_uses), duration_ms: num(usage.duration_ms) } : undefined,
  };
  return JSON.parse(JSON.stringify(out)) as Json; // drops the undefined fields
}

/** A `system` line as it goes out, or null to drop it. */
function prepareSystem(m: Json): Json | null {
  // init carries cwd, tools, mcp servers, env-derived info: send only what the backend uses.
  if (m.subtype === "init") return { type: "system", subtype: "init", session_id: m.session_id, ...(typeof m.model === "string" ? { model: m.model.slice(0, 64) } : {}) };
  if (m.subtype === "session_state_changed") return { type: "system", subtype: "session_state_changed", state: m.state };
  if (typeof m.subtype === "string" && TASK_SUBTYPES.has(m.subtype)) return task(m);
  // The running turn's total so far (usage.ts), the bridge's own line.
  if (m.subtype === "turn_usage") {
    const usage = turnUsageOf(m.usage);
    return usage ? { type: "system", subtype: "turn_usage", usage } : null;
  }
  return null;
}

/**
 * Decides what of the CLI's stream-json goes to the backend. The server-side normalizer (packages/core/src/normalize.ts) only reads:
 * system init/session_state_changed/task_* and turn_usage, stream message_start + text deltas, assistant, user (tool_result), result, rate_limit_event.
 * Everything else (hook/status/api_retry chatter, thinking and input_json deltas, content_block_start/stop...) is dropped here:
 * it would cost a mutation arg + a bseq for nothing. Returns null to drop.
 */
export function prepare(raw: unknown): Json | null {
  const m = obj(raw);
  if (!m) return null;
  switch (m.type) {
    case "system":
      return prepareSystem(m);
    case "stream_event": {
      const e = obj(m.event);
      if (e?.type === "message_start") return { type: "stream_event", event: { type: "message_start", message: { id: obj(e.message)?.id } } };
      return isTextDelta(m) ? m : null;
    }
    case "assistant":
    case "user": {
      // Tool inputs/results can be huge and the backend previews a few KB: clip those. Text is kept whole; thinking is unused.
      const msg = obj(m.message);
      // `tool_use_result` is the tool's full structured output (whole files, full stdout): the backend never reads it.
      const { tool_use_result: _drop, ...rest } = m;
      if (!Array.isArray(msg?.content)) return capSize(rest);
      const content = (msg.content as unknown[])
        .filter((b) => obj(b)?.type !== "thinking" && obj(b)?.type !== "redacted_thinking")
        .map((b) => {
          const blk = obj(b);
          return blk?.type === "tool_use" || blk?.type === "tool_result" ? (clipDeep(blk) as Json) : b;
        });
      return capSize({ ...rest, message: { ...msg, content } });
    }
    case "result":
      return slimResult(m);
    case "rate_limit_event":
      return capSize(m);
    default:
      return null;
  }
}

/** A turn's tokens and cost (@dorks/shared `turnUsage`): what the bridge adds to a result as `turn_usage`. */
export type UsageTotals = { input: number; output: number; cacheRead: number; cacheWrite: number; costUsd: number };

/**
 * Claude Code's `modelUsage` summed over its models: the running totals of the CLI process, subagents and its own side calls included
 * (a result's `usage` holds only the main conversation's calls). Null when the result has none.
 */
export function usageTotals(modelUsage: unknown): UsageTotals | null {
  const models = obj(modelUsage);
  if (!models) return null;
  const t: UsageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0 };
  for (const u of Object.values(models).map(obj)) {
    if (!u) continue;
    t.input += num(u.inputTokens) ?? 0;
    t.output += num(u.outputTokens) ?? 0;
    t.cacheRead += num(u.cacheReadInputTokens) ?? 0;
    t.cacheWrite += num(u.cacheCreationInputTokens) ?? 0;
    t.costUsd += num(u.costUSD) ?? 0;
  }
  return t;
}

/** What a turn spent: the totals now less those at the last turn's end. A total that went down is a new process's: all of it is this turn's. */
export function usageSince(now: UsageTotals, before: UsageTotals | null): UsageTotals {
  const keys = ["input", "output", "cacheRead", "cacheWrite", "costUsd"] as const;
  if (!before || keys.some((k) => now[k] < before[k])) return now;
  return Object.fromEntries(keys.map((k) => [k, k === "costUsd" ? Math.round((now[k] - before[k]) * 1e6) / 1e6 : now[k] - before[k]])) as UsageTotals;
}

function turnUsageOf(v: unknown): Json | undefined {
  const u = obj(v);
  const n = (k: string) => num(u?.[k]);
  if (!u || [n("input"), n("output"), n("cacheRead"), n("cacheWrite")].some((x) => x === undefined)) return undefined;
  return { input: n("input"), output: n("output"), cacheRead: n("cacheRead"), cacheWrite: n("cacheWrite"), ...(n("costUsd") !== undefined ? { costUsd: n("costUsd") } : {}) };
}

/** A turn's result, without the CLI's own usage and cost lines: only the turn's totals the bridge worked out (`turn_usage`). */
function slimResult(m: Json): Json {
  const usage = turnUsageOf(m.turn_usage);
  return {
    type: "result",
    subtype: m.subtype,
    is_error: m.is_error,
    duration_ms: m.duration_ms,
    result: typeof m.result === "string" ? clipTo(m.result, CLIP) : undefined,
    session_id: m.session_id,
    // Why the turn ended: an aborted one (a Stop, or the user's next message cutting it short) is not a failure (s2/normalize.ts).
    ...(typeof m.terminal_reason === "string" ? { terminal_reason: m.terminal_reason } : {}),
    ...(usage ? { turn_usage: usage } : {}),
  };
}

/**
 * Raw CLI lines in, numbered frames out. Consecutive text deltas coalesce into one event (flushed every `deltaBatchMs` or when
 * anything else arrives, so order is preserved). bseq is assigned at emit time and continues from the backend's afterBridgeSeq.
 */
export class EventPipeline {
  private seq = 0;
  private delta: { raw: Json; text: string; key: string } | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Calls the agent started (its own and its subagents') that no result has answered yet. */
  private open = new Set<string>();

  constructor(
    private outbox: Outbox,
    private deltaBatchMs: number,
  ) {}

  /** Last assigned bseq. */
  get lastSeq() {
    return this.seq;
  }

  /** Continue numbering from the backend's stored seq (a fresh box restarts at 0). Never moves backwards. */
  continueFrom(afterBridgeSeq: number) {
    this.seq = Math.max(this.seq, afterBridgeSeq);
  }

  /** Renumbering after the backend's expected seq fell outside the replay window. */
  setSeq(n: number) {
    this.seq = n;
  }

  ingest(raw: unknown) {
    const m = prepare(raw);
    if (!m) return;
    if (isTextDelta(m)) {
      const e = obj(m.event)!;
      const key = `${String(m.parent_tool_use_id ?? "")}|${String(e.index ?? "")}`;
      const text = obj(e.delta)!.text as string;
      if (this.delta && this.delta.key !== key) this.flushDelta();
      if (this.delta) this.delta.text += text;
      else this.delta = { raw: m, text, key };
      if (this.delta.text.length > 64 * 1024) this.flushDelta(true); // keep any single event far below the backend's cap
      else this.timer ??= setTimeout(() => this.flushDelta(true), this.deltaBatchMs);
      return;
    }
    this.flushDelta();
    // A turn's result with calls still unanswered (a Stop, or a subagent cut off): they end with it, or the chat shows them running.
    if (m.type === "result") this.closeOpenCalls();
    this.track(m);
    this.emit(m);
    this.outbox.kick();
  }

  /**
   * Answers every call still open as interrupted: the agent that made them ended (its turn's result, its process exiting or being
   * replaced). Without it a subagent cut off this way reads running forever, since nothing else ever reports its end.
   */
  closeOpenCalls() {
    if (!this.open.size) return;
    this.flushDelta();
    const content = [...this.open].map((id) => ({ type: "tool_result", tool_use_id: id, is_error: true, content: INTERRUPTED_CALL }));
    this.open.clear();
    this.emit({ type: "user", message: { role: "user", content } });
    this.outbox.kick();
  }

  private track(m: Json) {
    if (m.type !== "assistant" && m.type !== "user") return;
    const content = obj(m.message)?.content;
    if (!Array.isArray(content)) return;
    for (const b of content.map(obj)) {
      if (b?.type === "tool_use" && typeof b.id === "string") this.open.add(b.id);
      if (b?.type === "tool_result" && typeof b.tool_use_id === "string") this.open.delete(b.tool_use_id);
    }
  }

  /** Control frames keep their place in the stream: pending text goes out first. */
  control(frame: Exclude<FromBridge, { t: "event" }>, immediate = false) {
    this.flushDelta();
    this.outbox.push(frame);
    if (immediate) this.outbox.flushNow();
  }

  /** Emit any buffered text now. */
  flushDelta(kick = false) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const d = this.delta;
    if (!d) return;
    this.delta = null;
    const e = obj(d.raw.event)!;
    this.emit({ ...d.raw, event: { ...e, delta: { ...obj(e.delta)!, text: d.text } } });
    if (kick) this.outbox.kick();
  }

  private emit(raw: Json) {
    this.outbox.push({ t: "event", bseq: ++this.seq, raw });
  }
}
