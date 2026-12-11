import { describe, expect, it } from "vite-plus/test";
import { emptyView, foldHistory } from "./client/fold.ts";
import type { ClientEvent } from "./events.ts";
import { titleFromMessage } from "./titles.ts";

describe("titleFromMessage", () => {
  it("is the first line that says something, whole when it fits", () => {
    expect(titleFromMessage("\n  Tighten the new session   prompt spacing\nand more")).toBe("Tighten the new session prompt spacing");
    expect(titleFromMessage("")).toBe("");
  });

  it("cuts a long line at a word, with an ellipsis, never mid-word", () => {
    const line = "Tighten the new session prompt spacing (a marathon of small edits)";
    expect(titleFromMessage(line, 48)).toBe("Tighten the new session prompt spacing (a…");
    expect(titleFromMessage(line, 39)).toBe("Tighten the new session prompt spacing…"); // the cut fell between words; no dangling "("
    expect(titleFromMessage(line, 30)).toBe("Tighten the new session…");
    for (let max = 20; max < line.length; max++) expect(titleFromMessage(line, max).length).toBeLessThanOrEqual(max);
    expect(titleFromMessage(line, line.length)).toBe(line);
  });

  it("cuts one endless word where it must", () => {
    expect(titleFromMessage("x".repeat(200), 10)).toBe(`${"x".repeat(9)}…`);
  });
});

describe("a running turn's usage in the view", () => {
  const ev = (seq: number, body: object) => ({ seq, dorkId: "d", ts: seq, ...body }) as ClientEvent;
  const usage = (n: number) => ({ input: n, output: n, cacheRead: 0, cacheWrite: 0 });

  it("keeps the newest total while the turn runs, and the turn's own total replaces it", () => {
    const running = foldHistory([ev(1, { type: "user_message", text: "go" }), ev(2, { type: "turn_usage", usage: usage(5) }), ev(3, { type: "turn_usage", usage: usage(9) })]);
    expect(running.liveUsage).toEqual(usage(9));
    expect(running.blocks.map((b) => b.kind)).toEqual(["user"]);
    const done = foldHistory([ev(1, { type: "turn_usage", usage: usage(9) }), ev(2, { type: "turn_complete", durationMs: 1, usage: usage(12) })]);
    expect(done.liveUsage).toBeUndefined();
    expect(done.blocks.at(-1)).toMatchObject({ kind: "turn", usage: usage(12) });
    expect(emptyView().liveUsage).toBeUndefined();
  });

  it("keeps the last total on a turn that ends without saying what it spent", () => {
    const v = foldHistory([ev(1, { type: "turn_usage", usage: usage(9) }), ev(2, { type: "turn_complete", durationMs: 1, outcome: "stopped" })]);
    expect(v.blocks.at(-1)).toMatchObject({ kind: "turn", usage: usage(9) });
    expect(v.liveUsage).toBeUndefined();
  });
});
