import type { PrLive } from "@dorks/shared";
import { describe, expect, it } from "vite-plus/test";
import { PrFactsLedger, prFactsReason } from "../src/pr-facts";

const pr = (number: number, over: Partial<PrLive> = {}): PrLive => ({
  repo: "handlemotion/dorks",
  number,
  url: `https://github.com/handlemotion/dorks/pull/${number}`,
  title: `PR ${number}`,
  state: "open",
  draft: false,
  mergeable: "clean",
  checks: [{ name: "ci", outcome: "pass" }],
  ci: "passing",
  review: "none",
  headSha: "0123456789abcdef",
  fetchedAt: Date.now(),
  ...over,
});

// GitHub as the owner saw it: #827 and #828 merged, #826 conflicting.
const GITHUB = [pr(826, { mergeable: "conflicting" }), pr(827, { state: "merged", mergeable: "unknown" }), pr(828, { state: "merged", mergeable: "unknown" })];
const github =
  (calls: string[][] = []) =>
  async (refs: string[]) => {
    calls.push(refs);
    return GITHUB.filter((p) => refs.some((r) => r === `#${p.number}` || r.endsWith(`#${p.number}`)));
  };

describe("prFactsReason", () => {
  it("sends back the stale list (#826, #827 and #828 open) with GitHub's state of each", async () => {
    const calls: string[][] = [];
    const why = await prFactsReason("PRs #826, #827 and #828 are open.", { checked: () => [], fetch: github(calls) });
    expect(calls).toEqual([["#826", "#827", "#828"]]);
    expect(why).toContain("handlemotion/dorks#827 merged");
    expect(why).toContain("handlemotion/dorks#828 merged");
    expect(why).toContain("handlemotion/dorks#826 open, conflicting");
    expect(why).toContain("you did not read it with pr_status this turn");
    expect(why).toContain('are open", but it is not open');
  });

  it("lets claims read with pr_status this turn through, without asking GitHub again", async () => {
    const calls: string[][] = [];
    const ok = await prFactsReason("#827 and #828 merged; #826 is open but has merge conflicts.", { checked: () => GITHUB, fetch: github(calls) });
    expect(ok).toBeNull();
    expect(calls).toEqual([]);
  });

  it("sends back a claim pr_status read but the message got wrong", async () => {
    const why = await prFactsReason("#826 is green and ready to merge.", { checked: () => GITHUB, fetch: github() });
    expect(why).toContain("not ready");
  });

  it("sends back a true claim about a PR not read this turn: it was luck, not a check", async () => {
    const why = await prFactsReason("#827 merged.", { checked: () => [], fetch: github() });
    expect(why).toContain("handlemotion/dorks#827 merged");
    expect(why).toContain("you did not read it with pr_status this turn");
  });

  it("fails open: GitHub down, or a message with no PR claims", async () => {
    expect(await prFactsReason("#826 is open.", { checked: () => [], fetch: async () => null })).toBeNull();
    expect(await prFactsReason("#826 is open.", { checked: () => [], fetch: () => Promise.reject(new Error("down")) })).toBeNull();
    expect(await prFactsReason("Started a worker on the billing API.", { checked: () => [], fetch: github() })).toBeNull();
  });
});

describe("PrFactsLedger", () => {
  it("does not count a cached answer as a fresh read", () => {
    const l = new PrFactsLedger();
    l.note({ tool: "pr_status", prs: [{ ...GITHUB[0], stale: true }], errors: [] });
    expect(l.checked()).toEqual([]);
  });

  it("keeps pr_status answers of this turn only", () => {
    const l = new PrFactsLedger();
    l.note({ tool: "dork_list", dorks: [] });
    l.note({ tool: "pr_status", prs: [GITHUB[0]], errors: [] });
    expect(l.checked().map((p) => p.number)).toEqual([826]);
    l.reset();
    expect(l.checked()).toEqual([]);
  });
});
