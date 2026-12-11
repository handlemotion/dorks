import { expect, it } from "vite-plus/test";
import { fixRequest, mergeBlocker, mergeReadiness, type MergeFacts } from "./mergeReadiness";

const pr = (number: number, over: Partial<MergeFacts> = {}): MergeFacts => ({
  number,
  state: "open",
  baseRef: "main",
  mergeable: true,
  mergeableState: "clean",
  checks: { failed: 0, pending: 0, failing: [] },
  ...over,
});

it("is ready only when every PR of the stack can merge now", () => {
  expect(mergeReadiness([pr(198), pr(199, { baseRef: "b198" }), pr(201, { baseRef: "b199" })])).toEqual({ state: "ready", blockers: [], checking: [], canMerge: true });
  expect(mergeReadiness([pr(7)]).state).toBe("ready");
  // GitHub's has_hooks and passing-but-unstable states merge too.
  expect(mergeReadiness([pr(7, { mergeableState: "has_hooks" }), pr(8, { mergeableState: "unstable" })]).state).toBe("ready");
});

it("a conflict in a lower PR blocks the merge of the top one and names that PR", () => {
  const r = mergeReadiness([pr(198, { mergeable: false, mergeableState: "dirty" }), pr(199, { baseRef: "b198" }), pr(201, { baseRef: "b199" })]);
  expect(r.state).toBe("blocked");
  expect(r.canMerge).toBe(false);
  expect(r.blockers).toEqual([{ pr: 198, reason: "conflict", label: "#198 has a conflict with main", fix: "conflicts", hard: true, baseRef: "main" }]);
  // mergeable: false alone says it too (the state can lag behind it).
  expect(mergeReadiness([pr(198, { mergeable: false, mergeableState: "unknown" }), pr(201)]).blockers[0]?.reason).toBe("conflict");
  expect(fixRequest(r.blockers[0]!, 201)).toContain("Pull request #198, lower in this stack, has a conflict with main");
  expect(fixRequest(r.blockers[0]!, 198)).toBe("Merge main into this branch, resolve the conflicts, run the tests and push.");
});

it("failing checks are never green: optional ones leave the merge possible, required ones do not", () => {
  const optional = mergeReadiness([pr(198), pr(201, { mergeableState: "unstable", checks: { failed: 1, pending: 0, failing: ["e2e"] } })]);
  expect(optional.state).toBe("blocked");
  expect(optional.canMerge).toBe(true);
  expect(optional.blockers).toEqual([{ pr: 201, reason: "checks_failing", label: "#201 checks failing", fix: "checks", hard: false, failing: ["e2e"] }]);
  const required = mergeReadiness([pr(201, { mergeableState: "blocked", checks: { failed: 1, pending: 0, failing: ["e2e"] } })]);
  expect([required.state, required.canMerge, required.blockers[0]?.hard]).toEqual(["blocked", false, true]);
  expect(fixRequest(optional.blockers[0]!, 201)).toBe("The pull request's checks are failing (e2e). Find out why, fix it and push.");
  expect(fixRequest(optional.blockers[0]!, 205)).toBe("The checks of pull request #201 are failing (e2e). Find out why, fix it and push.");
});

it("a conflict below and failing checks above are both reported, the bottom first", () => {
  const r = mergeReadiness([pr(198, { mergeable: false, mergeableState: "dirty" }), pr(201, { checks: { failed: 2, pending: 0, failing: ["test", "e2e"] } })]);
  expect(r.blockers.map((b) => b.label)).toEqual(["#198 has a conflict with main", "#201 checks failing"]);
  expect(r.canMerge).toBe(false);
});

it("mergeability GitHub has not computed yet is its own state, not ready and not blocked", () => {
  const r = mergeReadiness([pr(198, { mergeable: null, mergeableState: "unknown" }), pr(201)]);
  expect(r).toEqual({ state: "checking", blockers: [], checking: [198], canMerge: false });
  // A known conflict elsewhere still wins over a PR that is being computed.
  expect(mergeReadiness([pr(198, { mergeable: null, mergeableState: "unknown" }), pr(201, { mergeable: false, mergeableState: "dirty" })]).state).toBe("blocked");
  // A PR that was not read at all is not held against the merge.
  expect(mergeReadiness([{ number: 198, state: "open" }, pr(201)]).state).toBe("ready");
});

it("branch protection, drafts and a branch behind its base block; merged PRs below are skipped", () => {
  expect(mergeBlocker(pr(5, { mergeableState: "blocked" }))).toMatchObject({ reason: "blocked", hard: true });
  expect(mergeBlocker(pr(5, { mergeableState: "blocked", checks: { failed: 0, pending: 2 } }))).toMatchObject({ reason: "checks_running", label: "#5 checks still running" });
  expect(mergeBlocker(pr(5, { draft: true }))).toMatchObject({ reason: "draft", label: "#5 is a draft" });
  // Alone, the merge brings the base in itself; in a stack it does not.
  expect(mergeBlocker(pr(5, { mergeableState: "behind" }))).toBeNull();
  expect(mergeBlocker(pr(5, { mergeableState: "behind" }), true)).toMatchObject({ reason: "behind", label: "#5 is behind main", fix: "update" });
  expect(mergeReadiness([pr(198, { state: "merged", mergeable: null, mergeableState: "unknown" }), pr(201)]).state).toBe("ready");
});
