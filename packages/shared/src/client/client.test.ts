import { describe, expect, it } from "vite-plus/test";
import type { ClientEvent } from "../events.ts";
import { emptyView, fold } from "./fold.ts";

const ev = (seq: number, rest: object): ClientEvent => ({ seq, dorkId: "c", ts: 0, ...rest }) as ClientEvent;

describe("fold", () => {
  it("builds a transcript, streaming then completing a message", () => {
    const events = [
      ev(1, { type: "user_message", text: "hi" }),
      ev(2, { type: "assistant_delta", messageId: "m", text: "Hel" }),
      ev(3, { type: "assistant_delta", messageId: "m", text: "lo" }),
      ev(4, { type: "tool_use", toolId: "t", name: "Bash", summary: "ls" }),
      ev(5, { type: "tool_result", toolId: "t", ok: true, preview: "a b" }),
      ev(6, { type: "assistant_message", messageId: "m", text: "Hello!" }),
      ev(7, { type: "pr_opened", url: "https://github.com/o/r/pull/1", number: 1 }),
    ];
    const v = events.reduce(fold, emptyView());
    expect(v.blocks.map((b) => b.kind)).toEqual(["user", "assistant", "tool", "notice"]);
    expect(v.blocks[1]).toMatchObject({ text: "Hello!", streaming: false });
    expect(v.blocks[2]).toMatchObject({ status: "ok", preview: "a b" });
    expect(v.prUrl).toContain("/pull/1");
  });

  it("ends a turn its agent died under: failed, timed to the death, with no tool left spinning", () => {
    const at = (seq: number, min: number, rest: object) => ({ ...ev(seq, rest), ts: min * 60_000 });
    const v = [
      at(1, 0, { type: "user_message", text: "fix it" }),
      at(2, 1, { type: "tool_use", toolId: "t", name: "Bash", summary: "npx tsc --noEmit" }),
      at(3, 4, { type: "agent_exited", message: "The turn died: it ran out of memory during a typecheck. It was restarted twice and died again." }),
    ].reduce(fold, emptyView());
    expect(v.blocks.map((b) => b.kind)).toEqual(["user", "tool", "turn", "notice"]);
    expect(v.blocks[1]).toMatchObject({ status: "error" });
    expect(v.blocks[2]).toMatchObject({ kind: "turn", outcome: "failed", durationMs: 4 * 60_000, at: 4 * 60_000 });
    expect(v.blocks[3]).toMatchObject({ level: "error", text: "The turn died: it ran out of memory during a typecheck. It was restarted twice and died again." });
    expect(v.lastOutcome).toBe("failed");
  });

  it("an agent that dies between turns ends no turn, and a restarted turn goes on", () => {
    const idle = [ev(1, { type: "user_message", text: "hi" }), ev(2, { type: "agent_exited", message: "The agent stopped unexpectedly (SIGTERM)." })].reduce(fold, emptyView());
    expect(idle.blocks.map((b) => b.kind)).toEqual(["user", "notice"]);
    const carried = [
      ev(1, { type: "user_message", text: "fix it" }),
      ev(2, { type: "tool_use", toolId: "t", name: "Bash", summary: "pnpm test" }),
      ev(3, { type: "turn_recovered", message: "The machine restarted in the middle of the turn. Restarted the agent and carried on (restart 1 of 2)." }),
    ].reduce(fold, emptyView());
    expect(carried.blocks.map((b) => b.kind)).toEqual(["user", "tool", "notice"]); // no turn end: it is still the same turn
    expect(carried.blocks[1]).toMatchObject({ status: "error" }); // the command it was running is gone
    expect(carried.blocks[2]).toMatchObject({ level: "info" });
  });

  it("is idempotent under replay", () => {
    const events = [ev(1, { type: "user_message", text: "a" }), ev(2, { type: "user_message", text: "b" })];
    const once = events.reduce(fold, emptyView());
    const twice = [...events, ...events].reduce(fold, emptyView());
    expect(twice).toEqual(once);
  });
});

