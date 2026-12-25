// What a cloud session knows about the PRs it follows (runtime_pr_subscriptions): the last state the GitHub App's webhooks and the
// PR panel's reads showed, kept after the PR merges or closes (status ended) so the panel, the subscription list and the sidebar
// show how it ended. This file is the pure part (tested in test/runtime/pr-state.test.ts); prStore.ts reads and writes D1. apps/server's poller keeps the same fields (pr_subscriptions); here they come from events, not polling.
import type { PullRequestStack, SessionPr, SubscriptionView } from "@dorks/shared";

export type PrStateName = "open" | "closed" | "merged";
export type CiState = "unknown" | "pending" | "passing" | "failing";
export type ReviewState = "none" | "commented" | "changes_requested" | "approved";

export type SubRow = {
  session_id: string;
  org_id: string;
  repo: string;
  number: number;
  source: string;
  status: string;
  state: PrStateName;
  ci: CiState;
  review: ReviewState;
  mergeable: number | null;
  title: string | null;
  head_ref: string | null;
  base_ref: string | null;
  head_sha: string | null;
  merged_at: number | null;
  /** Who merged it: a member's name for a merge made in Dorks, else the GitHub login. */
  merged_by?: string | null;
  /** The GitHub stack it is in and its place there (1: the bottom); null when it is in none. */
  stack_number: number | null;
  stack_position: number | null;
  created_at: number;
  /** 1: this chat leads the PR (prStore.ts, LEADS); 0: it watches. */
  lead: number;
  /** Read with the session's list (sessionSubscriptions): whether it wakes this chat now, and the chat that leads it when not. */
  leading?: number;
  lead_id?: string | null;
  lead_title?: string | null;
};

/**
 * What one event says about a PR. `ciHard`: the CI state replaces a failure on the same head (a full read, a re-run); without it
 * a passing or pending report does not hide a failure another check reported. `reviewSoft`: a comment-only review does not
 * replace an approval or a change request.
 */
export type PrPatch = {
  title?: string;
  headRef?: string;
  baseRef?: string;
  headSha?: string;
  mergeable?: boolean | null;
  /** GitHub's mergeable_state ("clean", "blocked", "unstable", "dirty", "behind", "draft", "has_hooks", "unknown"). */
  mergeableState?: string;
  /** Whether the PR is a draft. */
  draft?: boolean;
  state?: PrStateName;
  mergedAt?: number;
  /** Who merged it. `mergedByMember`: a member merged it in Dorks, which GitHub records as the app's bot. */
  mergedBy?: string;
  mergedByMember?: boolean;
  /** Confirmed merge commit, only when the PR targets the repository's default branch. */
  mergeSha?: string;
  ci?: CiState;
  ciHard?: boolean;
  review?: ReviewState;
  reviewSoft?: boolean;
  /** The GitHub stack it is in (a REST read's `stack`), or null for none. Absent: the event did not say. */
  stack?: { number: number; position: number } | null;
};

type Fields = Pick<SubRow, "status" | "state" | "ci" | "review" | "mergeable" | "title" | "head_ref" | "base_ref" | "head_sha" | "merged_at" | "merged_by" | "stack_number" | "stack_position">;
const FIELDS: (keyof Fields)[] = ["status", "state", "ci", "review", "mergeable", "title", "head_ref", "base_ref", "head_sha", "merged_at", "merged_by", "stack_number", "stack_position"];
const isBot = (login: string | null | undefined) => !!login && login.endsWith("[bot]");

