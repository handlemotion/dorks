// GET /api/dorks/:id/pr?url= for cloud sessions: apps/server's services/pullRequest.ts getPullRequest (Chat details' PR panel), read
// through the gate of the org's Dorks GitHub App installation for the PR's repository (src/github/gate.ts: conditional reads within
// the installation's hourly budget) instead of the GitHub CLI's login. Only a PR the session follows (runtime_pr_subscriptions): the endpoint cannot be pointed at an arbitrary PR.
// The panel's actions use the workspace owner's GitHub authorization in personal workspaces. A merge is recorded at
// once (src/runtime/prState.ts), so the panel shows it merged without waiting for GitHub's webhook.
import type {
  MergeableState,
  MergeMethod,
  PullRequestChecks,
  PullRequestComment,
  PullRequestFile,
  PullRequestPerson,
  PullRequestSection,
  PullRequestStack,
  PullRequestStackEntry,
  PullRequestView,
} from "@dorks/shared";
import { GithubAppError, installationFor, mintInstallationToken, userCanPush, type GithubAppEnv } from "../github/app";
import { githubReader, resetsIn, type GateRead, type Priority } from "../github/gate";
import { memberGrant, ownGrant, personalOwner } from "../github/member";
import type { RuntimeEnv } from "./env";
import { patchOfPr, reviewOf, stackOf, stackView, type CiState, type PrPatch } from "./prState";
import { changeSet } from "./prChanges";
import { applyPrPatch } from "./prStore";

export class PrError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 412 | 429 | 502 | 504,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const fail = (status: PrError["status"], code: string, message: string): never => {
  throw new PrError(status, code, message);
};

const MERGE_METHODS: readonly MergeMethod[] = ["squash", "merge", "rebase"];
const PAGE = 100;
const MAX_PAGES = 5;
const MAX_FAILING = 5;
const TIMEOUT_MS = 10_000;
type Json = Record<string, unknown>;

/** The PR a request names, when the session follows it. */
export async function prRef(env: RuntimeEnv, sessionId: string, url: unknown): Promise<{ repo: string; number: number }> {
  if (url === undefined || url === null || url === "") {
    // The headline PR (apps/server: the one the session opened): the latest the session follows, those it opened itself first.
    const head = await env.DB.prepare("select repo, number from runtime_pr_subscriptions where session_id = ? order by (source = 'auto') desc, created_at desc limit 1")
      .bind(sessionId)
      .first<{ repo: string; number: number }>();
    return head ?? fail(404, "not_found", "This worker has no pull request yet.");
  }
  const m = typeof url === "string" ? /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d+)$/.exec(url) : null;
  if (!m) return fail(404, "not_found", "Not a pull request URL.");
  const repo = m[1]!.toLowerCase();
  const number = Number(m[2]);
  const row = await env.DB.prepare("select 1 as ok from runtime_pr_subscriptions where session_id = ? and repo = ? and number = ?").bind(sessionId, repo, number).first();
  if (!row) return fail(404, "not_found", "This worker does not follow that pull request.");
  return { repo, number };
}

const api = (env: RuntimeEnv) => ((env as GithubAppEnv).GITHUB_API_URL ?? "https://api.github.com").replace(/\/$/, "");
const ghMessage = (json: unknown) => {
  const m = json && typeof json === "object" ? (json as Json).message : undefined;
  return typeof m === "string" ? m.slice(0, 300) : undefined;
};

type Read = (path: string) => Promise<unknown>;

/** A GitHub answer as the panel's errors: the JSON when it is a success. */
function answer(r: GateRead): unknown {
  if (r.status === 0) return fail(r.timeout ? 504 : 502, r.timeout ? "timeout" : "github_error", "GitHub did not answer. Try again in a moment.");
  if (r.status === 412) return fail(412, "not_configured", ghMessage(r.json) ?? "Connect the Dorks GitHub App to this repository first.");
  if (r.status === 404) return fail(502, "github_error", "GitHub could not find this pull request, or the Dorks GitHub App cannot see it.");
  // A stale read (the budget is used up, so the gate's cache answered) is a success: gateReads notes it.
  if (r.status >= 200 && r.status < 300) return r.json;
  if (r.limitedUntil) return fail(429, "rate_limited", `GitHub's hourly API limit for the Dorks GitHub App is used up. ${resetsIn(r.limitedUntil)}`);
  if (r.status === 403 || r.status === 429) return fail(429, "rate_limited", ghMessage(r.json) ?? "GitHub refused the request.");
  if (r.status >= 300) return fail(502, "github_error", `GitHub answered ${r.status}${ghMessage(r.json) ? `: ${ghMessage(r.json)}` : ""}`);
  return r.json;
}

/** A read with a token of the caller's own (a personal workspace's owner authorization, before a merge): straight to GitHub. */
async function get(env: RuntimeEnv, token: string, path: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${api(env)}${path}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "dorks-cloud" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    return answer({ status: 0, json: null, ...(e instanceof Error && e.name === "TimeoutError" ? { timeout: true as const } : {}) });
  }
  return answer({ status: res.status, json: await res.json().catch(() => null) });
}

