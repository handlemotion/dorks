// The dorks pr_status tool and the live PR state dork_list and dork_get show (docs/crew.md, "PR facts"): one PR as GitHub says it is
// now, read through the gate of the org's Dorks GitHub App installation (src/github/gate.ts), so it works whatever login the box's gh
// has. A dork states a PR's state, CI or mergeability only from this read; a worker's report or the subscription's record is a claim.
// A fresh read is also recorded on the subscriptions following the PR (applyPrPatch), so the sidebar stops showing a stale state.
import type { PrLive, PrLiveError } from "@dorks/shared";
import type { RuntimeEnv } from "./env";
import { patchOfPr, reviewOf, type PrPatch } from "./prState";
import { applyPrPatch } from "./prStore";
import { checksOf, gateReads, getAll, PrError } from "./pullRequest";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const s = (v: unknown) => (typeof v === "string" ? v : "");
const t = (v: unknown) => {
  const ms = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isNaN(ms) ? 0 : ms;
};

/** How long one PR's reads may take: the bridge gives a crew call 10 s. */
const READ_MS = 7_000;
/** GitHub answers mergeable: null while it computes it; one more read after this long usually has it. */
const MERGEABLE_RETRY_MS = 1_500;
export const MAX_LIVE_PRS = 20;

const within = <T>(p: Promise<T>, ms: number, what: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, rej) => (timer = setTimeout(() => rej(new PrError(504, "timeout", `GitHub did not answer about ${what} in time.`)), ms)));
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
};

/** One PR, live: the PR, its head's check runs and statuses, and its reviews. Throws PrError when GitHub cannot be read. */
export async function readPrLive(env: RuntimeEnv, orgId: string, repo: string, number: number, ms = READ_MS): Promise<PrLive> {
  return within(read(env, orgId, repo.toLowerCase(), number), ms, `${repo}#${number}`);
}

async function read(env: RuntimeEnv, orgId: string, repo: string, number: number): Promise<PrLive> {
  const seen: { limitedUntil?: number } = {};
  const get = await gateReads(env, orgId, repo, "user", seen);
  const base = `/repos/${repo}`;
  let pr = obj(await get(`${base}/pulls/${number}`));
  const reviews = getAll(get, `${base}/pulls/${number}/reviews`).catch(() => null);
  if (pr.state === "open" && typeof pr.mergeable !== "boolean" && !pr.merged_at) {
    await new Promise((r) => setTimeout(r, MERGEABLE_RETRY_MS));
    pr = obj(await get(`${base}/pulls/${number}`));
  }
  const sha = s(obj(pr.head).sha);
  const [runs, status, rv] = await Promise.all([
    sha ? getAll(get, `${base}/commits/${sha}/check-runs`, (p) => obj(p).check_runs) : [],
    sha ? get(`${base}/commits/${sha}/status?per_page=100`).catch(() => null) : null,
    reviews,
  ]);
  const statuses = obj(status).statuses;
  const checks = checksOf(runs, Array.isArray(statuses) ? statuses.map(obj) : []);
  const merged = pr.merged === true || !!pr.merged_at;
  const state = merged ? "merged" : pr.state === "closed" ? "closed" : "open";
  const review = rv ? reviewOf(rv.map((r) => ({ login: s(obj(r.user).login) || "ghost", state: s(r.state), at: t(r.submitted_at) }))) : "none";
  const live: PrLive = {
    repo,
    number,
    url: s(pr.html_url) || `https://github.com/${repo}/pull/${number}`,
    title: s(pr.title),
    state,
    draft: pr.draft === true,
    mergeable: state !== "open" || typeof pr.mergeable !== "boolean" ? "unknown" : pr.mergeable ? "clean" : "conflicting",
    checks: checks.runs.map((r) => ({ name: r.name, outcome: r.outcome })),
    // Commit statuses that could not be read leave CI unknown ("none"), unless a check run already failed: passing needs every check.
    ci: checks.failed ? "failing" : sha && status === null ? "none" : checks.pending ? "pending" : checks.total ? "passing" : "none",
    review,
    headSha: sha,
    fetchedAt: Date.now(),
    ...(seen.limitedUntil ? { stale: true as const } : {}),
  };
  // A fresh read is the PR's whole state: the subscriptions following it record it (a cached answer says nothing new).
  if (!seen.limitedUntil) {
    const ci = live.ci === "none" ? undefined : live.ci;
    const patch: PrPatch = { ...patchOfPr(pr as never, true), ...(ci ? { ci, ciHard: true } : {}), ...(rv ? { review } : {}) };
    await applyPrPatch(env, repo, number, patch, { orgId }).catch((e) => console.error("pr: could not record a live read", e instanceof Error ? e.message.slice(0, 200) : e));
  }
  return live;
}

/** The open PRs of a repository, newest first (numbers only), through the gate. */
export async function openPrNumbers(env: RuntimeEnv, orgId: string, repo: string, limit = MAX_LIVE_PRS): Promise<number[]> {
  const r = repo.toLowerCase();
  const get = await gateReads(env, orgId, r, "user");
  const list = await within(get(`/repos/${r}/pulls?state=open&sort=created&direction=desc&per_page=${Math.min(limit, 100)}`), READ_MS, `${repo}'s open PRs`);
  return (Array.isArray(list) ? list : []).map((p) => Number(obj(p).number)).filter((n) => Number.isInteger(n) && n > 0);
}

/** Many PRs at once; each one that cannot be read is an error with why, never the whole call's failure. */
export async function readMany(env: RuntimeEnv, orgId: string, refs: { repo: string; number: number }[], ms = READ_MS): Promise<{ prs: PrLive[]; errors: PrLiveError[] }> {
  const results = await Promise.all(
    refs.map((r) =>
      readPrLive(env, orgId, r.repo, r.number, ms).then(
        (p) => ({ p }),
        (e: unknown) => ({ e: { ref: `${r.repo}#${r.number}`, error: e instanceof Error ? e.message : String(e) } }),
      ),
    ),
  );
  return { prs: results.flatMap((r) => ("p" in r ? [r.p] : [])), errors: results.flatMap((r) => ("e" in r ? [r.e] : [])) };
}
