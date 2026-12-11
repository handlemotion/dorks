import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { prepare } from "../src/events";
import { acpUsage, ClaudeTurnUsage, CodexTurnUsage, TurnUsageMeter, type TurnTotals } from "../src/usage";

const total = (n: number): TurnTotals => ({ input: n, output: n, cacheRead: n, cacheWrite: 0 });

describe("TurnUsageMeter", () => {
  afterEach(() => vi.useRealTimers());

  it("sends the first total at once, then the newest one once the wait is over, and none twice", () => {
    vi.useFakeTimers();
    const sent: unknown[] = [];
    const meter = new TurnUsageMeter((raw) => sent.push(raw), 5000);
    meter.set(total(1));
    expect(sent).toEqual([{ type: "system", subtype: "turn_usage", usage: total(1) }]);
    meter.set(total(2));
    meter.set(total(3));
    expect(sent).toHaveLength(1); // within the wait: held
    vi.advanceTimersByTime(5000);
    expect(sent).toEqual([expect.anything(), { type: "system", subtype: "turn_usage", usage: total(3) }]);
    vi.advanceTimersByTime(6000);
    meter.set(total(3)); // unchanged: not sent again
    expect(sent).toHaveLength(2);
  });

  it("sends nothing after the turn ended, and hands back the last total", () => {
    vi.useFakeTimers();
    const sent: unknown[] = [];
    const meter = new TurnUsageMeter((raw) => sent.push(raw), 5000);
    meter.set(total(1));
    meter.set(total(9));
    expect(meter.end()).toEqual(total(9));
    vi.advanceTimersByTime(60_000);
    expect(sent).toHaveLength(1);
    expect(meter.end()).toBeNull();
  });

  it("sends no empty total", () => {
    const sent: unknown[] = [];
    new TurnUsageMeter((raw) => sent.push(raw), 0).set(total(0));
    expect(sent).toEqual([]);
  });

  it("goes out on the event stream as the bridge's own line, with only the totals", () => {
    const line = { type: "system", subtype: "turn_usage", usage: { ...total(4), costUsd: 0.5, extra: "x" } };
    expect(prepare(line)).toEqual({ type: "system", subtype: "turn_usage", usage: { ...total(4), costUsd: 0.5 } });
    expect(prepare({ type: "system", subtype: "turn_usage", usage: { input: 1 } })).toBeNull();
  });
});

describe("ClaudeTurnUsage", () => {
  const start = (id: string, usage: object, parent: string | null = null, model = "claude-opus-5-5") => ({
    type: "stream_event",
    event: { type: "message_start", message: { id, model, usage } },
    parent_tool_use_id: parent,
  });
  const delta = (usage: object, parent: string | null = null) => ({ type: "stream_event", event: { type: "message_delta", delta: {}, usage }, parent_tool_use_id: parent });
  const assistant = (id: string, usage: object, parent: string | null = null, model = "claude-opus-5-5") => ({
    type: "assistant",
    message: { id, model, usage, content: [] },
    parent_tool_use_id: parent,
  });

  it("counts each model call once, at its largest figures, and prices it at list prices", () => {
    const u = new ClaudeTurnUsage();
    expect(u.note(start("m1", { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 }))).toBe(true);
    expect(u.note({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "x" } } })).toBe(false);
    // The same call again, as each of its content blocks arrives, then its final output count.
    expect(u.note(assistant("m1", { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200 }))).toBe(false);
    expect(u.note(delta({ output_tokens: 50 }))).toBe(true);
    expect(u.total()).toEqual({ input: 100, output: 50, cacheRead: 1000, cacheWrite: 200, costUsd: expect.any(Number) });
    // Opus 5.5: $4 in, $20 out, $0.20 cache reads, cache writes at 1.25x input.
    expect(u.total().costUsd).toBeCloseTo((100 * 4 + 50 * 20 + 1000 * 0.2 + 200 * 5) / 1e6, 9);
    // A second call of the turn adds to it.
    u.note(start("m2", { input_tokens: 10, output_tokens: 1 }));
    u.note(delta({ output_tokens: 5 }));
    expect(u.total()).toMatchObject({ input: 110, output: 55 });
  });

  it("counts a subagent's calls, which arrive whole, beside the main conversation's stream", () => {
    const u = new ClaudeTurnUsage();
    u.note(start("m1", { input_tokens: 10, output_tokens: 1 }));
    u.note(assistant("sub1", { input_tokens: 7, output_tokens: 3 }, "toolu_1", "claude-sonnet-5-5"));
    u.note(delta({ output_tokens: 20 })); // the main conversation's, not the subagent's
    expect(u.total()).toMatchObject({ input: 17, output: 23 });
  });

  it("leaves the cost out when a model has no list price, and starts over on a new turn", () => {
    const u = new ClaudeTurnUsage();
    u.note(assistant("m1", { input_tokens: 5, output_tokens: 5 }, null, "some-future-model"));
    expect(u.total()).toEqual({ input: 5, output: 5, cacheRead: 0, cacheWrite: 0 });
    expect(u.note(assistant("x", { input_tokens: 5, output_tokens: 5 }, null, "<synthetic>"))).toBe(false);
    u.reset();
    expect(u.total()).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
  });
});

describe("CodexTurnUsage", () => {
  const breakdown = (n: number) => ({ totalTokens: 1200 * n, inputTokens: 1000 * n, cachedInputTokens: 800 * n, cacheWriteInputTokens: 0, outputTokens: 200 * n, reasoningOutputTokens: 50 * n });
  const report = (n: number) => ({ total: breakdown(n), last: breakdown(1), modelContextWindow: null });

  it("is the thread's totals less those when the turn began", () => {
    const u = new CodexTurnUsage();
    // A resumed thread: its first report already holds seven earlier calls, and only the last one is this turn's.
    expect(u.note(report(8))).toEqual({ input: 200, output: 200, cacheRead: 800, cacheWrite: 0 });
    expect(u.note(report(9))).toEqual({ input: 400, output: 400, cacheRead: 1600, cacheWrite: 0 });
    u.endTurn();
    expect(u.note(report(10))).toEqual({ input: 200, output: 200, cacheRead: 800, cacheWrite: 0 });
    expect(u.note({})).toBeNull();
  });
});

describe("acpUsage", () => {
  it("reads a prompt reply's usage, thinking counted as output", () => {
    expect(acpUsage({ totalTokens: 660, inputTokens: 120, outputTokens: 30, thoughtTokens: 10, cachedReadTokens: 500 })).toEqual({ input: 120, output: 40, cacheRead: 500, cacheWrite: 0 });
    expect(acpUsage(undefined)).toBeNull();
    expect(acpUsage({ used: 5, size: 10 })).toBeNull(); // a context-window report is not what was spent
  });
});
