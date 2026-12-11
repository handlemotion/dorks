// The session's pull request as Chat details shows it (`GET /api/dorks/:id/pr`), read live from GitHub with the GitHub CLI's login.

export type MergeMethod = "squash" | "merge" | "rebase";

/** `open` covers drafts (see `draft`); `merged` and `closed` are final. */
export type PullRequestState = "open" | "merged" | "closed";

/**
 * Whether the merge button can go: `clean` (ready), `unstable` (non-required checks failing, still mergeable), `blocked` (branch
 * protection: required checks or reviews), `behind` (needs the base branch merged in), `dirty` (conflicts), `draft`,
 * `unknown` (GitHub is still computing it), `has_hooks` (mergeable; pre-receive hooks run).
 */
export type MergeableState = "clean" | "unstable" | "blocked" | "behind" | "dirty" | "draft" | "unknown" | "has_hooks";

export interface PullRequestPerson {
  login: string;
  avatarUrl?: string;
}

export interface PullRequestFile {
  path: string;
  /** The old path, for a renamed file. */
  previousPath?: string;
  status: string;
  additions: number;
  deletions: number;
  /** A unified diff with `---`/`+++` headers; absent for binary or very large files. */
  patch?: string;
}

export interface PullRequestComment {
  id: string;
  kind: "comment" | "review" | "review_comment";
  author: PullRequestPerson;
  body: string;
  url: string;
  createdAt: number;
  /** A review's verdict: APPROVED, CHANGES_REQUESTED or COMMENTED. */
  reviewState?: string;
  /** An inline comment's file and line. */
  path?: string;
  line?: number;
}

export interface PullRequestChecks {
  total: number;
  passed: number;
  failed: number;
  pending: number;
  /** Checks GitHub skipped (a job's `if:` was false): counted in `total`, neither passed nor failed. */
  skipped: number;
  /** The failing checks' names (at most a few). */
  failing: string[];
  /** Every check, failing first, then running, then passed, then skipped. */
  runs: PullRequestCheck[];
}

export interface PullRequestCheck {
  name: string;
  outcome: "pass" | "fail" | "pending" | "skip";
  /** GitHub's page for it (the run's log), when it has one. */
  url?: string;
  /** What it said: a run's title, a status's description. */
  summary?: string;
}

export interface PullRequestView {
  repo: string;
  number: number;
  url: string;
  title: string;
  body: string;
  state: PullRequestState;
  draft: boolean;
  author: PullRequestPerson;
  headRef: string;
  baseRef: string;
  headSha: string;
  createdAt: number;
  mergedAt?: number;
  closedAt?: number;
  mergedBy?: PullRequestPerson;
  /** null: GitHub has not computed it yet. */
  mergeable: boolean | null;
  mergeableState: MergeableState;
  /** GitHub merges it by itself once its checks pass (auto-merge is on). */
  autoMerge?: boolean;
  additions: number;
  deletions: number;
  changedFiles: number;
  checks: PullRequestChecks;
  /** The merge methods the repository allows, in the order GitHub offers them. */
  mergeMethods: MergeMethod[];
  files: PullRequestFile[];
  /** Conversation comments, reviews with a body or a verdict, and inline comments, oldest first. */
  comments: PullRequestComment[];
  /** Sections GitHub did not return this time (rate limit, outage): shown as failed, not as empty. */
  unavailable?: PullRequestSection[];
  /** The GitHub App's hourly API limit is used up: this is the last view read, and GitHub takes reads again then (epoch ms). */
  limitedUntil?: number;
  /** The GitHub stack it is in (`gh stack`), as GitHub has it; absent when it is in none. */
  stack?: PullRequestStack;
}

/** A GitHub stack (GET /repos/{owner}/{repo}/stacks/{number}): its PRs from the bottom (on the stack's base) to the top. */
export interface PullRequestStack {
  number: number;
  prs: PullRequestStackEntry[];
}

export interface PullRequestStackEntry {
  number: number;
  url: string;
  title: string;
  state: PullRequestState;
  draft: boolean;
  headRef: string;
  baseRef: string;
  /**
   * Whether it can merge, read with the view for every open PR of the stack (the shown PR's own are the view's): a stack merge
   * needs each PR below to merge too. null: GitHub has not computed it yet. Absent: it was not read.
   */
  mergeable?: boolean | null;
  mergeableState?: MergeableState;
  /** Its head's checks, counted (the names of at most a few failing ones). */
  checks?: Pick<PullRequestChecks, "failed" | "pending" | "failing">;
}

export type PullRequestSection = "files" | "comments" | "checks";
