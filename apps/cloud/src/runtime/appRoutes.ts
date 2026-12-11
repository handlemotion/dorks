// The last apps/server UI routes the app calls on every start or session open, for cloud orgs (docs/org-runtime.md, phase 10):
//
//   GET  /api/github/repos              the repositories the org's Dorks GitHub App installations reach (the new-session menu)
//   GET  /api/snapshot, POST .../build  the base snapshot sessions start from: Dorks' published one once Boat is connected, or the team's own
//   GET  /api/usage                     Claude's windows (the token the reader's sessions use) and the sandbox time on the org's own Boat account (GET
//                                       /limits with its key), and the reader's Mac and simulator minutes this month
//   GET/POST/DELETE /api/dorks/:id/subscriptions, POST .../resume   the PRs a session follows (src/runtime/github.ts)
//   GET /api/dorks/:id/pr, POST .../pr/merge, .../pr/ready, .../pr/update-branch   Chat details' PR panel (src/runtime/pullRequest.ts)
//   POST /api/dorks/:id/local/:requestId   the starter's answer to a local_run / local_read card (src/runtime/local.ts)
//   POST /api/dorks/:id/merge-requests/:requestId   a member's Merge / Not now on a pr_merge_request card (src/runtime/mergeRequests.ts)
//   POST /api/dorks/:id/approvals/:requestId   Allow once / Always allow / Deny on a dork's self-change card (src/runtime/selfConfig.ts)
//
// Same paths and shapes as apps/server (packages/client types.ts: GithubRepos, SnapshotStatus, Usage; SubscriptionView in
// @dorks/shared). What a cloud org has no counterpart for is answered as apps/server answers it when unset.
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { entitlementsFor } from "../entitlements";
import { installationRepos, GithubAppError, type GithubAppEnv } from "../github/app";
import { session, type AppEnv } from "../session";
import { workspaceRole } from "../teams";
import { fail } from "../util";
import type { RuntimeEnv } from "./env";
import { GithubOpError, subscribePr, unsubscribePr } from "./github";
import { getSession, type SessionRow } from "./lifecycle";
import { decideLocal, LocalError } from "./local";
import { decideMerge, MergeRequestError } from "./mergeRequests";
import { decideSelfChange, SelfConfigError } from "./selfConfig";
import { getPullRequest, markPullRequestReady, mergePullRequest, PrError, updatePullRequestBranch } from "./pullRequest";
import { subscriptionView } from "./prState";
import { sessionSubscriptions } from "./prStore";
import { getSecret, SecretsUnavailable } from "./secrets";
import { credentialOrg } from "./agentAccounts";
import { boatConnected, teamBoatKey } from "./boatAuth";
import { usageView } from "./runtimes";
import { NO_BASE, teamBase } from "./baseSnapshot";

type REnv = AppEnv & { Variables: { role: string } };
export const appRoutes = new Hono<REnv>();
const renv = (c: Context<REnv>) => c.env as RuntimeEnv;
const org = (c: Context<REnv>) => c.req.param("orgId")!;

const member = createMiddleware<REnv>(async (c, next) => {
  const role = await workspaceRole(c.env, org(c), c.get("userId"));
  if (!role) return fail(404, "not_found", "No such team");
  c.set("role", role);
  await next();
});

const TTL_MS = 60_000;
const TIMEOUT_MS = 10_000;
/** Per isolate, per org: GitHub and Boat are not asked on every app start. */
const cached = new Map<string, { at: number; value: unknown }>();
async function memo<T>(key: string, read: () => Promise<T>): Promise<T> {
  const hit = cached.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value as T;
  const value = await read();
  if (cached.size > 5000) cached.clear();
  cached.set(key, { at: Date.now(), value });
  return value;
}
const secret = (env: RuntimeEnv, orgId: string, name: string) => getSecret(env, orgId, name).catch((e) => (e instanceof SecretsUnavailable ? undefined : Promise.reject(e)));

// ---------------------------------------------------------------- GitHub