/**
 * Reads of `repo` through its installation's gate at `priority`. `seen.limitedUntil` is set when a read answered from the gate's
 * cache because the installation's budget is used up.
 */
export async function gateReads(env: RuntimeEnv, orgId: string, repo: string, priority: Priority, seen: { limitedUntil?: number } = {}): Promise<Read> {
  let read: (path: string) => Promise<GateRead>;
  try {
    read = await githubReader(env as GithubAppEnv, orgId, repo, priority);
  } catch (e) {
    if (e instanceof GithubAppError) return fail(412, "not_configured", e.message);
    throw e;
  }
  return async (path) => {
    const r = await read(path);
    if (r.stale) seen.limitedUntil = r.limitedUntil;
    return answer(r);
  };
}

export async function getAll(read: Read, path: string, pick: (page: unknown) => unknown = (p) => p): Promise<Json[]> {
  const out: Json[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const items = arr(pick(await read(`${path}${path.includes("?") ? "&" : "?"}per_page=${PAGE}&page=${page}`)));
    out.push(...items);
    if (items.length < PAGE) break;
  }
  return out;
}

const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);
const s = (v: unknown) => (typeof v === "string" ? v : "");
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const t = (v: unknown) => {
  const ms = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isNaN(ms) ? undefined : ms;
};
const person = (v: unknown): PullRequestPerson => {
  const u = obj(v);
  return { login: s(u.login) || "ghost", avatarUrl: s(u.avatar_url) || undefined };
};
const MERGEABLE_STATES = new Set<MergeableState>(["clean", "unstable", "blocked", "behind", "dirty", "draft", "unknown", "has_hooks"]);

function filesOf(list: Json[]): PullRequestFile[] {
  return list.map((f) => {
    const path = s(f.filename);
    const previousPath = s(f.previous_filename) || undefined;
    const patch = s(f.patch);
    const from = f.status === "added" ? "/dev/null" : `a/${previousPath ?? path}`;
    const to = f.status === "removed" ? "/dev/null" : `b/${path}`;
    return { path, previousPath, status: s(f.status), additions: n(f.additions), deletions: n(f.deletions), patch: patch ? `--- ${from}\n+++ ${to}\n${patch}\n` : undefined };
  });
}

function runOutcome(r: Json): PullRequestChecks["runs"][number]["outcome"] | null {
  if (r.status !== "completed") return "pending";
  // A job whose `if:` was false: counted, neither passed nor failed (as apps/server's).
  if (s(r.conclusion) === "skipped") return "skip";
  if (["success", "neutral"].includes(s(r.conclusion))) return "pass";
  if (["failure", "timed_out", "startup_failure", "action_required"].includes(s(r.conclusion))) return "fail";
  return null;
}

export function checksOf(runs: Json[], statuses: Json[]): PullRequestChecks {
  const c: PullRequestChecks = { total: 0, passed: 0, failed: 0, pending: 0, skipped: 0, failing: [], runs: [] };
  const add = (outcome: PullRequestChecks["runs"][number]["outcome"] | null, name: string, url?: string, summary?: string) => {
    if (!outcome) return;
    c.total++;
    c.runs.push({ name, outcome, url: url || undefined, summary: summary || undefined });
    if (outcome === "pass") c.passed++;
    else if (outcome === "pending") c.pending++;
    else if (outcome === "skip") c.skipped++;
    else {
      c.failed++;
      if (c.failing.length < MAX_FAILING) c.failing.push(name);
    }
  };
  for (const r of runs) add(runOutcome(r), s(r.name), s(r.html_url) || s(r.details_url), s(obj(r.output).title));
  for (const st of statuses) add(st.state === "success" ? "pass" : st.state === "pending" ? "pending" : "fail", s(st.context), s(st.target_url), s(st.description));
  const order = { fail: 0, pending: 1, pass: 2, skip: 3 };
  c.runs.sort((a, b) => order[a.outcome] - order[b.outcome] || a.name.localeCompare(b.name));
  return c;
}

