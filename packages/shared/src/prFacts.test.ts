import { describe, expect, it } from "vite-plus/test";
import { claimMismatch, prClaims, prLiveLine, type PrLive } from "./prFacts.ts";

const short = (m: string) => prClaims(m).map((c) => `${c.ref.repo ? c.ref.repo + "#" : "#"}${c.ref.number} ${c.negated ? "!" : ""}${c.kind}`);

const live = (over: Partial<PrLive> = {}): PrLive => ({
  repo: "handlemotion/dorks",
  number: 826,
  url: "https://github.com/handlemotion/dorks/pull/826",
  title: "Fix it",
  state: "open",
  draft: false,
  mergeable: "clean",
  checks: [{ name: "ci", outcome: "pass" }],
  ci: "passing",
  review: "none",
  headSha: "abcdef0123456789",
  fetchedAt: Date.UTC(2026, 11, 10, 14, 31, 2),
  ...over,
});

describe("prClaims", () => {
  it("gives every PR of a list the state words after it", () => {
    expect(short("PRs #826, #827 and #828 are open.")).toEqual(["#826 open", "#827 open", "#828 open"]);
  });

  it("keeps each clause's words with its own PR", () => {
    expect(short("#827 merged, #826 has merge conflicts.")).toEqual(["#827 merged", "#826 conflicting"]);
  });

  it("carries a PR into the clauses after it, and a bare number into the URL's repository", () => {
    expect(short("PR #42 is open (https://github.com/acme/shop/pull/42), CI is green, ready to merge.")).toEqual(["acme/shop#42 open", "acme/shop#42 passing", "acme/shop#42 ready"]);
  });

  it("applies a header's words to the list items under it", () => {
    expect(short("Open PRs:\n- #826 Fix x (conflicting)\n- #828 Foo\n\nDone.")).toEqual(["#826 conflicting", "#826 open", "#828 open"]);
  });

  it("splits different PRs joined by and, but keeps a list together", () => {
    expect(short("#42 is merged and #43 is open.")).toEqual(["#42 merged", "#43 open"]);
    expect(short("#827 and #828 are open.")).toEqual(["#827 open", "#828 open"]);
  });

  it("reads none and neither as negations", () => {
    expect(short("#61 and #62 are open and green; none have conflicts.")).toContain("#61 !conflicting");
    expect(short("#61 and #62 are open; neither has conflicts.")).toContain("#62 !conflicting");
  });
  it("reads negations", () => {
    expect(short("#7 isn't merged yet. No conflicts on #9.")).toEqual(["#7 !merged", "#9 !conflicting"]);
  });

  it("reads reported speech as a quote, not a claim", () => {
    expect(short("PR #42 isn't ready to merge. The worker said CI was green. GitHub shows the test check failing.")).toEqual(["#42 !ready", "#42 failing"]);
  });

  it("reads a plan, a condition or a question as no claim", () => {
    expect(short("PR #42 conflicts. Want me to send it back to get the tests passing?")).toEqual(["#42 conflicting"]);
    expect(short("#42 can merge once CI is green.")).toEqual([]);
  });

  it("finds no claim in a mention, a plan or a code block", () => {
    expect(short("I started a worker on #12.")).toEqual([]);
    expect(short("0003 is live in production; #7 still has to merge.")).toEqual([]);
    expect(short("```\ngh pr view #12 --json state  # open\n```")).toEqual([]);
  });

  it('reads owner/name#123 and "ready for review" as open, not as mergeable', () => {
    expect(short("handlemotion/dorks#826 is ready for review")).toEqual(["handlemotion/dorks#826 open"]);
  });
});

describe("claimMismatch", () => {
  const claim = (m: string) => prClaims(m)[0]!;

  it("catches the stale report: open and green when GitHub says merged, or conflicting", () => {
    expect(claimMismatch(claim("#826 is open"), live({ state: "merged", mergeable: "unknown" }))).toContain("not open");
    expect(claimMismatch(claim("#826 is ready to merge"), live({ mergeable: "conflicting" }))).toContain("not ready");
    expect(claimMismatch(claim("#826 is green"), live({ ci: "failing", checks: [{ name: "lint", outcome: "fail" }] }))).toContain("not green");
    expect(claimMismatch(claim("#826 isn't merged"), live({ state: "merged" }))).toContain("is merged");
  });

  it("lets a true claim, or one GitHub cannot answer yet, through", () => {
    expect(claimMismatch(claim("#826 is open and green"), live())).toBeNull();
    expect(claimMismatch(claim("#826 has conflicts"), live({ mergeable: "unknown" }))).toBeNull();
    expect(claimMismatch(claim("#826 is green"), live({ ci: "none", checks: [] }))).toBeNull();
  });

  it("never confirms ready with no checks, and refutes it with changes requested", () => {
    expect(claimMismatch(claim("#826 is ready to merge"), live({ ci: "none", checks: [] }))).toBeNull();
    expect(claimMismatch(claim("#826 is ready to merge"), live({ review: "changes_requested" }))).toContain("not ready");
  });
});

describe("prLiveLine", () => {
  it("says the state, mergeability, CI, review, head and read time in one line", () => {
    const line = prLiveLine(
      live({
        mergeable: "conflicting",
        ci: "failing",
        checks: [
          { name: "lint", outcome: "fail" },
          { name: "test", outcome: "pass" },
        ],
      }),
    );
    expect(line).toBe('handlemotion/dorks#826 open, conflicting, CI failing (lint), no review · "Fix it" · head abcdef0 · read 14:31:02Z');
  });
});

describe("prClaims: other things called open", () => {
  it("does not read an open redirect or open source as a PR's state", () => {
    expect(prClaims("PR #42 fixes the open redirect, not the session bug.")).toEqual([]);
    expect(prClaims("#42 is open.").map((c) => c.kind)).toEqual(["open"]);
  });
});