/** A subscription's fields after a patch. A merge is final: a late or stale "open" never undoes it. */
export function nextState(row: Fields, p: PrPatch, now = Date.now()): Fields {
  const n: Fields = { ...row };
  if (p.headSha && p.headSha !== row.head_sha) {
    // A new head: CI and mergeability were about the old one.
    if (row.head_sha) ((n.ci = "unknown"), (n.mergeable = null));
    n.head_sha = p.headSha;
  }
  if (p.title) n.title = p.title.slice(0, 300);
  if (p.headRef) n.head_ref = p.headRef;
  if (p.baseRef) n.base_ref = p.baseRef;
  if (p.mergeable !== undefined) n.mergeable = p.mergeable === null ? null : p.mergeable ? 1 : 0;
  if (p.state && !(n.state === "merged" && p.state !== "merged")) {
    n.state = p.state;
    if (p.state === "merged") n.merged_at = row.merged_at ?? p.mergedAt ?? now;
    // The member who merged it in Dorks wins over the app's bot GitHub names for that merge; otherwise the first name stands.
    const named = !!row.merged_by && !(isBot(row.merged_by) && !isBot(p.mergedBy));
    if (p.state === "merged" && p.mergedBy && (p.mergedByMember || !named)) n.merged_by = p.mergedBy.slice(0, 100);
    n.status = p.state === "open" ? (row.status === "ended" ? "active" : row.status) : "ended";
  }
  if (p.ci && (p.ciHard || p.ci === "failing" || n.ci !== "failing")) n.ci = p.ci;
  if (p.review && !(p.reviewSoft && n.review !== "none")) n.review = p.review;
  if (p.stack !== undefined) ((n.stack_number = p.stack?.number ?? null), (n.stack_position = p.stack?.position ?? null));
  return n;
}

type User = { login?: string } | null | undefined;
type Pr = {
  number: number;
  title?: string;
  state?: string;
  merged?: boolean;
  merged_at?: string | null;
  merged_by?: User;
  merge_commit_sha?: string | null;
  mergeable?: boolean | null;
  mergeable_state?: string | null;
  draft?: boolean;
  head?: { ref?: string; sha?: string };
  base?: { ref?: string; repo?: { default_branch?: string } };
  /** The REST read's GitHub stack (null: in none). */
  stack?: { number?: number; position?: number } | null;
};
export type PrPayload = {
  action?: string;
  repository?: { full_name?: string };
  pull_request?: Pr;
  review?: { state?: string; user?: User };
  check_suite?: { conclusion?: string | null; head_sha?: string; pull_requests?: { number: number }[] };
  check_run?: { conclusion?: string | null; head_sha?: string; pull_requests?: { number: number }[] };
};

const PASSED = ["success", "neutral", "skipped"];
const ms = (v: unknown) => {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? undefined : t;
};

/**
 * A pull_request object (a webhook's, or the REST read's) as a patch. `rest`: it is the REST read, whose `stack` says which GitHub
 * stack the PR is in (null: none). A webhook's payload is not trusted to carry it, so it leaves the recorded stack as it is.
 */
export function patchOfPr(pr: Pr, rest = false): PrPatch {
  const merged = pr.merged === true || !!pr.merged_at;
  const baseRef = pr.base?.ref;
  const mergeSha = merged && baseRef && baseRef === pr.base?.repo?.default_branch ? pr.merge_commit_sha || undefined : undefined;
  return {
    title: pr.title || undefined,
    headRef: pr.head?.ref || undefined,
    baseRef: baseRef || undefined,
    headSha: pr.head?.sha || undefined,
    ...(typeof pr.mergeable === "boolean" ? { mergeable: pr.mergeable } : {}),
    ...(typeof pr.mergeable_state === "string" && pr.mergeable_state ? { mergeableState: pr.mergeable_state.toLowerCase() } : {}),
    ...(typeof pr.draft === "boolean" ? { draft: pr.draft } : {}),
    state: merged ? "merged" : pr.state === "closed" ? "closed" : "open",
    ...(merged ? { mergedAt: ms(pr.merged_at) } : {}),
    ...(merged && pr.merged_by?.login ? { mergedBy: pr.merged_by.login } : {}),
    ...(mergeSha ? { mergeSha } : {}),
    ...(rest ? { stack: stackOf(pr.stack) } : {}),
  };
}

