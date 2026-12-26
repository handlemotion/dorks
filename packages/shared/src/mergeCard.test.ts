import { describe, expect, it } from "vite-plus/test";
import type { Block } from "./client/fold.ts";
import { livePrOf, mergeCardState, mergeWaits, withLivePrs, withoutSettledCards, type MergeAsk } from "./mergeCard.ts";
import { mergeReadiness } from "./mergeReadiness.ts";

const ask = (over: Partial<MergeAsk> = {}): MergeAsk => ({ status: "pending", ...over });

describe("mergeCardState", () => {
  it("asks while the request waits and the pull request is open, or its record is not known", () => {
    expect(mergeCardState(ask())).toEqual({ kind: "ask" });
    expect(mergeCardState(ask(), { state: "open" })).toEqual({ kind: "ask" });
  });

  it("a pull request merged anywhere settles the card, whatever its own answer was, with who and when", () => {
    const live = { state: "merged" as const, mergedAt: 1_700_000_000_000, mergedBy: "octocat" };
    for (const status of ["pending", "queued", "declined", "failed"] as const) expect(mergeCardState(ask({ status }), live)).toEqual({ kind: "merged", at: live.mergedAt, by: "octocat" });
    // Without a live record (the chat no longer follows the PR), the transcript's own answer and its time stand.
    expect(mergeCardState(ask({ status: "merged", decidedAt: 5 }))).toEqual({ kind: "merged", at: 5 });
    // This device's click in flight does not hide a merge that already happened.
    expect(mergeCardState(ask(), live, { merging: true }).kind).toBe("merged");
  });

  it("closed without merging says closed, and a reopened pull request asks again only while the request still waits", () => {
    expect(mergeCardState(ask(), { state: "closed" })).toEqual({ kind: "closed" });
    expect(mergeCardState(ask({ status: "declined" }), { state: "closed" })).toEqual({ kind: "closed" });
    expect(mergeCardState(ask(), { state: "open" }).kind).toBe("ask");
    expect(mergeCardState(ask({ status: "declined" }), { state: "open" }).kind).toBe("dismissed");
    expect(mergeCardState(ask({ status: "failed", reason: "no" }), { state: "open" })).toEqual({ kind: "failed", reason: "no" });
  });

  it("a merge in flight is pending, then done or the reason", () => {
    expect(mergeCardState(ask(), { state: "open" }, { merging: true })).toEqual({ kind: "merging" });
    expect(mergeCardState(ask({ status: "queued" }), { state: "open" })).toEqual({ kind: "queued" });
    expect(mergeCardState(ask({ status: "merged" }), { state: "open" }).kind).toBe("merged");
    expect(mergeCardState(ask({ status: "failed", reason: "Required checks are failing." }))).toEqual({ kind: "failed", reason: "Required checks are failing." });
  });

  it("Not now dismisses the card", () => {
    expect(mergeCardState(ask({ status: "declined" }))).toEqual({ kind: "dismissed" });
  });

  it("an older card for a pull request that has a newer card asks nothing, even once the PR merged", () => {
    expect(mergeCardState(ask({ superseded: true }), { state: "open" })).toEqual({ kind: "superseded" });
    expect(mergeCardState(ask({ status: "declined", superseded: true }), { state: "open" })).toEqual({ kind: "superseded" });
    expect(mergeCardState(ask({ status: "replaced" }), { state: "merged" })).toEqual({ kind: "superseded" });
  });

  it("reads a subscription as the live record", () => {
    expect(livePrOf({ state: "merged", headSha: "a", mergedAt: 3, mergedBy: "Ada" })).toEqual({ state: "merged", headSha: "a", mergedAt: 3, mergedBy: "Ada" });
    expect(livePrOf({ state: "open" })).toEqual({ state: "open" });
  });
});

describe("withLivePrs", () => {
  const card = (id: string, n: number, status: MergeAsk["status"] = "pending"): Block => ({
    kind: "merge",
    id,
    requestId: id,
    repo: "o/r",
    number: n,
    url: `https://github.com/O/r/pull/${n}`,
    title: "t",
    sha: "a",
    status,
    at: 0,
  });
  const note: Block = { kind: "notice", id: "n", level: "info", text: "x", at: 0 } as Block;

  it("lays each pull request's record over its cards, far up the thread too, and a merged PR stops waiting on the owner", () => {
    const blocks = [card("old", 210), note, card("new", 211), card("stray", 9)];
    const live = withLivePrs(blocks, [
      { url: "https://github.com/o/r/pull/210", state: "merged", mergedAt: 7, mergedBy: "octocat" },
      { url: "https://github.com/o/r/pull/211", state: "open" },
    ]);
    expect(live.map((b) => (b.kind === "merge" ? b.pr?.state : null))).toEqual(["merged", null, "open", undefined]);
    expect(live.flatMap((b) => (b.kind === "merge" ? [mergeWaits(b)] : []))).toEqual([false, true, true]);
    expect(withoutSettledCards(live)).toEqual(live.slice(1));
    expect(withoutSettledCards(blocks)).toBe(blocks);
    expect(live[1]).toBe(note);
  });

  it("keeps only the cards that still ask", () => {
    const approval = (id: string, status: string) => ({ kind: "approval", id, requestId: id, request: "model", title: "t", status, at: 0 }) as Block;
    const asking = [card("a", 1), approval("p", "pending"), note];
    const settled = (["declined", "queued", "failed", "replaced", "merged"] as const).map((s, i) => card(s, i + 2, s));
    expect(withoutSettledCards([...settled, ...["allowed", "always", "denied", "failed", "replaced"].map((s) => approval(s, s)), ...asking])).toEqual(asking);
  });

  it("returns the same array when there is nothing to lay over", () => {
    const blocks = [card("a", 1), note];
    expect(withLivePrs(blocks, undefined)).toBe(blocks);
    expect(withLivePrs(blocks, [{ url: "https://github.com/o/r/pull/2", state: "open" }])).toBe(blocks);
    expect(withLivePrs([note], [{ url: "https://github.com/o/r/pull/1", state: "open" }])).toHaveLength(1);
  });

  it("a card waits only while it asks", () => {
    expect(mergeWaits({ status: "pending" })).toBe(true);
    expect(mergeWaits({ status: "pending", pr: { state: "closed" } })).toBe(false);
    expect(mergeWaits({ status: "pending", superseded: true })).toBe(false);
    expect(mergeWaits({ status: "declined" })).toBe(false);
  });
});

it("the shared readiness rule holds a merge back when the head moved past the commit the card asked about", () => {
  const facts = { number: 42, state: "open" as const, baseRef: "main", mergeable: true, mergeableState: "clean" as const, checks: { failed: 0, pending: 0 } };
  expect(mergeReadiness([{ ...facts, headSha: "a", askedSha: "a" }]).state).toBe("ready");
  const moved = mergeReadiness([{ ...facts, headSha: "b", askedSha: "a" }]);
  expect(moved.canMerge).toBe(false);
  expect(moved.blockers).toEqual([{ pr: 42, reason: "moved", label: "#42 has new commits since this ask", hard: true }]);
  // A conflict is the more useful thing to say when both hold.
  expect(mergeReadiness([{ ...facts, mergeable: false, mergeableState: "dirty", headSha: "b", askedSha: "a" }]).blockers[0]!.reason).toBe("conflict");
});