/** GithubRepos for the org: its installations' accounts and repositories. No user login: the App acts, not a person's CLI. */
export async function githubRepos(env: RuntimeEnv, orgId: string, fresh = false) {
  const { results } = await env.DB.prepare("select installation_id, account_login from github_installations where org_id = ? and suspended_at is null order by created_at")
    .bind(orgId)
    .all<{ installation_id: number; account_login: string }>();
  const none = { login: null, orgs: [] as string[], repos: [] as string[], auth: { state: "not_connected" as const, source: null, missingScopes: [] as string[] } };
  if (!results.length) return none;
  // Cached per set of installations: a newly linked one shows at once.
  const key = `repos|${orgId}|${results.map((r) => r.installation_id).join(",")}`;
  // ?fresh=1 (the app's refresh, and its return from GitHub): repositories added to an installation show at once.
  if (fresh) cached.delete(key);
  return memo(key, () => reposOf(env, results));
}

async function reposOf(env: RuntimeEnv, results: { installation_id: number; account_login: string }[]) {
  const repos = new Set<string>();
  let reached = 0;
  for (const i of results) {
    try {
      for (const r of await installationRepos(env as GithubAppEnv, i.installation_id)) repos.add(r);
      reached++;
    } catch (e) {
      console.error("github repos: installation", i.installation_id, e instanceof GithubAppError ? e.message : e instanceof Error ? e.message : e);
    }
  }
  return {
    login: null,
    orgs: [...new Set(results.map((r) => r.account_login))],
    repos: [...repos].sort((a, b) => a.localeCompare(b)),
    auth: { state: reached ? ("ok" as const) : ("unreachable" as const), source: null, missingScopes: [] as string[] },
  };
}

// ---------------------------------------------------------------- the base snapshot

/**
 * SnapshotStatus ("Prepare Boat" in the app's checklist): ready as soon as the team's Boat is connected, since sessions start from Dorks'
 * published base snapshot (src/runtime/baseSnapshot.ts) and nothing is built on the team's account; or the team's own (managed false).
 * Nothing to build from the app (canBuild false), so the reason says who keeps it current.
 */
export async function snapshotStatus(env: RuntimeEnv, orgId: string) {
  const [base, connected] = await Promise.all([teamBase(env, orgId, { tolerant: true }), boatConnected(env, orgId).catch(() => false)]);
  const ready = !!base && (connected || !base.managed);
  const snapshot = ready ? base!.label : null;
  const cannotBuildReason = !connected ? "Connect Boat first." : !base ? NO_BASE : base.managed ? "Dorks keeps it up to date for you." : null;
  return {
    state: ready ? ("ready" as const) : ("none" as const),
    snapshot,
    managed: ready && base!.managed,
    stale: false,
    step: null,
    stepIndex: 0,
    stepCount: 0,
    message: null,
    error: null,
    startedAt: null,
    finishedAt: null,
    builtBundleId: null,
    currentBundleId: null,
    canBuild: false,
    cannotBuildReason,
  };
}

// ---------------------------------------------------------------- usage

type Window = { used: number; resetsAt?: number };

/** Claude's 5-hour and weekly windows for the org's token: the headers of a one-token request, as apps/server reads them. */
async function claudeUsage(env: RuntimeEnv, orgId: string, f: typeof fetch): Promise<{ session?: Window; weekly: Window } | undefined> {
  const token = await secret(env, orgId, "CLAUDE_CODE_OAUTH_TOKEN");
  if (!token) return undefined;
  const res = await f("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "anthropic-beta": "oauth-2025-04-20", "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: "claude-haiku-4-5", max_tokens: 1, system: "You are Claude Code, Anthropic's official CLI for Claude.", messages: [{ role: "user", content: "." }] }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  await res.body?.cancel();
  const h = (n: string) => res.headers.get(`anthropic-ratelimit-unified-${n}`);
  const win = (k: "5h" | "7d"): Window | undefined => {
    const used = Number(h(`${k}-utilization`));
    if (h(`${k}-utilization`) === null || !Number.isFinite(used)) return undefined;
    const reset = Number(h(`${k}-reset`));
    return { used: Math.min(Math.max(used, 0), 1), ...(Number.isFinite(reset) && reset > 0 ? { resetsAt: reset * 1000 } : {}) };
  };
  const weekly = win("7d");
  if (!weekly) return void console.error("usage: claude", res.status); // status only, never the body
  const sessionW = win("5h");
  return sessionW ? { session: sessionW, weekly } : { weekly };
}

