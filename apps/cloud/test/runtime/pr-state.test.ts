import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { nextState, patchOfPr, prFields, prPatchOf, refreshOf, reviewOf, standingConflict, standingReady, subscriptionView, transitionsOf, type SubRow } from "../../src/runtime/prState.ts";

const row = (o: Partial<SubRow> = {}): SubRow => ({
  session_id: "s",
  org_id: "o",
  repo: "acme/web",
  number: 7,
  source: "auto",
  status: "active",
  state: "open",
  ci: "unknown",
  review: "none",
  mergeable: null,
  title: null,
  head_ref: null,
  base_ref: null,
  head_sha: null,
  merged_at: null,
  stack_number: null,
  stack_position: null,
  created_at: 1,
  lead: 1,
  ...o,
});
const repository = { full_name: "Acme/Web" };

test("a closed webhook ends the subscription with how the PR ended, and a stale open read never undoes a merge", () => {
  const closed = prPatchOf("pull_request", { action: "closed", repository, pull_request: { number: 7, state: "closed", merged: true, merged_at: "2026-01-01T00:00:00Z" } })!;
  assert.deepEqual([closed.repo, closed.numbers], ["acme/web", [7]]);
  const merged = nextState(row(), closed.patch);
  assert.deepEqual([merged.state, merged.status, merged.merged_at], ["merged", "ended", Date.parse("2026-01-01T00:00:00Z")]);
  assert.equal(nextState(merged, { state: "open" }).state, "merged");
  const shut = nextState(row(), prPatchOf("pull_request", { action: "closed", repository, pull_request: { number: 7, state: "closed", merged: false } })!.patch);
  assert.deepEqual([shut.state, shut.status], ["closed", "ended"]);
  assert.deepEqual([nextState(shut, { state: "open" }).state, nextState(shut, { state: "open" }).status], ["open", "active"]);
});

test("CI: one failing check is not hidden by a pending or passing report on the same head; a new head starts over", () => {
  const sha = "a".repeat(40);
  let r = nextState(row({ head_sha: sha }), prPatchOf("check_run", { action: "completed", repository, check_run: { conclusion: "failure", head_sha: sha, pull_requests: [{ number: 7 }] } })!.patch);
  assert.equal(r.ci, "failing");
  assert.equal(prPatchOf("check_run", { action: "completed", repository, check_run: { conclusion: "success", head_sha: sha, pull_requests: [{ number: 7 }] } }), null);
  r = nextState(r, prPatchOf("check_run", { action: "created", repository, check_run: { head_sha: sha, pull_requests: [{ number: 7 }] } })!.patch);
  assert.equal(r.ci, "failing");
  r = nextState(r, prPatchOf("check_suite", { action: "rerequested", repository, check_suite: { head_sha: sha, pull_requests: [{ number: 7 }] } })!.patch);
  assert.equal(r.ci, "pending");
  // A passing suite is only a reason to read the whole CI (refreshOf), which a full read records with ciHard.
  assert.equal(prPatchOf("check_suite", { action: "completed", repository, check_suite: { conclusion: "success", head_sha: sha, pull_requests: [{ number: 7 }] } }), null);
  assert.deepEqual(refreshOf("check_suite", { action: "completed", repository, check_suite: { conclusion: "success", pull_requests: [{ number: 7 }] } }), {
    repo: "acme/web",
    numbers: [7],
    checks: true,
  });
  r = nextState(r, { ci: "passing", ciHard: true });
  assert.equal(r.ci, "passing");
  const pushed = nextState(
    { ...r, mergeable: 1 },
    prPatchOf("pull_request", { action: "synchronize", repository, pull_request: { number: 7, state: "open", head: { ref: "f", sha: "b".repeat(40) } } })!.patch,
  );
  assert.deepEqual([pushed.ci, pushed.mergeable, pushed.head_sha, pushed.head_ref], ["unknown", null, "b".repeat(40), "f"]);
});

test("reviews: a comment does not replace a decision; each reviewer's latest decision counts", () => {
  const approved = nextState(row(), prPatchOf("pull_request_review", { action: "submitted", repository, pull_request: { number: 7 }, review: { state: "APPROVED" } })!.patch);
  assert.equal(nextState(approved, prPatchOf("pull_request_review", { action: "submitted", repository, pull_request: { number: 7 }, review: { state: "commented" } })!.patch).review, "approved");
  assert.equal(
    reviewOf([
      { login: "a", state: "CHANGES_REQUESTED", at: 1 },
      { login: "a", state: "COMMENTED", at: 2 },
      { login: "a", state: "APPROVED", at: 3 },
    ]),
    "approved",
  );
  assert.equal(
    reviewOf([
      { login: "a", state: "APPROVED", at: 1 },
      { login: "b", state: "CHANGES_REQUESTED", at: 2 },
    ]),
    "changes_requested",
  );
  assert.equal(reviewOf([]), "none");
});