function commentsOf(issueComments: Json[], reviews: Json[], reviewComments: Json[]): PullRequestComment[] {
  const out: PullRequestComment[] = [];
  for (const c of issueComments) out.push({ id: `c${n(c.id)}`, kind: "comment", author: person(c.user), body: s(c.body), url: s(c.html_url), createdAt: t(c.created_at) ?? 0 });
  for (const r of reviews) {
    if (r.state === "PENDING" || (r.state === "COMMENTED" && !s(r.body).trim())) continue;
    out.push({ id: `r${n(r.id)}`, kind: "review", author: person(r.user), body: s(r.body), url: s(r.html_url), createdAt: t(r.submitted_at) ?? 0, reviewState: s(r.state) });
  }
  for (const c of reviewComments)
    out.push({
      id: `l${n(c.id)}`,
      kind: "review_comment",
      author: person(c.user),
      body: s(c.body),
      url: s(c.html_url),
      createdAt: t(c.created_at) ?? 0,
      path: s(c.path) || undefined,
      line: typeof c.line === "number" ? c.line : typeof c.original_line === "number" ? c.original_line : undefined,
    });
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

async function tokenOf(env: RuntimeEnv, orgId: string, repo: string): Promise<string> {
  try {
    return (await mintInstallationToken(env as GithubAppEnv, orgId, repo)).token;
  } catch (e) {
    if (e instanceof GithubAppError) return fail(412, "not_configured", e.message);
    throw e;
  }
}

async function mutationTokenOf(env: GithubAppEnv, orgId: string, repo: string, userId: string): Promise<string> {
  const owner = await personalOwner(env, orgId);
  if (!owner) {
    // In a team, the member who acts merges or comments as their own GitHub account when they authorized one that can push here.
    const installation = await tokenOf(env, orgId, repo);
    const own = await ownGrant(env, userId).catch(() => null);
    return own && (await userCanPush(env, own.token, repo).catch(() => false)) ? own.token : installation;
  }
  if (owner !== userId) return fail(404, "not_found", "No such pull request.");
  if (!(await installationFor(env, orgId, repo.split("/")[0]!))) return fail(412, "not_configured", "Connect the Dorks GitHub App to this repository first.");
  try {
    return (await memberGrant(env, orgId, owner)).token;
  } catch (e) {
    if (e instanceof GithubAppError) return fail(412, "not_configured", e.message);
    throw e;
  }
}

export const ciOf = (c: PullRequestChecks): CiState | undefined => (c.failed ? "failing" : c.pending ? "pending" : c.total ? "passing" : undefined);

/**
 * apps/server's getPullRequest, through the installation's gate. While the installation's budget is used up the view is the last
 * one read, with `limitedUntil`.
 */
export async function getPullRequest(env: RuntimeEnv, orgId: string, sessionId: string, url: unknown): Promise<PullRequestView> {
  const { repo, number } = await prRef(env, sessionId, url);
  const seen: { limitedUntil?: number } = {};
  const read = await gateReads(env, orgId, repo, "user", seen);
  const base = `/repos/${repo}`;
  const unavailable = new Set<PullRequestSection>();
  const soft = (path: string, section?: PullRequestSection) =>
    read(path).catch(() => {
      if (section) unavailable.add(section);
      return null;
    });
  const softAll = (path: string, section: PullRequestSection, pick?: (page: unknown) => unknown) =>
    getAll(read, path, pick).catch((): Json[] => {
      unavailable.add(section);
      return [];
    });
  // Only the check endpoints need the head SHA. Start the PR-number reads while GitHub computes mergeability.
  const readPr = read(`${base}/pulls/${number}`).then(obj);
  const readChecks = readPr.then<[Json[], unknown]>((pr) => {
    const sha = s(obj(pr.head).sha);
    return sha ? Promise.all([softAll(`${base}/commits/${sha}/check-runs`, "checks", (p) => obj(p).check_runs), soft(`${base}/commits/${sha}/status?per_page=${PAGE}`, "checks")]) : [[], null];
  });
  // The GitHub stack it is in (gh stack), as GitHub lists it: every PR of it, with its state.
  // Its other open PRs are read too (stackEntryFacts): merging this one merges every PR below it, so each has to be able to.
  const readStack = readPr.then((pr) =>
    (async () => {
      const at = stackOf(pr.stack);
      const view = at ? stackView(repo, at.number, await soft(`${base}/stacks/${at.number}`)) : undefined;
      if (!view) return undefined;
      const prs = await Promise.all(view.prs.map((p, i) => (p.number === number || p.state !== "open" || i >= MAX_STACK_READS ? p : stackEntryFacts(env, orgId, repo, read, seen, p))));
      return { ...view, prs };
    })(),
  );
  const [pr, repoInfo, files, issueComments, reviews, reviewComments, [runs, status], stack] = await Promise.all([
    readPr,
    soft(base),
    softAll(`${base}/pulls/${number}/files`, "files"),
    softAll(`${base}/issues/${number}/comments`, "comments"),
    softAll(`${base}/pulls/${number}/reviews`, "comments"),
    softAll(`${base}/pulls/${number}/comments`, "comments"),
    readChecks,
    readStack,
  ]);
  const headSha = s(obj(pr.head).sha);
  const r = obj(repoInfo);
  const allowed = { squash: r.allow_squash_merge, merge: r.allow_merge_commit, rebase: r.allow_rebase_merge };
  const mergeMethods = MERGE_METHODS.filter((m) => repoInfo === null || allowed[m] !== false);
  const checks = checksOf(runs, arr(obj(status).statuses));
  // A full read is the PR's whole state: the subscriptions record it (the sidebar, the subscription list, the dork's prState).
  const patch: PrPatch = {
    ...patchOfPr(pr as never, true),
    ...(ciOf(checks) ? { ci: ciOf(checks), ciHard: true } : {}),
    ...(!unavailable.has("comments") ? { review: reviewOf(reviews.map((r) => ({ login: person(r.user).login, state: s(r.state), at: t(r.submitted_at) ?? 0 }))) } : {}),
  };
  // A view from the gate's cache says nothing new: only a fresh one is recorded.
  const rec = seen.limitedUntil
    ? undefined
    : (
        await applyPrPatch(env, repo, number, patch, { orgId }).catch((e) => {
          console.error("pr: could not record the PR's state", e instanceof Error ? e.message.slice(0, 200) : e);
          return [];
        })
      ).find((r) => r.session_id === sessionId);
  // GitHub's read can say "open" for a few seconds after a merge it answered: what the Worker recorded wins (merges are final).
  const known =
    rec ??
    (await env.DB.prepare("select state, merged_at from runtime_pr_subscriptions where session_id = ? and repo = ? and number = ?")
      .bind(sessionId, repo, number)
      .first<{ state: string; merged_at: number | null }>());
  const mergedHere = known?.state === "merged" ? (known.merged_at ?? undefined) : undefined;
  // A stack merges as one: the PRs below this one that GitHub lists as merged are recorded so too, so none is left showing open.
  if (stack && !seen.limitedUntil) await recordStackMerges(env, orgId, repo, stack, number);
  const merged = pr.merged === true || Boolean(pr.merged_at) || mergedHere !== undefined;
  const state = s(pr.mergeable_state) as MergeableState;
  return {
    repo,
    number,
    url: s(pr.html_url) || `https://github.com/${repo}/pull/${number}`,
    title: s(pr.title),
    body: s(pr.body),
    state: merged ? "merged" : pr.state === "closed" ? "closed" : "open",
    draft: pr.draft === true,
    author: person(pr.user),
    headRef: s(obj(pr.head).ref),
    baseRef: s(obj(pr.base).ref),
    headSha,
    createdAt: t(pr.created_at) ?? 0,
    mergedAt: t(pr.merged_at) ?? mergedHere,
    closedAt: t(pr.closed_at),
    mergedBy: pr.merged_by ? person(pr.merged_by) : undefined,
    mergeable: typeof pr.mergeable === "boolean" ? pr.mergeable : null,
    mergeableState: MERGEABLE_STATES.has(state) ? state : "unknown",
    ...(pr.auto_merge ? { autoMerge: true } : {}),
    additions: n(pr.additions),
    deletions: n(pr.deletions),
    changedFiles: n(pr.changed_files),
    checks,
    mergeMethods: mergeMethods.length ? mergeMethods : [...MERGE_METHODS],
    files: filesOf(files),
    comments: commentsOf(issueComments, reviews, reviewComments),
    ...(unavailable.size ? { unavailable: [...unavailable] } : {}),
    ...(seen.limitedUntil ? { limitedUntil: seen.limitedUntil } : {}),
    ...(stack ? { stack } : {}),
  };
}

/** A stack longer than this has only its lowest PRs read for the merge button; the rest show without (none is held against the merge). */
const MAX_STACK_READS = 12;

/**
 * One open PR of the shown PR's stack with what decides whether it can merge: GitHub's mergeability (null while it computes it) and
 * its head's checks. A fresh read is recorded on the subscriptions that follow it, like the shown PR's (applyPrPatch, which wakes
 * its agent on a conflict). A PR GitHub does not answer for is returned as listed, with nothing known.
 */
async function stackEntryFacts(env: RuntimeEnv, orgId: string, repo: string, read: Read, seen: { limitedUntil?: number }, p: PullRequestStackEntry): Promise<PullRequestStackEntry> {
  const pr = obj(await read(`/repos/${repo}/pulls/${p.number}`).catch(() => null));
  if (!pr.number) return p;
  const sha = s(obj(pr.head).sha);
  const [runs, status] = sha
    ? await Promise.all([
        getAll(read, `/repos/${repo}/commits/${sha}/check-runs`, (x) => obj(x).check_runs).catch(() => null),
        read(`/repos/${repo}/commits/${sha}/status?per_page=${PAGE}`).catch(() => null),
      ])
    : [null, null];
  const checks = runs && status ? checksOf(runs, arr(obj(status).statuses)) : undefined;
  if (!seen.limitedUntil) {
    const ci = checks && ciOf(checks);
    await applyPrPatch(env, repo, p.number, { ...patchOfPr(pr as never, true), ...(ci ? { ci, ciHard: true } : {}) }, { orgId }).catch((e) =>
      console.error("pr: could not record a stack PR's state", e instanceof Error ? e.message.slice(0, 200) : e),
    );
  }
  const merged = pr.merged === true || Boolean(pr.merged_at);
  const state = s(pr.mergeable_state) as MergeableState;
  return {
    ...p,
    state: merged ? "merged" : pr.state === "closed" ? "closed" : "open",
    draft: pr.draft === true,
    mergeable: typeof pr.mergeable === "boolean" ? pr.mergeable : null,
    mergeableState: MERGEABLE_STATES.has(state) ? state : "unknown",
    ...(checks ? { checks: { failed: checks.failed, pending: checks.pending, failing: checks.failing } } : {}),
  };
}

/** Records every PR of `stack` that GitHub lists as merged (but `except`, recorded by its own read) on the subscriptions following it. */
async function recordStackMerges(env: RuntimeEnv, orgId: string, repo: string, stack: PullRequestStack, except?: number) {
  for (const p of stack.prs)
    if (p.state === "merged" && p.number !== except)
      await applyPrPatch(env, repo, p.number, { state: "merged" }, { orgId }).catch((e) => console.error("pr: could not record a stack merge", e instanceof Error ? e.message.slice(0, 200) : e));
}

/**
 * Reads one followed PR again and records it (applyPrPatch, which wakes the agent on a conflict, a base change or `ready`): the PR,
 * and with `checks` the head's check runs and statuses (CI passes only when all of them did). GitHub computes mergeability after an
 * event, so `wait` reads again while it answers null (about 10 s at most), and `settle` (the base just moved) first gives it a
 * moment, then reads a clean answer once more, since right after the move it can still be the old one. All within a webhook's
 * 30 s waitUntil; the minute cron (prTick) catches what that misses. The reads go through the installation's gate at `priority`
 * (webhook catch-up `event`, the cron `poll`): the repeated reads while GitHub computes are 304s, free. A read the gate holds
 * back for the budget's reserve, or answers from its cache, throws PrError 429: the next tick reads again.
 */
export async function refreshPr(env: RuntimeEnv, orgId: string, repo: string, number: number, opts: { checks?: boolean; wait?: boolean; settle?: boolean; priority?: Priority } = {}) {
  const seen: { limitedUntil?: number } = {};
  const gate = await gateReads(env, orgId, repo, opts.priority ?? "event", seen);
  const fresh: Read = async (path) => {
    const json = await gate(path);
    // What GitHub said before the budget ran out is no news: recording it could undo a newer webhook's state.
    if (seen.limitedUntil) return fail(429, "rate_limited", `GitHub's hourly API limit for the Dorks GitHub App is used up. ${resetsIn(seen.limitedUntil)}`);
    return json;
  };
  const read = async () => obj(await fresh(`/repos/${repo}/pulls/${number}`));
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // Reads until GitHub has computed mergeability (null meanwhile): about 10 s at most.
  const known = async () => {
    let pr = await read();
    for (const ms of opts.wait || opts.settle ? [1_000, 1_500, 2_000, 2_500, 3_000] : []) {
      if (pr.state !== "open" || typeof pr.mergeable === "boolean") break;
      await sleep(ms);
      pr = await read();
    }
    return pr;
  };
  if (opts.settle) await sleep(1_500);
  let pr = await known();
  if (opts.settle && pr.state === "open" && pr.mergeable === true) {
    await sleep(4_000);
    const again = await known();
    if (typeof again.mergeable === "boolean") pr = again;
  }
  const patch: PrPatch = patchOfPr(pr as never, true);
  const headSha = s(obj(pr.head).sha);
  if (opts.checks && headSha && patch.state === "open") {
    const [runs, status] = await Promise.all([
      getAll(fresh, `/repos/${repo}/commits/${headSha}/check-runs`, (p) => obj(p).check_runs),
      fresh(`/repos/${repo}/commits/${headSha}/status?per_page=${PAGE}`),
    ]);
    const ci = ciOf(checksOf(runs, arr(obj(status).statuses)));
    if (ci) Object.assign(patch, { ci, ciHard: true });
  }
  return applyPrPatch(env, repo, number, patch, { orgId });
}

// ---------------------------------------------------------------- the panel's actions (apps/server services/pullRequest.ts)

async function call(env: RuntimeEnv, token: string, method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
  let res: Response;
  try {
    res = await fetch(`${api(env)}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "dorks-cloud",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    const timeout = e instanceof Error && e.name === "TimeoutError";
    return fail(timeout ? 504 : 502, timeout ? "timeout" : "github_error", "GitHub did not answer. Try again in a moment.");
  }
  return { status: res.status, json: await res.json().catch(() => null) };
}

/** What a merge request came to: merged, or handed to GitHub (a merge queue, a stack still merging), recorded when its webhook lands. */
export type MergeResult = { merged: true; sha?: string } | { merged: false; queued: true };

const SHA = /^[0-9a-f]{40}$/;

/** Records a merge the Worker made: the subscriptions of the org's sessions show it merged now, not when GitHub's webhook comes. */
async function recordMerged(env: RuntimeEnv, orgId: string, repo: string, number: number, userId?: string) {
  // The member who merged it, by name: GitHub records the merge as the app's, which says nothing to the people reading the card.
  const by = userId
    ? await env.DB.prepare('select name from "user" where id = ?')
        .bind(userId)
        .first<{ name: string | null }>()
        .catch(() => null)
    : null;
  await applyPrPatch(env, repo, number, { state: "merged", ...(by?.name ? { mergedBy: by.name, mergedByMember: true } : {}) }, { orgId }).catch((e) =>
    console.error("pr: could not record the merge", e instanceof Error ? e.message.slice(0, 200) : e),
  );
}

/**
 * The open PR a merge request is for, and the head to pin the merge to: `pin` (the head the owner looked at), or the head it moved
 * to when only the base came in since (Update branch, the agent merging main, a rebase). Refuses one that is merged, closed or has
 * new changes of its own, so they are not merged unseen.
 */
async function mergeTarget(env: RuntimeEnv, orgId: string, token: string, repo: string, number: number, pin: string | undefined) {
  // GitHub answers a merge of an already merged PR with success, and checks `sha` only loosely: look first.
  const pr = obj(await get(env, token, `/repos/${repo}/pulls/${number}`));
  if (pr.merged === true || pr.merged_at) {
    await recordMerged(env, orgId, repo, number);
    return fail(409, "conflict", "This pull request is already merged.");
  }
  if (pr.state === "closed") return fail(409, "conflict", "This pull request is closed.");
  const head = s(obj(pr.head).sha);
  // A head that moved only by bringing the base in (Update branch, the agent merging main, a rebase) still holds the changes the
  // owner looked at: merge it. New changes of the PR's own are refused, so they are not merged unseen.
  if (pin && head !== pin && !(await sameChanges(env, token, repo, s(obj(pr.base).sha) || s(obj(pr.base).ref), pin, head))) return fail(409, "conflict", HEAD_MOVED);
  return { pr, head, at: pin ? head : undefined };
}

/**
 * POST /api/dorks/:id/pr/merge {method, sha?, url?}: merges with `method`, pinned to `sha` (the head the owner looked at) so a push
 * that lands in between is not merged unseen. GitHub's reason for a refusal is passed on. A stacked PR goes through the
 * asynchronous merge, which merges every open PR below it too.
 */
export async function mergePullRequest(env: RuntimeEnv, orgId: string, sessionId: string, userId: string, method: unknown, sha: unknown, url?: unknown): Promise<MergeResult> {
  if (typeof method !== "string" || !MERGE_METHODS.includes(method as MergeMethod)) return fail(400, "invalid", "method must be squash, merge or rebase");
  if (sha !== undefined && sha !== null && (typeof sha !== "string" || !SHA.test(sha))) return fail(400, "invalid", "sha must be a commit sha");
  const pin = typeof sha === "string" ? sha : undefined;
  const { repo, number } = await prRef(env, sessionId, url);
  const token = await mutationTokenOf(env, orgId, repo, userId);
  const { pr, head, at } = await mergeTarget(env, orgId, token, repo, number, pin);
  const stack = stackOf(pr.stack);
  if (stack) return mergeAsync(env, orgId, token, repo, number, method as MergeMethod, at, stack);
  const r = await call(env, token, "PUT", `/repos/${repo}/pulls/${number}/merge`, { merge_method: method, ...(at ? { sha: at } : {}) });
  const message = ghMessage(r.json);
  if (r.status === 200) {
    await recordMerged(env, orgId, repo, number, userId);
    const merged = obj(r.json).sha;
    return { merged: true, sha: typeof merged === "string" ? merged : undefined };
  }
  if (r.status === 403 && /stacked/i.test(message ?? "")) return mergeAsync(env, orgId, token, repo, number, method as MergeMethod, at, stack);
  // The base requires an up-to-date branch: bring the base in, then let GitHub merge once the checks pass on it.
  if (r.status === 405 && (s(pr.mergeable_state) === "behind" || /not up to date/i.test(message ?? "")))
    return mergeWhenUpdated(env, orgId, token, repo, number, method as MergeMethod, head, s(pr.node_id));
  return mergeRefused(r.status, message);
}

const HEAD_MOVED = "New commits changed this pull request. Look them over, then merge again.";

/**
 * Whether `head` is `pin` with only the base brought in: it descends from `pin`, every commit since is a merge of a commit the base
 * already holds, and the PR's own changes (lines and their context) are the same at both, so no merge carried an edit of its own.
 */
async function sameChanges(env: RuntimeEnv, token: string, repo: string, base: string, pin: string, head: string): Promise<boolean> {
  if (!base || !head) return false;
  const since = await call(env, token, "GET", `/repos/${repo}/compare/${pin}...${head}`);
  const json = obj(since.json);
  const commits = arr(json.commits);
  if (since.status !== 200 || json.status !== "ahead" || !commits.length || commits.length !== Number(json.total_commits)) return false;
  const merged = commits.map((c) => arr(c.parents).map((p) => s(p.sha)));
  if (merged.some((parents) => parents.length < 2)) return false;
  // Each merge's other parents are in the base: the base came in, not another branch.
  const inBase = async (sha: string) => {
    const r = await call(env, token, "GET", `/repos/${repo}/compare/${sha}...${encodeURIComponent(base)}`);
    return r.status === 200 && ["ahead", "identical"].includes(s(obj(r.json).status));
  };
  const others = [...new Set(merged.flatMap((parents) => parents.slice(1)))];
  if (others.length > 10 || !(await Promise.all(others.map(inBase))).every(Boolean)) return false;
  const of = async (sha: string) => {
    const r = await call(env, token, "GET", `/repos/${repo}/compare/${encodeURIComponent(base)}...${sha}`);
    return r.status === 200 ? changeSet(obj(r.json).files) : undefined;
  };
  const [a, b] = await Promise.all([of(pin), of(head)]);
  return a !== undefined && a === b;
}

const UPDATE_WAIT_MS = 15_000;

/**
 * A PR behind a base that requires branches to be up to date: merges the base in (GitHub's Update branch), waits for the new head,
 * and turns on GitHub's auto-merge pinned to it, so the PR merges by itself once its checks pass there. Merges at once when GitHub
 * says it already can.
 */
async function mergeWhenUpdated(env: RuntimeEnv, orgId: string, token: string, repo: string, number: number, method: MergeMethod, head: string, nodeId: string): Promise<MergeResult> {
  const u = await call(env, token, "PUT", `/repos/${repo}/pulls/${number}/update-branch`, { expected_head_sha: head });
  if (u.status !== 202 && u.status !== 200) return fail(409, "conflict", ghMessage(u.json) ?? "GitHub could not bring the base branch in. It may have conflicts.");
  let next = head;
  let base = "";
  for (const deadline = Date.now() + UPDATE_WAIT_MS; next === head && Date.now() < deadline;) {
    await new Promise((done) => setTimeout(done, ASYNC_POLL_MS));
    const pr = obj(await get(env, token, `/repos/${repo}/pulls/${number}`));
    next = s(obj(pr.head).sha) || head;
    base = s(obj(pr.base).sha) || s(obj(pr.base).ref);
  }
  if (next === head) return fail(409, "conflict", "GitHub is still bringing the base branch in. Merge again in a moment.");
  // A push that landed on top of the update is not the owner's to merge unseen: the new head must be the update alone.
  if (!(await sameChanges(env, token, repo, base, head, next))) return fail(409, "conflict", HEAD_MOVED);
  const r = await call(env, token, "POST", "/graphql", {
    query:
      "mutation($id: ID!, $method: PullRequestMergeMethod!, $oid: GitObjectID) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $method, expectedHeadOid: $oid }) { clientMutationId } }",
    variables: { id: nodeId, method: method.toUpperCase(), oid: next },
  });
  const error = s(arr(obj(r.json).errors)[0]?.message);
  if (r.status === 200 && !error) return { merged: false, queued: true };
  // Nothing left to wait for (no required checks): merge now.
  if (/clean status/i.test(error)) {
    const m = await call(env, token, "PUT", `/repos/${repo}/pulls/${number}/merge`, { merge_method: method, sha: next });
    if (m.status === 200) {
      await recordMerged(env, orgId, repo, number);
      return { merged: true, sha: s(obj(m.json).sha) || undefined };
    }
    return mergeRefused(m.status, ghMessage(m.json));
  }
  return fail(
    409,
    "conflict",
    /auto.?merge/i.test(error)
      ? "Brought the base branch in. Merge again once the checks pass, or allow auto-merge in the repository's settings so it merges by itself."
      : `Brought the base branch in, but GitHub would not merge it by itself${error ? `: ${error.slice(0, 200)}` : "."} Merge again once the checks pass.`,
  );
}

const ASYNC_POLL_MS = 1_000;
const ASYNC_WAIT_MS = 20_000;

/**
 * GitHub's asynchronous merge (the one stacked PRs require): started, then waited on a while; queued when still pending. It merges the
 * PRs below this one in its stack too, so once it has merged they are recorded merged with it, not left showing open until their
 * webhooks come.
 */
async function mergeAsync(
  env: RuntimeEnv,
  orgId: string,
  token: string,
  repo: string,
  number: number,
  method: MergeMethod,
  sha?: string,
  stack?: { number: number; position: number } | null,
): Promise<MergeResult> {
  const r = await call(env, token, "PUT", `/repos/${repo}/pulls/${number}/merge-async`, { merge_method: method, ...(sha ? { sha } : {}) });
  if (r.status !== 200 && r.status !== 202 && r.status !== 409) {
    const message = asyncMessage(r.json) ?? ghMessage(r.json);
    if (r.status === 400) return fail(409, "conflict", message ?? "GitHub says this pull request cannot be merged yet.");
    return mergeRefused(r.status, message);
  }
  const uuid = s(obj(obj(r.json).details).uuid);
  let result = obj(r.json);
  for (const deadline = Date.now() + ASYNC_WAIT_MS; uuid && s(result.status) === "pending" && Date.now() < deadline;) {
    await new Promise((done) => setTimeout(done, ASYNC_POLL_MS));
    const poll = await call(env, token, "GET", `/repos/${repo}/pulls/${number}/merge-async/${encodeURIComponent(uuid)}`);
    if (poll.status !== 200) break;
    result = obj(poll.json);
  }
  const status = s(result.status) || (r.status === 200 ? "merged" : "");
  if (status === "merged") {
    await recordMerged(env, orgId, repo, number);
    if (stack) await recordDownstack(env, orgId, token, repo, number, stack);
    const merged = s(obj(result.details).sha);
    return { merged: true, sha: merged || undefined };
  }
  if (status === "failed") return fail(409, "conflict", asyncMessage(result) ? `GitHub could not merge: ${asyncMessage(result)}` : "GitHub could not merge this pull request.");
  return { merged: false, queued: true };
}

/** The PRs below `number` in its stack, which its merge took with it: recorded merged. Best effort; their webhooks catch up otherwise. */
async function recordDownstack(env: RuntimeEnv, orgId: string, token: string, repo: string, number: number, stack: { number: number; position: number }) {
  try {
    const view = stackView(repo, stack.number, await get(env, token, `/repos/${repo}/stacks/${stack.number}`));
    const at = view?.prs.findIndex((p) => p.number === number) ?? -1;
    const below = at > 0 ? view!.prs.slice(0, at) : [];
    for (const p of below) if (p.state !== "closed") await recordMerged(env, orgId, repo, p.number);
  } catch (e) {
    console.error("pr: could not record the stack's merge", e instanceof Error ? e.message.slice(0, 200) : e);
  }
}

function asyncMessage(json: unknown): string | undefined {
  const m = obj(obj(json).details).message;
  return typeof m === "string" && m ? m : undefined;
}

/** Why GitHub refused a merge, as the owner should read it. */
function mergeRefused(status: number, message: string | undefined): never {
  if (status === 409) return fail(409, "conflict", HEAD_MOVED);
  if (status === 405) return fail(409, "conflict", message ?? "GitHub says this pull request cannot be merged yet.");
  if (status === 401) return fail(502, "github_error", "GitHub rejected the Dorks GitHub App's token. Try again in a moment.");
  if (status === 403 || status === 404) return fail(502, "github_error", message ? `GitHub refused the merge: ${message}` : "The Dorks GitHub App cannot merge into this repository.");
  return fail(502, "github_error", message ? `GitHub refused the merge: ${message}` : `GitHub answered ${status}.`);
}

/** The head the pr_merge_request card pins, and how the repository lets it merge (the first allowed method is the card's). */
export type PullHead = { title: string; sha: string; merged: boolean; closed: boolean; draft: boolean; method: MergeMethod };

/** A PR's head and state, and its repository's first allowed merge method, read through the installation's gate. */
export async function pullHead(env: RuntimeEnv, orgId: string, repo: string, number: number): Promise<PullHead> {
  const read = await gateReads(env, orgId, repo, "user");
  const [pr, repoInfo] = await Promise.all([read(`/repos/${repo}/pulls/${number}`).then(obj), read(`/repos/${repo}`).catch(() => null)]);
  const r = obj(repoInfo);
  const allowed = { squash: r.allow_squash_merge, merge: r.allow_merge_commit, rebase: r.allow_rebase_merge };
  const method = MERGE_METHODS.find((m) => repoInfo === null || allowed[m] !== false) ?? "squash";
  return {
    title: s(pr.title),
    sha: s(obj(pr.head).sha),
    merged: pr.merged === true || !!pr.merged_at,
    closed: pr.state === "closed",
    draft: pr.draft === true,
    method,
  };
}

/** POST /api/dorks/:id/pr/ready {url?}: marks a draft ready for review (GraphQL; REST cannot). Already ready answers as done. */
export async function markPullRequestReady(env: RuntimeEnv, orgId: string, sessionId: string, userId: string, url?: unknown): Promise<void> {
  const { repo, number } = await prRef(env, sessionId, url);
  const token = await mutationTokenOf(env, orgId, repo, userId);
  const pr = obj(await get(env, token, `/repos/${repo}/pulls/${number}`));
  if (pr.state === "closed" || pr.merged_at) return fail(409, "conflict", "This pull request is no longer open.");
  if (pr.draft !== true) return;
  const nodeId = s(pr.node_id);
  if (!nodeId) return fail(502, "github_error", "GitHub did not say which pull request this is.");
  const r = await call(env, token, "POST", "/graphql", {
    query: "mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }",
    variables: { id: nodeId },
  });
  const errors = arr(obj(r.json).errors);
  if (r.status === 200 && !errors.length) return;
  if (r.status === 401) return fail(502, "github_error", "GitHub rejected the Dorks GitHub App's token. Try again in a moment.");
  const message = s(errors[0]?.message).slice(0, 300) || ghMessage(r.json);
  return fail(502, "github_error", message ? `GitHub refused: ${message}` : `GitHub answered ${r.status}.`);
}

/** POST /api/dorks/:id/pr/update-branch {sha?, url?}: merges the base branch into the PR's branch (GitHub's "Update branch"). */
export async function updatePullRequestBranch(env: RuntimeEnv, orgId: string, sessionId: string, userId: string, sha: unknown, url?: unknown): Promise<void> {
  if (sha !== undefined && sha !== null && (typeof sha !== "string" || !SHA.test(sha))) return fail(400, "invalid", "sha must be a commit sha");
  const { repo, number } = await prRef(env, sessionId, url);
  const token = await mutationTokenOf(env, orgId, repo, userId);
  const r = await call(env, token, "PUT", `/repos/${repo}/pulls/${number}/update-branch`, typeof sha === "string" ? { expected_head_sha: sha } : {});
  if (r.status === 202 || r.status === 200) return;
  const message = ghMessage(r.json);
  if (r.status === 422) return fail(409, "conflict", message ?? "GitHub could not update the branch. It may have conflicts.");
  return fail(502, "github_error", message ? `GitHub refused: ${message}` : `GitHub answered ${r.status}.`);
}