/** A REST read's `stack` ({ number, position, … }) as the subscription keeps it; null when the PR is in no stack. */
export function stackOf(v: Pr["stack"] | unknown): { number: number; position: number } | null {
  const s = v && typeof v === "object" ? (v as { number?: unknown; position?: unknown }) : null;
  return s && typeof s.number === "number" && s.number > 0 ? { number: s.number, position: typeof s.position === "number" ? s.position : 0 } : null;
}

/** What a webhook says about the state of PRs: which ones, and the patch. Null for events that change none of it. */
export function prPatchOf(name: string, p: PrPayload): { repo: string; numbers: number[]; patch: PrPatch } | null {
  const repo = p.repository?.full_name?.toLowerCase();
  if (!repo) return null;
  if (name === "pull_request" && p.pull_request) return { repo, numbers: [p.pull_request.number], patch: patchOfPr(p.pull_request) };
  if (name === "pull_request_review" && p.pull_request && p.review) {
    const st = (p.review.state ?? "").toLowerCase();
    if (p.action === "dismissed") return { repo, numbers: [p.pull_request.number], patch: { review: "none" } };
    if (p.action !== "submitted") return null;
    const review: ReviewState | null = st === "approved" ? "approved" : st === "changes_requested" ? "changes_requested" : st === "commented" ? "commented" : null;
    return review ? { repo, numbers: [p.pull_request.number], patch: { review, reviewSoft: review === "commented" } } : null;
  }
  const check = name === "check_suite" ? p.check_suite : name === "check_run" ? p.check_run : undefined;
  if (check?.pull_requests?.length) {
    const numbers = check.pull_requests.map((x) => x.number);
    const headSha = check.head_sha || undefined;
    if (p.action === "completed") {
      // One run or suite passing says nothing about the others: CI passes on a full read of the head's checks (refreshPr, which
      // a completed suite asks for: refreshOf), so a `ready` never goes out while another suite still runs.
      if (PASSED.includes(check.conclusion ?? "")) return null;
      return { repo, numbers, patch: { headSha, ci: "failing" } };
    }
    if (p.action === "requested" || p.action === "rerequested" || p.action === "created")
      return { repo, numbers, patch: { headSha, ci: "pending", ciHard: name === "check_suite" || p.action === "rerequested" } };
  }
  return null;
}

/**
 * Which followed PRs a webhook asks the Worker to read again from GitHub (refreshPr), because what it says is not in its payload:
 * - a PR's own push, reopen or base edit: its mergeability (GitHub computes it after the event, so the payload has none yet);
 * - a merge into a branch, or a push to it: every open PR on that base, which may conflict now (`base`; `except` is the PR that merged);
 * - a completed check suite or workflow run: the head's whole CI, which decides passing and `ready`.
 * `settle`: GitHub still answers the old mergeability for a moment after the base moved, so the first read waits.
 */
export type Refresh = { repo: string; numbers?: number[]; base?: string; except?: number; checks?: boolean; settle?: boolean };
type RefreshPayload = PrPayload & {
  ref?: string;
  deleted?: boolean;
  pull_request?: Pr & { base?: { ref?: string } };
  workflow_run?: { pull_requests?: { number: number }[] };
};

export function refreshOf(name: string, p: RefreshPayload): Refresh | null {
  const repo = p.repository?.full_name?.toLowerCase();
  if (!repo) return null;
  const pr = p.pull_request;
  if (name === "pull_request" && pr) {
    if (p.action === "closed") return pr.merged || pr.merged_at ? (pr.base?.ref ? { repo, base: pr.base.ref, except: pr.number, settle: true } : null) : null;
    if (["opened", "reopened", "synchronize", "edited", "ready_for_review"].includes(p.action ?? "")) return { repo, numbers: [pr.number] };
    return null;
  }
  if (name === "push" && p.ref?.startsWith("refs/heads/") && !p.deleted) return { repo, base: p.ref.slice("refs/heads/".length), settle: true };
  const done = name === "check_suite" ? p.check_suite : name === "workflow_run" ? p.workflow_run : undefined;
  if (done?.pull_requests?.length && p.action === "completed") return { repo, numbers: done.pull_requests.map((x) => x.number), checks: true };
  return null;
}

