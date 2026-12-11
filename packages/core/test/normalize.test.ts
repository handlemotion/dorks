import { describe, expect, it } from "vite-plus/test";
import { clientEvent, emptyView, fold, type Block, type ClientEvent } from "@dorks/shared";
import { createNormalizer } from "../src/normalize";

const bodies = (n: ReturnType<ReturnType<typeof createNormalizer>>) => n.flatMap((x) => (x.kind === "event" ? [x.body] : []));

describe("normalize", () => {
  it("captures the session id and idle", () => {
    const n = createNormalizer();
    expect(n({ type: "system", subtype: "init", session_id: "s1" })).toEqual([{ kind: "session", sessionId: "s1" }]);
    expect(n({ type: "system", subtype: "session_state_changed", state: "idle" })).toEqual([{ kind: "idle" }]);
    expect(n({ type: "system", subtype: "session_state_changed", state: "running" })).toEqual([{ kind: "running" }]);
  });

  it("passes on the running turn's total so far, when whole", () => {
    const n = createNormalizer();
    const usage = { input: 10, output: 5, cacheRead: 100, cacheWrite: 2, costUsd: 0.01 };
    expect(bodies(n({ type: "system", subtype: "turn_usage", usage }))).toEqual([{ type: "turn_usage", usage }]);
    expect(n({ type: "system", subtype: "turn_usage", usage: { input: 1 } })).toEqual([]);
  });

  it("streams text deltas under the in-flight message id", () => {
    const n = createNormalizer();
    n({ type: "stream_event", event: { type: "message_start", message: { id: "m1" } } });
    expect(bodies(n({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } } }))).toEqual([{ type: "assistant_delta", messageId: "m1", text: "Hi" }]);
  });

  it("maps assistant text + tool_use, and tool_result with truncation", () => {
    const n = createNormalizer();
    const a = bodies(
      n({
        type: "assistant",
        message: {
          id: "m1",
          content: [
            { type: "text", text: "ok" },
            { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls -la" } },
          ],
        },
      }),
    );
    expect(a).toEqual([
      { type: "assistant_message", messageId: "m1", text: "ok" },
      { type: "tool_use", toolId: "t1", name: "Bash", summary: "ls -la", input: { command: "ls -la" } },
    ]);
    const r = bodies(n({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "x".repeat(5000) }] } }));
    expect(r[0]).toMatchObject({ type: "tool_result", toolId: "t1", ok: false });
    expect((r[0] as { preview: string }).preview.length).toBeLessThanOrEqual(2049);
  });

  it("ignores subagent chatter and unknown events", () => {
    const n = createNormalizer();
    expect(n({ type: "assistant", parent_tool_use_id: "x", message: { id: "m", content: [{ type: "text", text: "sub" }] } })).toEqual([]);
    expect(n({ type: "weird" })).toEqual([]);
    expect(n("garbage")).toEqual([]);
  });

  it("maps result and rate limits (seconds -> ms)", () => {
    const n = createNormalizer();
    expect(bodies(n({ type: "result", duration_ms: 1234, is_error: false }))).toEqual([{ type: "turn_complete", durationMs: 1234, outcome: "done" }]);
    // The turn's tokens the bridge worked out ride on the turn's end; a partial record is dropped.
    const usage = { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, costUsd: 0.01 };
    expect(bodies(n({ type: "result", duration_ms: 1, is_error: false, turn_usage: usage }))).toEqual([{ type: "turn_complete", durationMs: 1, outcome: "done", usage }]);
    expect(bodies(n({ type: "result", duration_ms: 1, is_error: false, turn_usage: { input: 1 } }))).toEqual([{ type: "turn_complete", durationMs: 1, outcome: "done" }]);
    expect(bodies(n({ type: "result", is_error: true, result: "boom" })).map((b) => b.type)).toEqual(["turn_complete", "error"]);
    expect(bodies(n({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt: 1_800_000_000 } }))).toEqual([{ type: "rate_limited", resetsAt: 1_800_000_000_000 }]);
    expect(bodies(n({ type: "rate_limit_event", rate_limit_info: { status: "allowed" } }))).toEqual([]);
  });
});

describe("background tasks", () => {
  it("folds a background agent's task lines onto the call that started it, across turns", () => {
    const n = createNormalizer();
    const lines = [
      { type: "assistant", message: { id: "m1", content: [{ type: "tool_use", id: "bg", name: "Agent", input: { description: "e2e", run_in_background: true } }] } },
      { type: "assistant", message: { id: "m2", content: [{ type: "tool_use", id: "other", name: "Agent", input: { description: "other" } }] } },
      { type: "system", subtype: "task_started", task_id: "t1", tool_use_id: "bg", is_backgrounded: true },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "bg", content: "Async agent launched successfully." }] } },
      { type: "result", subtype: "success", is_error: false, duration_ms: 1 },
      { type: "system", subtype: "task_progress", task_id: "t1", tool_use_id: "bg", last_tool_name: "Bash", summary: "" },
    ];
    let v = emptyView();
    let seq = 0;
    const apply = (raw: unknown) => {
      for (const x of n(raw)) if (x.kind === "event") v = fold(v, clientEvent.parse({ seq: ++seq, dorkId: "d", ts: 1, ...x.body }) as ClientEvent);
    };
    const task = (id: string) => (v.blocks.find((b) => b.kind === "tool" && b.id === id) as Extract<Block, { kind: "tool" }>).task;
    lines.forEach(apply);
    expect(task("bg")).toEqual({ id: "t1", status: "running", background: true, lastTool: "Bash" });
    expect(task("other")).toBeUndefined();
    // An update names only the task; the notification ends it.
    apply({ type: "system", subtype: "task_updated", task_id: "t1", status: "completed" });
    expect(task("bg")?.status).toBe("done");
    apply({ type: "system", subtype: "task_notification", task_id: "t2", status: "failed" }); // another task's: changes nothing here
    expect(task("bg")?.status).toBe("done");
  });

  it("ends running tasks when the agent exits", () => {
    let v = emptyView();
    const ev = (seq: number, body: object) => clientEvent.parse({ seq, dorkId: "d", ts: 1, ...body }) as ClientEvent;
    v = fold(v, ev(1, { type: "tool_use", toolId: "bg", name: "Agent", summary: "" }));
    v = fold(v, ev(2, { type: "task", taskId: "t1", toolId: "bg", status: "running" }));
    v = fold(v, ev(3, { type: "agent_exited", message: "agent exited" }));
    expect((v.blocks[0] as Extract<Block, { kind: "tool" }>).task?.status).toBe("stopped");
  });
});
