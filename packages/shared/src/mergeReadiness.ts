// Whether a merge can go through now, decided before the click: for one pull request, or for every PR a stack merge takes along.
// The panel's merge button, the stack's and the chat's merge card all read this, so none shows green over a PR GitHub would refuse.
import type { MergeableState, PullRequestState } from "./pullRequest.ts";

/** What GitHub says about one PR that decides whether it can merge. */
export interface MergeFacts {
  number: number;
  state?: PullRequestState;
  draft?: boolean;
  baseRef?: string;
  /** null: GitHub is still computing it (right after a push); undefined: it was not read. */
  mergeable?: boolean | null;
  mergeableState?: MergeableState;
  checks?: { failed: number; pending: number; failing?: string[] };
  /** The PR's head now, and the commit an ask to merge was made at (a merge card pins its merge to it). Absent: nothing is pinned. */
  headSha?: string;
  askedSha?: string;
}

export type MergeBlockReason = "conflict" | "checks_failing" | "checks_running" | "behind" | "blocked" | "draft" | "moved";
/** What unblocks it: the worker resolves conflicts, fixes the checks or brings the base in. */
export type MergeFix = "conflicts" | "checks" | "update";

export interface MergeBlocker {
  pr: number;
  reason: MergeBlockReason;
  /** "#198 has a conflict with main": which PR and why, as the button's line says it. */
  label: string;
  fix?: MergeFix;
  /** GitHub refuses the merge. Not hard: only checks the repository does not require are failing, so a merge would still go through. */
  hard: boolean;
  baseRef?: string;
  failing?: string[];
}

export interface MergeReadiness {
  /**
   * `ready`: every PR can merge now (the only state that is green). `checking`: GitHub has not said yet for a PR in `checking`
   * (read again shortly). `blocked`: `blockers` says which PRs and why, the bottom of the stack first.
   */
  state: "ready" | "checking" | "blocked";
  blockers: MergeBlocker[];
  /** The PRs GitHub is still computing mergeability for. */
  checking: number[];
  /** No PR is refused outright and none is unknown: a click would merge (green when there are no blockers at all). */
  canMerge: boolean;
}

/**
 * Why one open PR cannot merge now: a blocker, "checking" while GitHub computes it, or null when it can. `stacked`: it merges as part
 * of a stack, where a branch behind its base is not brought up to date by the merge (alone, the merge does that itself).
 */
export function mergeBlocker(pr: MergeFacts, stacked = false): MergeBlocker | "checking" | null {
  if (pr.state && pr.state !== "open") return null;
  const ref = `#${pr.number}`;
  const base = pr.baseRef || "its base";
  if (pr.draft || pr.mergeableState === "draft") return { pr: pr.number, reason: "draft", label: `${ref} is a draft`, hard: true };
  if (pr.mergeable === false || pr.mergeableState === "dirty")
    return { pr: pr.number, reason: "conflict", label: `${ref} has a conflict with ${base}`, fix: "conflicts", hard: true, baseRef: pr.baseRef };
  // The ask was for another commit: what came after it was not asked about, so it is not merged from that ask.
  if (pr.askedSha && pr.headSha && pr.askedSha !== pr.headSha) return { pr: pr.number, reason: "moved", label: `${ref} has new commits since this ask`, hard: true };
  // Not read at all (an older server, a read GitHub did not answer): nothing to hold against it.
  if (pr.mergeable === undefined && pr.mergeableState === undefined) return null;
  if (pr.mergeable === null || (pr.mergeable === undefined && pr.mergeableState === "unknown")) return "checking";
  return rulesBlocker(pr, stacked);
}

/** What the repository's rules and the checks hold against a PR that has no conflict: required checks or reviews, a branch behind its base, failing checks. */
function rulesBlocker(pr: MergeFacts, stacked: boolean): MergeBlocker | null {
  const ref = `#${pr.number}`;
  const failed = pr.checks?.failed ?? 0;
  const failing = pr.checks?.failing;
  if (pr.mergeableState === "blocked") {
    if (failed) return { pr: pr.number, reason: "checks_failing", label: `${ref} checks failing`, fix: "checks", hard: true, failing };
    if (pr.checks?.pending) return { pr: pr.number, reason: "checks_running", label: `${ref} checks still running`, hard: true };
    return { pr: pr.number, reason: "blocked", label: `${ref} needs a review or a required check`, hard: true };
  }
  if (pr.mergeableState === "behind" && stacked) return { pr: pr.number, reason: "behind", label: `${ref} is behind ${pr.baseRef || "its base"}`, fix: "update", hard: true, baseRef: pr.baseRef };
  if (failed) return { pr: pr.number, reason: "checks_failing", label: `${ref} checks failing`, fix: "checks", hard: false, failing };
  return null;
}

/**
 * Whether a merge of `prs` can go through now: the PRs it takes, from the bottom of the stack to the one merged (one PR when it
 * stands alone). Merged and closed PRs are skipped. A conflict anywhere blocks the whole merge, since GitHub merges a stack
 * bottom up and stops at the first PR it cannot merge.
 */
export function mergeReadiness(prs: MergeFacts[]): MergeReadiness {
  const open = prs.filter((p) => !p.state || p.state === "open");
  const blockers: MergeBlocker[] = [];
  const checking: number[] = [];
  for (const p of open) {
    const b = mergeBlocker(p, open.length > 1);
    if (b === "checking") checking.push(p.number);
    else if (b) blockers.push(b);
  }
  const hard = blockers.some((b) => b.hard);
  return { state: hard ? "blocked" : checking.length ? "checking" : blockers.length ? "blocked" : "ready", blockers, checking, canMerge: !hard && !checking.length };
}

/** What to ask the worker so a blocker goes away, as "Resolve conflicts" and "Fix checks" send it. `current`: the PR the panel shows. */
export function fixRequest(b: MergeBlocker, current?: number): string {
  const here = b.pr === current;
  const base = b.baseRef || "its base branch";
  if (b.fix === "conflicts")
    return here
      ? `Merge ${base} into this branch, resolve the conflicts, run the tests and push.`
      : `Pull request #${b.pr}, lower in this stack, has a conflict with ${base}. Rebase it onto ${base}, resolve the conflicts, bring the pull requests stacked on it up to date, run the tests and push.`;
  if (b.fix === "update") return `Pull request #${b.pr} is behind ${base}. Bring ${base} in, bring the pull requests stacked on it up to date, run the tests and push.`;
  const names = b.failing?.length ? ` (${b.failing.join(", ")})` : "";
  return here ? `The pull request's checks are failing${names}. Find out why, fix it and push.` : `The checks of pull request #${b.pr} are failing${names}. Find out why, fix it and push.`;
}