export type Transition = { kind: "conflict" | "base_changed" | "ready"; summary: string; key: string };
const CLEAN_MERGEABLE = new Set(["clean", "has_hooks"]);
const isApprovedReady = (r: Fields) => r.ci === "passing" && r.review === "approved" && !!r.head_sha;
const isCleanReady = (r: Fields, p?: PrPatch) =>
  r.ci === "passing" && !!r.head_sha && r.mergeable === 1 && r.review !== "changes_requested" && p?.draft !== true && !!p?.mergeableState && CLEAN_MERGEABLE.has(p.mergeableState);

/**
 * What the agent hears about when a followed PR's state moves (apps/server's githubIngest): it stopped merging cleanly into its base
 * (`conflict`, once per head: a push that does not resolve it is told again), its base branch changed (`base_changed`, a stack
 * parent merged), or CI is green and it is ready to merge (`ready`, once per head — either approved, or GitHub reports
 * `mergeable_state` clean/has_hooks on a non-draft PR when no review is required). Only for an open PR the session still follows.
 * `key` makes the command id, so two reads that saw the same move are one notification.
 */
export function transitionsOf(row: Fields, n: Fields, patch?: PrPatch): Transition[] {
  if (n.state !== "open" || n.status !== "active") return [];
  const out: Transition[] = [];
  const head = n.head_sha?.slice(0, 12) ?? "";
  if (row.base_ref && n.base_ref && row.base_ref !== n.base_ref)
    out.push({ kind: "base_changed", summary: `The base branch changed from ${row.base_ref} to ${n.base_ref}.`, key: `base:${n.base_ref}:${head}` });
  if (n.mergeable === 0 && row.mergeable !== 0) out.push(standingConflict(n)!);
  const ready = standingReady(n, patch);
  if (ready && !(isApprovedReady(row) && row.head_sha === n.head_sha)) out.push(ready);
  return out;
}

/**
 * A ready-to-merge open PR (CI green + approved, or CI green + GitHub `mergeable_state` clean/has_hooks on a non-draft PR), offered
 * under one key per head (`ready:<head>`) so notifySession wakes the leading chat once per head even when `mergeable_state` settles
 * after CI was already recorded as passing.
 */
export function standingReady(n: Fields, patch?: PrPatch): Transition | undefined {
  if (n.state !== "open" || n.status !== "active") return undefined;
  const head = n.head_sha?.slice(0, 12) ?? "";
  if (isApprovedReady(n)) return { kind: "ready", summary: `CI passed on ${head.slice(0, 7)} and the PR is approved.`, key: `ready:${head}` };
  if (isCleanReady(n, patch)) return { kind: "ready", summary: `CI passed on ${head.slice(0, 7)} and the PR can merge.`, key: `ready:${head}` };
  return undefined;
}

/**
 * The conflict of an open PR the session still follows, for as long as it stands. transitionsOf reports it once, on the read where it
 * began; a notification that could not be delivered then (the box was unreachable), or a chat that came to lead the PR afterwards,
 * would never hear of it. So every read of a conflicting PR offers it again under the same key (`conflict:<head>`): notifySession
 * tells each chat once per head, however often it is offered.
 */
export function standingConflict(n: Fields): Transition | undefined {
  if (n.state !== "open" || n.status !== "active" || n.mergeable !== 0) return undefined;
  const head = n.head_sha?.slice(0, 12) ?? "";
  return { kind: "conflict", summary: `The PR no longer merges cleanly into ${n.base_ref ?? "its base"}${head ? ` (head ${head.slice(0, 7)})` : ""}.`, key: `conflict:${head}` };
}

export const prUrl = (repo: string, number: number) => `https://github.com/${repo}/pull/${number}`;
export const changed = (a: Fields, b: Fields) => FIELDS.some((k) => a[k] !== b[k]);