test("the dork's PR fields: the headline is the latest PR the session opened, and an open PR that no longer merges is a conflict", () => {
  const f = prFields([row({ number: 3, source: "user", created_at: 5 }), row({ number: 7, created_at: 2, mergeable: 0, title: "Fix" }), row({ number: 9, created_at: 3, state: "merged" })]);
  assert.equal(f.prUrl, "https://github.com/acme/web/pull/9");
  assert.equal(f.prState, "merged");
  assert.deepEqual(
    f.prs?.map((p) => [p.number, p.state, (p as { conflict?: true }).conflict ?? false]),
    [
      [3, "open", false],
      [7, "open", true],
      [9, "merged", false],
    ],
  );
  assert.deepEqual(prFields([]), {});
});

test("the agent is woken when its PR starts to conflict, changes base or becomes ready, once per head", () => {
  const sha = "a".repeat(40);
  const open = row({ head_sha: sha, base_ref: "main", mergeable: 1 });
  const kinds = (a: SubRow, b: SubRow) => transitionsOf(a, b).map((t) => t.kind);
  // A merge into main made it conflict: told once; reading the same conflict again is not news.
  const conflicted = nextState(open, { mergeable: false });
  assert.deepEqual(kinds(open, { ...open, ...conflicted }), ["conflict"]);
  assert.deepEqual(kinds({ ...open, ...conflicted }, { ...open, ...nextState({ ...open, ...conflicted }, { mergeable: false }) }), []);
  // Already conflicting when first read (mergeable unknown until then).
  assert.deepEqual(kinds(row({ head_sha: sha }), row({ head_sha: sha, mergeable: 0 })), ["conflict"]);
  // A push that does not resolve it: the new head conflicts again, and that is told (a different key).
  const pushed = { ...conflicted, ...nextState({ ...open, ...conflicted }, { headSha: "b".repeat(40) }) };
  const still = nextState(pushed, { mergeable: false });
  assert.deepEqual(kinds({ ...open, ...pushed }, { ...open, ...still }), ["conflict"]);
  assert.notEqual(transitionsOf({ ...open, ...pushed }, { ...open, ...still })[0]!.key, transitionsOf(open, { ...open, ...conflicted })[0]!.key);
  // A stack parent merged and GitHub retargeted the PR.
  assert.deepEqual(kinds(open, { ...open, ...nextState(open, { baseRef: "develop" }) }), ["base_changed"]);
  // Ready: green and approved, whichever came last; not again on the same head.
  const green = { ...open, ...nextState(open, { ci: "passing", ciHard: true }) };
  const approved = { ...green, ...nextState(green, { review: "approved" }) };
  assert.deepEqual(kinds(green, approved), ["ready"]);
  assert.deepEqual(kinds(approved, { ...approved, ...nextState(approved, { review: "commented", reviewSoft: true }) }), []);
  // Ready without approval when GitHub reports mergeable_state clean (no review required), but not when blocked, draft or changes requested.
  assert.deepEqual(
    transitionsOf(open, green, { ci: "passing", ciHard: true, mergeableState: "clean", draft: false }).map((t) => [t.kind, t.key]),
    [["ready", `ready:${sha.slice(0, 12)}`]],
  );
  assert.equal(standingReady(green, { mergeableState: "has_hooks", draft: false })?.kind, "ready");
  assert.equal(standingReady(green, { mergeableState: "blocked", draft: false }), undefined);
  assert.equal(standingReady(green, { mergeableState: "clean", draft: true }), undefined);
  assert.equal(standingReady({ ...green, review: "changes_requested" }, { mergeableState: "clean", draft: false }), undefined);
  // Nothing for a PR that ended or a subscription that stalled.
  assert.deepEqual(kinds(open, { ...open, mergeable: 0, status: "stalled" }), []);
  assert.deepEqual(kinds(open, { ...open, mergeable: 0, state: "merged", status: "ended" }), []);
});