const count = (used: unknown, limit: unknown) => {
  const u = Number(used);
  const l = Number(limit);
  return used != null && limit != null && Number.isFinite(u) && Number.isFinite(l) && l > 0 ? { used: Math.max(u, 0), limit: l } : undefined;
};

type Limits = {
  planIncluded?: { vmHours?: unknown; vmHoursRemaining?: unknown; periodEnd?: unknown } | null;
  canStart?: unknown;
  startBlockedReason?: unknown;
  activeSandboxes?: unknown;
  maxActiveSandboxes?: unknown;
  starts?: { unlimited?: unknown; hour?: { used?: unknown; limit?: unknown } | null; day?: { used?: unknown; limit?: unknown } | null } | null;
  wallet?: { balanceDollars?: unknown } | null;
};

/** apps/server's planUsage: a Boat account's GET /limits as the usage menu's sandbox part. */
export function boatUsage(l: Limits) {
  const out: Record<string, unknown> = {};
  const included = Number(l.planIncluded?.vmHours);
  const remaining = Number(l.planIncluded?.vmHoursRemaining);
  if (Number.isFinite(included) && included > 0 && Number.isFinite(remaining)) {
    out.usedHours = Math.max(included - remaining, 0);
    out.includedHours = included;
    const end = typeof l.planIncluded?.periodEnd === "string" ? Date.parse(l.planIncluded.periodEnd) : NaN;
    if (Number.isFinite(end)) out.periodEnd = end;
  }
  const sandboxes = count(l.activeSandboxes, l.maxActiveSandboxes);
  if (sandboxes) out.sandboxes = sandboxes;
  if (l.starts && l.starts.unlimited !== true) {
    const hour = count(l.starts.hour?.used, l.starts.hour?.limit);
    const day = count(l.starts.day?.used, l.starts.day?.limit);
    if (hour) out.startsHour = hour;
    if (day) out.startsDay = day;
  }
  const wallet = Number(l.wallet?.balanceDollars);
  if (l.wallet && Number.isFinite(wallet)) out.walletDollars = wallet;
  if (l.canStart === false) out.blocked = typeof l.startBlockedReason === "string" && l.startBlockedReason ? l.startBlockedReason.slice(0, 120) : "Boat cannot start sandboxes";
  return Object.keys(out).length ? out : undefined;
}