describe("calls cut off by a restart", () => {
  // Subagents running when the agent restarted mid-turn: no result ever comes, so they ended when the turn, the agent or the session did.
  const started = [
    ev(1, { type: "user_message", text: "map the send path" }),
    ev(2, { type: "tool_use", toolId: "a1", name: "Agent", summary: "Explore local send path", input: { description: "Explore local send path" } }),
    ev(3, { type: "tool_use", toolId: "c1", name: "Bash", summary: "rg send", parentId: "a1" }),
    ev(4, { type: "tool_use", toolId: "bg", name: "Agent", summary: "e2e", input: { run_in_background: true } }),
    ev(5, { type: "tool_result", toolId: "bg", ok: true, preview: "Async agent launched successfully." }),
    ev(6, { type: "task", taskId: "t1", toolId: "bg", status: "running", background: true }),
    ev(7, { type: "tool_use", toolId: "c2", name: "Read", summary: "x", parentId: "bg" }),
  ];
  const statuses = (events: ClientEvent[]) =>
    Object.fromEntries(events.reduce(fold, emptyView()).blocks.flatMap((b) => (b.kind === "tool" ? [[b.id, b.status]] : [])));

  it.each([
    ["the turn ends", { type: "turn_complete", durationMs: 1, outcome: "failed" }],
    ["the agent goes idle after a restart", { type: "status", state: "idle" }],
  ])("ends them when %s, but not a background agent's", (_when, end) => {
    expect(statuses(started)).toMatchObject({ a1: "running", c1: "running" });
    expect(statuses([...started, ev(8, end)])).toEqual({ a1: "error", c1: "error", bg: "ok", c2: "running" });
  });

  it.each([
    ["the agent exits", { type: "agent_exited", message: "exited" }],
    ["the box sleeps", { type: "status", state: "sleeping" }],
  ])("ends the background agent's calls too when %s", (_when, end) => {
    expect(statuses([...started, ev(8, end)])).toEqual({ a1: "error", c1: "error", bg: "ok", c2: "error" });
  });
});

describe("merge cards", () => {
  const url = "https://github.com/acme/web/pull/42";
  const asked = (seq: number, requestId: string) => ev(seq, { type: "merge_request", requestId, repo: "acme/web", number: 42, url, title: "Sync the ledger", sha: "a".repeat(40) });
  const cards = (events: ClientEvent[]) => events.reduce(fold, emptyView()).blocks.flatMap((b) => (b.kind === "merge" ? [b] : []));

  it("a merge event updates the card already in the thread, whatever its own answer was", () => {
    const merged = { ...ev(9, { type: "pr_merged", url: url.toUpperCase().replace("HTTPS://GITHUB.COM", "https://github.com"), number: 42 }), ts: 42 } as ClientEvent;
    expect(cards([asked(1, "r1")])[0]).toMatchObject({ status: "pending" });
    expect(cards([asked(1, "r1"), merged])[0]).toMatchObject({ status: "merged", decidedAt: 42 });
    // Dismissed, or its own merge failed, then merged somewhere else: still merged.
    expect(cards([asked(1, "r1"), ev(2, { type: "merge_decision", requestId: "r1", status: "declined" }), merged])[0]).toMatchObject({ status: "merged" });
    expect(cards([asked(1, "r1"), ev(2, { type: "merge_decision", requestId: "r1", status: "failed", reason: "x" }), merged])[0]).toMatchObject({ status: "merged" });
    // The card's own late result does not undo it.
    expect(cards([asked(1, "r1"), merged, ev(10, { type: "merge_decision", requestId: "r1", status: "failed", reason: "already merged" })])[0]).toMatchObject({ status: "merged" });
    // Another pull request's merge leaves it alone.
    expect(cards([asked(1, "r1"), ev(9, { type: "pr_merged", url: "https://github.com/acme/web/pull/43", number: 43 })])[0]).toMatchObject({ status: "pending" });
  });

  it("a newer card for the same pull request supersedes the older ones", () => {
    const [old, dismissed, latest] = cards([asked(1, "r1"), asked(2, "r2"), ev(3, { type: "merge_decision", requestId: "r2", status: "declined" }), asked(4, "r3")]);
    expect([old!.superseded, dismissed!.superseded, latest!.superseded]).toEqual([true, true, undefined]);
    expect(dismissed).toMatchObject({ status: "declined" });
    // Replaying the newest request (an event read twice) does not supersede itself.
    expect(cards([asked(1, "r1"), asked(1, "r1")]).at(-1)!.superseded).toBeUndefined();
  });
});