test("a conflict is offered on every read while it stands, under one key per head", () => {
  const sha = "a".repeat(40);
  const open = row({ head_sha: sha, base_ref: "main", mergeable: 1 });
  const conflicted = { ...open, ...nextState(open, { mergeable: false }) };
  // The read where it began and every later one carry the same key: the outbox tells each chat once.
  const first = transitionsOf(open, conflicted)[0]!;
  assert.deepEqual(standingConflict(conflicted), first);
  assert.equal(standingConflict({ ...conflicted, ...nextState(conflicted, { mergeable: false }) })?.key, first.key);
  assert.match(first.summary, /no longer merges cleanly into main \(head aaaaaaa\)/);
  // Nothing once it merges cleanly again, while GitHub computes a new head, or for a PR that ended or stalled.
  assert.equal(standingConflict(open), undefined);
  assert.equal(standingConflict({ ...conflicted, ...nextState(conflicted, { headSha: "b".repeat(40) }) }), undefined);
  assert.equal(standingConflict({ ...conflicted, status: "stalled" }), undefined);
  assert.equal(standingConflict({ ...conflicted, state: "merged", status: "ended" }), undefined);
});

test("which webhooks make the Worker read PRs again: a merge or push moves every PR on that base", () => {
  assert.deepEqual(refreshOf("pull_request", { action: "closed", repository, pull_request: { number: 3, merged: true, base: { ref: "main" } } }), {
    repo: "acme/web",
    base: "main",
    except: 3,
    settle: true,
  });
  assert.equal(refreshOf("pull_request", { action: "closed", repository, pull_request: { number: 3, merged: false, base: { ref: "main" } } }), null);
  assert.deepEqual(refreshOf("pull_request", { action: "synchronize", repository, pull_request: { number: 7 } }), { repo: "acme/web", numbers: [7] });
  assert.deepEqual(refreshOf("push", { ref: "refs/heads/main", repository }), { repo: "acme/web", base: "main", settle: true });
  assert.equal(refreshOf("push", { ref: "refs/tags/v1", repository }), null);
  assert.equal(refreshOf("push", { ref: "refs/heads/old", deleted: true, repository }), null);
});

test("the GitHub stack a PR is in comes from its REST read only, and the subscription view carries it", () => {
  const stacked = patchOfPr({ number: 7, state: "open", stack: { number: 670, position: 2 } }, true);
  const n = nextState(row(), stacked);
  assert.deepEqual([n.stack_number, n.stack_position], [670, 2]);
  assert.deepEqual(subscriptionView({ ...row(), ...n }).stack, { number: 670, position: 2 });
  // A webhook's payload says nothing about stacks: what the REST read recorded stays.
  const hook = prPatchOf("pull_request", { action: "synchronize", repository, pull_request: { number: 7, state: "open", stack: null } })!;
  assert.equal(hook.patch.stack, undefined);
  assert.equal(nextState({ ...row(), ...n }, hook.patch).stack_number, 670);
  // A REST read of a PR in no stack (a hand-made chain on another PR's branch included) clears it.
  const alone = nextState({ ...row(), ...n }, patchOfPr({ number: 7, state: "open", stack: null, base: { ref: "feature-a" } }, true));
  assert.deepEqual([alone.stack_number, alone.stack_position], [null, null]);
  assert.equal(subscriptionView({ ...row(), ...alone }).stack, undefined);
});

test("who merged it: GitHub's login from the webhook, and the member's name for a merge made in Dorks over the app's bot", () => {
  const hook = prPatchOf("pull_request", {
    action: "closed",
    repository,
    pull_request: { number: 7, state: "closed", merged: true, merged_at: "2026-01-01T00:00:00Z", merged_by: { login: "octocat" } },
  })!.patch;
  const onGithub = nextState(row(), hook);
  assert.equal(onGithub.merged_by, "octocat");
  assert.deepEqual(subscriptionView({ ...row(), ...onGithub }).mergedBy, "octocat");
  assert.equal(subscriptionView({ ...row(), ...onGithub }).mergedAt, Date.parse("2026-01-01T00:00:00Z"));
  // Merged in Dorks: the Worker records the member, and the webhook that follows names the app's bot.
  const inDorks = nextState(row(), { state: "merged", mergedBy: "Ada", mergedByMember: true });
  assert.equal(nextState(inDorks, { state: "merged", mergedBy: "dorks-agents[bot]" }).merged_by, "Ada");
  // The webhook first, then the Worker's own record: the member still wins.
  const botFirst = nextState(row(), { state: "merged", mergedBy: "dorks-agents[bot]" });
  assert.equal(nextState(botFirst, { state: "merged", mergedBy: "Ada", mergedByMember: true }).merged_by, "Ada");
  // An open PR's view carries neither.
  assert.equal(subscriptionView(row()).mergedBy, undefined);
});