/** The review state a PR's reviews add up to: each reviewer's latest decision (apps/server's ReviewState). */
export function reviewOf(reviews: { login: string; state: string; at: number }[]): ReviewState {
  const latest = new Map<string, string>();
  for (const r of [...reviews].sort((a, b) => a.at - b.at))
    if (r.state === "APPROVED" || r.state === "CHANGES_REQUESTED" || r.state === "DISMISSED" || !latest.has(r.login)) latest.set(r.login, r.state);
  const states = [...latest.values()];
  if (states.includes("CHANGES_REQUESTED")) return "changes_requested";
  if (states.includes("APPROVED")) return "approved";
  return states.includes("COMMENTED") ? "commented" : "none";
}

/** apps/server's SubscriptionView for a row. */
export const subscriptionView = (r: SubRow): SubscriptionView => ({
  repo: r.repo,
  number: r.number,
  url: prUrl(r.repo, r.number),
  ...(r.title ? { title: r.title } : {}),
  ...(r.head_ref ? { headRef: r.head_ref } : {}),
  ...(r.base_ref ? { baseRef: r.base_ref } : {}),
  ...(r.head_sha ? { headSha: r.head_sha } : {}),
  ...(r.stack_number ? { stack: { number: r.stack_number, position: r.stack_position ?? 0 } } : {}),
  source: r.source === "agent" || r.source === "user" ? r.source : "auto",
  status: r.status === "ended" ? "ended" : r.status === "stalled" ? "stalled" : "active",
  ci: r.ci,
  review: r.review,
  mergeable: r.mergeable === null ? null : r.mergeable === 1,
  ciFixAttempts: 0,
  state: r.state,
  ...(r.state === "merged" && r.merged_at ? { mergedAt: r.merged_at } : {}),
  ...(r.state === "merged" && r.merged_by ? { mergedBy: r.merged_by } : {}),
  ...(r.leading === undefined ? {} : { lead: r.leading === 1 }),
  ...(r.leading === 0 && r.lead_id ? { leadChat: { id: r.lead_id, ...(r.lead_title ? { title: r.lead_title } : {}) } } : {}),
});

/** The session's headline PR: the latest it opened itself, else the latest it follows (the PR panel's default, pullRequest.ts). */
export const headline = (rows: SubRow[]) => [...rows].sort((a, b) => Number(a.source !== "auto") - Number(b.source !== "auto") || b.created_at - a.created_at)[0];

/** The dork view's PR fields (apps/server's dorkView: prUrl, prState, prs). */
export function prFields(rows: SubRow[]): { prUrl?: string; prState?: PrStateName; prs?: SessionPr[] } {
  if (!rows.length) return {};
  const head = headline(rows)!;
  const prs: SessionPr[] = rows.map((r) => ({
    repo: r.repo,
    number: r.number,
    url: prUrl(r.repo, r.number),
    ...(r.title ? { title: r.title } : {}),
    state: r.state,
    ...(r.state === "open" && r.mergeable === 0 ? { conflict: true as const } : {}),
  }));
  return { prUrl: prUrl(head.repo, head.number), prState: head.state, prs };
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {});
const list = (v: unknown): Rec[] => (Array.isArray(v) ? v.map(rec) : []);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** GitHub's stack (GET /repos/{owner}/{repo}/stacks/{number}) as the panel shows it: its PRs from the bottom up. Undefined when unread. */
export function stackView(repo: string, number: number, json: unknown): PullRequestStack | undefined {
  const prs = list(rec(json).pull_requests).map((p) => {
    const at = str(p.merged_at);
    return {
      number: num(p.number),
      url: str(p.html_url) || `https://github.com/${repo}/pull/${num(p.number)}`,
      title: str(p.title),
      state: at ? ("merged" as const) : p.state === "closed" ? ("closed" as const) : ("open" as const),
      draft: p.draft === true,
      headRef: str(rec(p.head).ref),
      baseRef: str(rec(p.base).ref),
    };
  });
  return prs.length && prs.every((p) => p.number > 0) ? { number, prs } : undefined;
}