async function sandboxUsage(env: RuntimeEnv, orgId: string, f: typeof fetch) {
  const key = await teamBoatKey(env, orgId).catch(() => undefined);
  if (!key) return undefined;
  const boatOrg = await secret(env, orgId, "BOAT_ORG");
  const base = (env.BOAT_API_URL || "https://boat.dev/api/v1").replace(/\/$/, "");
  const res = await f(`${base}/limits`, { headers: { authorization: `Bearer ${key}`, ...(boatOrg ? { "x-boat-org": boatOrg } : {}) }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) return void console.error("usage: boat", res.status);
  return boatUsage((await res.json()) as Limits);
}

/** Usage: each part only when its credential is set and its source answered (as apps/server). */
export async function orgUsage(env: RuntimeEnv, orgId: string, f: typeof fetch = fetch, claudeOrg = orgId) {
  const [claude, cloud] = await Promise.all([claudeUsage(env, claudeOrg, f).catch(() => undefined), sandboxUsage(env, orgId, f).catch(() => undefined)]);
  return { ...(claude ? { claude } : {}), ...(cloud ? { cloud } : {}) };
}

// ---------------------------------------------------------------- PR subscriptions

/** SubscriptionView rows, with what the App's webhooks and the PR panel's reads last showed (src/runtime/prState.ts). */
export const subscriptionViews = async (env: RuntimeEnv, sessionId: string) => (await sessionSubscriptions(env, sessionId)).map(subscriptionView);

// ---------------------------------------------------------------- routes

const A = "/v1/orgs/:orgId/api";
/** apps/server's meView for a teammate: who this request is, in this org. */
appRoutes.get(`${A}/me`, session, member, async (c) => {
  const u = c.get("user");
  const plan = (await entitlementsFor(c.env, org(c))).plan;
  return c.json({ kind: "member", id: u.id, name: u.name, email: u.email, role: c.get("role"), org: org(c), plan, serverOrg: org(c) });
});
appRoutes.get(`${A}/github/repos`, session, member, async (c) => c.json(await githubRepos(renv(c), org(c), c.req.query("fresh") === "1")));
appRoutes.get(`${A}/snapshot`, session, member, async (c) => c.json(await snapshotStatus(renv(c), org(c))));
// "Prepare Boat": nothing to build for a cloud org (Dorks' snapshot is shared to the team's Boat), so the status is the answer.
appRoutes.post(`${A}/snapshot/build`, session, member, async (c) => c.json(await snapshotStatus(renv(c), org(c))));
// Claude's windows are those of the subscription the reader's sessions use: the team's or their own (src/runtime/agentAccounts.ts).
appRoutes.get(`${A}/usage`, session, member, async (c) => {
  const claudeOrg = (await credentialOrg(renv(c), org(c), c.get("userId"), "claude")) ?? org(c);
  const [usage, runtimes] = await Promise.all([memo(`usage|${org(c)}|${claudeOrg}`, () => orgUsage(renv(c), org(c), fetch, claudeOrg)), usageView(renv(c), org(c), c.get("userId"))]);
  // The reader's own Mac and simulator minutes (src/runtime/runtimes.ts), once the workspace can use either or they ran this month.
  return c.json(runtimes.kinds.some((k) => k.billing || k.minutes > 0) ? { ...usage, runtimes } : usage);
});

/** The org's session :id (another org's is the same 404 as none). */
async function sessionOf(c: Context<REnv>): Promise<SessionRow | null> {
  const s = await getSession(renv(c), c.req.param("id")!);
  return s && s.org_id === org(c) && !s.deleting ? s : null;
}
const pr = async (c: Context<REnv>) => {
  const b = (await c.req.json().catch(() => null)) as { repo?: unknown; number?: unknown } | null;
  return typeof b?.repo === "string" && typeof b.number === "number" ? { repo: b.repo, number: b.number } : null;
};
const S = `${A}/dorks/:id/subscriptions`;
appRoutes.get(S, session, member, async (c) => {
  const s = await sessionOf(c);
  return c.json(s ? await subscriptionViews(renv(c), s.id) : []); // as apps/server: an unknown session has none
});
appRoutes.post(S, session, member, async (c) => {
  const s = await sessionOf(c);
  if (!s) return fail(404, "not_found", "No such worker");
  const p = await pr(c);
  if (!p) return fail(400, "invalid", "repo and number are required");
  try {
    await subscribePr(renv(c), s, { ...p, source: "user" });
  } catch (e) {
    if (e instanceof GithubOpError) return fail(409, "conflict", e.message);
    throw e;
  }
  return c.json({});
});
appRoutes.delete(S, session, member, async (c) => {
  const s = await sessionOf(c);
  if (!s) return fail(404, "not_found", "No such worker");
  const p = await pr(c);
  if (!p) return fail(400, "invalid", "repo and number are required");
  try {
    await unsubscribePr(renv(c), s, p);
  } catch (e) {
    if (e instanceof GithubOpError) return fail(400, "invalid", e.message);
    throw e;
  }
  return c.json({});
});
/** Chat details' PR panel (src/runtime/pullRequest.ts): a PR the session follows, read with the org's App installation. */
appRoutes.get(`${A}/dorks/:id/pr`, session, member, async (c) => {
  const s = await sessionOf(c);
  if (!s) return fail(404, "not_found", "No such worker");
  try {
    const pr = await getPullRequest(renv(c), s.org_id, s.id, c.req.query("url"));
    c.header("Cache-Control", "no-store");
    return c.json(pr);
  } catch (e) {
    if (e instanceof PrError) return fail(e.status, e.code, e.message);
    throw e;
  }
});
const prBody = async (c: Context<REnv>) => ((await c.req.json().catch(() => null)) ?? {}) as { method?: unknown; sha?: unknown; url?: unknown };
/** A panel action on the session's PR: 404 for another org's session, PrError as apps/server answers it. */
const prAction = (run: (env: RuntimeEnv, s: SessionRow, b: Awaited<ReturnType<typeof prBody>>, userId: string) => Promise<unknown>) => async (c: Context<REnv>) => {
  const s = await sessionOf(c);
  if (!s) return fail(404, "not_found", "No such worker");
  try {
    return c.json((await run(renv(c), s, await prBody(c), c.get("userId"))) ?? {});
  } catch (e) {
    if (e instanceof PrError) return fail(e.status, e.code, e.message);
    throw e;
  }
};
appRoutes.post(
  `${A}/dorks/:id/pr/merge`,
  session,
  member,
  prAction((env, s, b, userId) => mergePullRequest(env, s.org_id, s.id, userId, b.method, b.sha, b.url)),
);
appRoutes.post(
  `${A}/dorks/:id/pr/ready`,
  session,
  member,
  prAction((env, s, b, userId) => markPullRequestReady(env, s.org_id, s.id, userId, b.url)),
);
appRoutes.post(
  `${A}/dorks/:id/pr/update-branch`,
  session,
  member,
  prAction((env, s, b, userId) => updatePullRequestBranch(env, s.org_id, s.id, userId, b.sha, b.url)),
);
// A stalled subscription resumes in apps/server; the Worker does not stall one (no CI-fix counting yet), so there is nothing to do.
appRoutes.post(`${S}/resume`, session, member, async (c) => {
  const s = await sessionOf(c);
  if (!s) return fail(404, "not_found", "No such worker");
  if (!(await pr(c))) return fail(400, "invalid", "repo and number are required");
  return c.json({});
});

// The card a cloud session's pr_merge_request shows (src/runtime/mergeRequests.ts): {merge: true | false}, by any member, as the PR
// panel's Merge is. Merge merges the commit the agent asked about.
appRoutes.post(`${A}/dorks/:id/merge-requests/:requestId`, session, member, async (c) => {
  const s = await sessionOf(c);
  if (!s) return fail(404, "not_found", "No such worker");
  const b = (await c.req.json().catch(() => null)) as { merge?: unknown } | null;
  try {
    return c.json(await decideMerge(renv(c), s, c.req.param("requestId")!, b?.merge, c.get("userId")));
  } catch (e) {
    if (e instanceof MergeRequestError || e instanceof PrError) return fail(e.status, e.code, e.message);
    throw e;
  }
});

// The card a dork's self_update, self_skill or self_connection shows (src/runtime/selfConfig.ts): {decision: once | always | deny}, by
// any member; the team's skills and MCP servers only by an owner or admin, as Customize.
appRoutes.post(`${A}/dorks/:id/approvals/:requestId`, session, member, async (c) => {
  const s = await sessionOf(c);
  if (!s) return fail(404, "not_found", "No such worker");
  const b = (await c.req.json().catch(() => null)) as { decision?: unknown } | null;
  try {
    return c.json(await decideSelfChange(renv(c), s, c.req.param("requestId")!, b?.decision, c.get("userId")));
  } catch (e) {
    if (e instanceof SelfConfigError) return fail(e.status, e.code, e.message);
    throw e;
  }
});

// The card a cloud session's local_run / local_read shows (src/runtime/local.ts): {decision: deny | session | always}, by the session's
// starter only, as apps/server's POST /api/dorks/:id/local/:requestId.
appRoutes.post(`${A}/dorks/:id/local/:requestId`, session, member, async (c) => {
  const s = await sessionOf(c);
  if (!s) return fail(404, "not_found", "No such worker");
  const b = (await c.req.json().catch(() => null)) as { decision?: unknown } | null;
  try {
    return c.json(await decideLocal(renv(c), s, c.req.param("requestId")!, b?.decision, c.get("userId")));
  } catch (e) {
    if (e instanceof LocalError) return fail(e.status, e.code, e.message);
    throw e;
  }
});
