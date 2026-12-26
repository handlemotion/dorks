// Ship cards for cloud sessions (handlemotion/dorks docs/shipping.md, apps/server/src/services/ships.ts). When a PR a session follows
// merges into its repository's default branch, a ship follows the merge commit: the workflow runs it
// started (a job or step named for migrations gets its own stage), other apps' check runs, commit statuses and deployments, including a
// later commit's deployment that contains this one. The App's webhooks about the repository (workflow_run, deployment_status,
// deployment, check_run, status) read the ship again at once; the minute cron reads every open ship too, for what only time decides
// (the settle minute, quiet, stalled, the verify deadline) and for anything a webhook missed. Each change to the card goes into the
// session's transcript as a ship event (a note command the bridge appends, src/runtime/chatCards.ts). The agent is woken twice at most,
// as on the Mac: deployed (verify the change live and answer with ship_verify) and ship_failed (fix forward or revert).
import { renderNotification } from "@dorks/core/notifyRender";
import type { ShipStage, ShipStatus } from "@dorks/shared";
import { GithubAppError, type GithubAppEnv } from "../github/app";
import { githubReader, type GateRead, type Priority } from "../github/gate";
import { sessionCard } from "./chatCards";
import type { RuntimeEnv } from "./env";
import { dispatch, type SessionRow } from "./lifecycle";
import { leads } from "./prStore";
import {
  capRows,
  checkStages,
  closeVerify,
  decide,
  deploymentStage,
  involveAgent,
  migrationStages,
  runStage,
  SHIP_MAX_MS,
  shipEventOf,
  shipView,
  shownRuns,
  statusStage,
  verifyStage,
  webLinks,
  type GhCheckRuns,
  type GhDeployment,
  type GhDeploymentStatus,
  type GhJobs,
  type GhRun,
  type GhStatus,
  type ShipAgent,
  type ShipCore,
} from "./shipLogic";

const MAX_COMPARES = 3; // per pass: later commits whose ancestry is not known yet
const MAX_CONTAINS = 50;
/** A webhook burst (many check_run events at once) reads a ship at most this often; the cron catches the rest. */
const WEBHOOK_MIN_GAP_MS = 3_000;
const TICK_LIMIT = 50;

interface ShipPoll {
  bodies?: Record<string, unknown>;
  jobsRead?: number[];
  contains?: Record<string, boolean>;
  deployments?: Record<string, GhDeployment>;
  doneAt?: number;
  mergedAt?: number;
  readAt?: number;
}

interface Ship extends ShipCore {
  sessionId: string;
  orgId: string;
  poll?: ShipPoll;
  agent?: ShipAgent;
  rev: number;
}

type Row = {
  id: number;
  session_id: string;
  org_id: string;
  repo: string;
  number: number;
  url: string;
  title: string | null;
  base_ref: string;
  sha: string;
  status: string;
  stages: string;
  poll: string | null;
  agent: string | null;
  rev: number;
  started_at: number;
  ended_at: number | null;
};

const parse = <T>(s: string | null): T | undefined => {
  if (!s) return undefined;
  try {
    return JSON.parse(s) as T;
  } catch {
    return undefined;
  }
};

const shipOf = (r: Row): Ship => ({
  id: r.id,
  sessionId: r.session_id,
  orgId: r.org_id,
  repo: r.repo,
  number: r.number,
  url: r.url,
  ...(r.title ? { title: r.title } : {}),
  baseRef: r.base_ref,
  sha: r.sha,
  status: r.status as ShipStatus,
  stages: parse<ShipStage[]>(r.stages) ?? [],
  startedAt: r.started_at,
  ...(r.ended_at !== null ? { endedAt: r.ended_at } : {}),
  poll: parse<ShipPoll>(r.poll),
  agent: parse<ShipAgent>(r.agent),
  rev: r.rev,
});

const getShip = async (env: RuntimeEnv, id: number) => {
  const r = await env.DB.prepare("select * from runtime_ships where id = ?").bind(id).first<Row>();
  return r ? shipOf(r) : null;
};

export const deleteSessionShips = (env: RuntimeEnv, sessionId: string) => env.DB.prepare("delete from runtime_ships where session_id = ?").bind(sessionId);

// ---------------------------------------------------------------- GitHub reads

/** A read that should stop the pass (rate limit, a rejected token) rather than keep what it showed last time. */
class GhFatal extends Error {
  constructor(
    message: string,
    /** Held back for the installation's budget: expected while it is low, not worth a log line. */
    readonly held = false,
  ) {
    super(message);
  }
}
/** GitHub will not give a token for the repository (the App lost it): the ship keeps its last stages. */
class GhGone extends Error {}

type Body = <T>(path: string) => Promise<T | undefined>;

/**
 * Reads through the installation's gate (src/github/gate.ts: conditional, so a path that did not change costs nothing) that remember
 * their bodies: a failed read answers what the path said last time. The budget used up, or held back for its reserve, stops the pass.
 */
function reader(read: (path: string) => Promise<GateRead>, old: ShipPoll) {
  const bodies: Record<string, unknown> = {};
  const body: Body = async <T>(path: string) => {
    const had = old.bodies?.[path] as T | undefined;
    const keep = () => {
      if (had !== undefined) bodies[path] = had;
      return had;
    };
    const r = await read(path);
    if (r.status === 412) throw new GhGone("GitHub would not give a token for the repository");
    if (r.stale || r.deferred || r.limitedUntil || r.status === 401 || r.status === 429) throw new GhFatal("GitHub " + r.status, !!r.deferred);
    if (r.status < 200 || r.status >= 300 || r.json === null || r.json === undefined) return keep();
    bodies[path] = r.json;
    return r.json as T;
  };
  return { body, bodies };
}

/** Reads what the merge commit set off (apps/server observeShip). Throws GhFatal on a rate limit or a rejected token. */
async function observe(read: (path: string) => Promise<GateRead>, ship: Ship): Promise<{ stages: ShipStage[]; poll: ShipPoll }> {
  const old = ship.poll ?? {};
  const { body, bodies } = reader(read, old);
  const base = "/repos/" + ship.repo;
  const kept = (prefix: string) => ship.stages.filter((s) => s.id.startsWith(prefix));
  const known: Record<string, boolean> = { ...old.contains, [ship.sha]: true };
  let asked = 0;
  const contains = async (sha: string) => {
    if (known[sha] !== undefined || asked >= MAX_COMPARES) return known[sha];
    asked++;
    const c = await body<{ status: string }>(base + "/compare/" + ship.sha + "..." + sha);
    if (c) known[sha] = c.status === "ahead" || c.status === "identical";
    return known[sha];
  };

  // Workflow runs on the merge commit, each followed by its migration stages; a cancelled one by the later run that replaced it.
  const runStages: ShipStage[] = [];
  const jobsRead: number[] = [];
  const runs = await body<{ workflow_runs: GhRun[] }>(base + "/actions/runs?head_sha=" + ship.sha + "&per_page=50");
  if (!runs) runStages.push(...kept("run:"), ...kept("mig:"));
  else
    for (const own of shownRuns(runs.workflow_runs ?? [])) {
      let r = own;
      if (own.status === "completed" && own.conclusion === "cancelled" && own.workflow_id !== undefined) {
        const later = await body<{ workflow_runs: GhRun[] }>(base + "/actions/workflows/" + own.workflow_id + "/runs?branch=" + encodeURIComponent(ship.baseRef) + "&per_page=10");
        const candidates = (later?.workflow_runs ?? []).filter((x) => x.id > own.id && x.head_sha && x.head_sha !== ship.sha && x.conclusion !== "cancelled").toSorted((a, b) => a.id - b.id);
        for (const x of candidates)
          if (await contains(x.head_sha!)) {
            r = x;
            break;
          }
      }
      const done = r.status === "completed";
      const jobs = done && old.jobsRead?.includes(r.id) ? undefined : await body<GhJobs>(base + "/actions/runs/" + r.id + "/jobs?per_page=100");
      // Jobs read once a run finished are not read again: its row keeps the job it named then.
      const stage = runStage(r, own.id, r === own ? undefined : r.head_sha, jobs);
      const before = jobs ? undefined : ship.stages.find((s) => s.id === stage.id && s.state === stage.state);
      runStages.push(before?.detail ? { ...stage, detail: before.detail } : stage);
      runStages.push(...(jobs ? migrationStages(r.id, jobs) : kept("mig:" + r.id + ":")));
      if (done && (old.jobsRead?.includes(r.id) || jobs?.jobs.every((j) => j.status === "completed"))) jobsRead.push(r.id);
    }
  if (!runs) jobsRead.push(...(old.jobsRead ?? []));

  // Other apps' checks, then commit statuses.
  const checks = await body<GhCheckRuns>(base + "/commits/" + ship.sha + "/check-runs?per_page=100");
  const status = await body<{ statuses: GhStatus[] }>(base + "/commits/" + ship.sha + "/status");
  const checkRows = [...(checks ? checkStages(checks) : kept("check:")), ...(status ? capRows((status.statuses ?? []).map(statusStage)) : kept("status:"))];

  // Deployments of this commit, or of a later one on the base that contains it: per environment, the newest.
  let depStages: ShipStage[];
  let followed: Record<string, GhDeployment>;
  const exact = await body<GhDeployment[]>(base + "/deployments?sha=" + ship.sha + "&per_page=20");
  const recent = await body<GhDeployment[]>(base + "/deployments?per_page=20");
  if (!exact && !recent) {
    depStages = kept("dep:");
    followed = old.deployments ?? {};
  } else {
    const since = (old.mergedAt ?? ship.startedAt) - 60_000;
    const ms = (iso?: string) => (iso && !Number.isNaN(Date.parse(iso)) ? Date.parse(iso) : 0);
    const later: GhDeployment[] = [];
    for (const d of recent ?? []) if (d.sha !== ship.sha && ms(d.created_at) >= since && (await contains(d.sha))) later.push(d);
    const byEnv = new Map<string, GhDeployment>();
    for (const d of [...Object.values(old.deployments ?? {}), ...(exact ?? []), ...later].toSorted((a, b) => b.id - a.id)) if (!byEnv.has(d.environment)) byEnv.set(d.environment, d);
    depStages = [];
    for (const d of [...byEnv.values()].toSorted((a, b) => a.id - b.id)) {
      const statuses = await body<GhDeploymentStatus[]>(base + "/deployments/" + d.id + "/statuses?per_page=1");
      depStages.push(deploymentStage(d, statuses?.[0], ship.sha));
    }
    followed = Object.fromEntries(byEnv);
  }
  const poll: ShipPoll = {
    bodies,
    jobsRead,
    contains: Object.fromEntries(Object.entries(known).slice(-MAX_CONTAINS)),
    deployments: followed,
    ...(old.mergedAt ? { mergedAt: old.mergedAt } : {}),
    ...(old.doneAt ? { doneAt: old.doneAt } : {}),
  };
  return { stages: [...runStages, ...checkRows, ...depStages].map(webLinks), poll };
}

// ---------------------------------------------------------------- saving, cards, the agent

const viewKey = (s: ShipCore) => JSON.stringify(shipView(s));

/** The ship's card in the session's transcript (the bridge appends it; a sleeping session's when it next connects). */
const sendCard = (env: RuntimeEnv, s: Ship) => sessionCard(env, s.sessionId, [{ type: "ship", ship: shipView(s) }], "ship:" + viewKey(s));

/** Whether the agent can be woken for this ship: the session is live (not archived, not being deleted) and leads the PR (prStore.ts, LEADS). */
async function wakeable(env: RuntimeEnv, ship: Ship) {
  const r = await env.DB.prepare("select archived, deleting from runtime_sessions where id = ?").bind(ship.sessionId).first<{ archived: number; deleting: number }>();
  return !!r && !r.archived && !r.deleting && (await leads(env, ship.sessionId, ship.repo, ship.number));
}

/** A deployed / ship_failed notification, rendered as apps/server renders it (core notifyRender), as the session's notify command. */
async function notifyAgent(env: RuntimeEnv, ship: Ship, kind: "deployed" | "ship_failed", summary: string) {
  const n = renderNotification([{ repo: ship.repo, number: ship.number, url: ship.url, title: ship.title, baseRef: ship.baseRef, ciFixAttempts: 0, items: [{ kind, summary }] }]);
  const cid = ("ship-" + ship.id + "-" + kind).slice(0, 64);
  try {
    await dispatch(env, ship.sessionId, { t: "notify" }, { queued: true, command: { cid, body: JSON.stringify({ t: "notify", id: cid, text: n.text, kinds: n.kinds, prs: n.prs }), by: "github" } });
  } catch (e) {
    console.error("ships: could not notify the agent", e instanceof Error ? e.message : e);
  }
}

/** Saves the ship if nobody saved it since it was read (rev). Then its card when what it shows changed. */
async function save(env: RuntimeEnv, ship: Ship, next: Ship, poll: ShipPoll): Promise<boolean> {
  const { meta } = await env.DB.prepare("update runtime_ships set stages = ?, status = ?, agent = ?, poll = ?, ended_at = ?, rev = rev + 1 where id = ? and rev = ?")
    .bind(JSON.stringify(next.stages), next.status, next.agent ? JSON.stringify(next.agent) : null, JSON.stringify(poll), next.endedAt ?? null, ship.id, ship.rev)
    .run();
  if (meta.changes !== 1) return false;
  if (viewKey(ship) !== viewKey(next)) await sendCard(env, next);
  return true;
}

/** Applies one observation (apps/server applyShip): the agent's part, the status, the save. */
async function apply(env: RuntimeEnv, ship: Ship, obs: { stages: ShipStage[]; poll: ShipPoll }, now: number) {
  const involved = involveAgent(ship.agent, obs.stages, ship, await wakeable(env, ship), now);
  const d = decide(ship.startedAt, involved.stages, ship.poll?.doneAt, now);
  const { agent, stages } = d.end && involved.agent.verify?.state === "pending" ? closeVerify(involved.agent, obs.stages, now) : involved;
  const { doneAt: _, ...poll } = obs.poll;
  const next: Ship = { ...ship, stages, agent, status: d.status, ...(d.end ? { endedAt: now } : {}) };
  if (!(await save(env, ship, next, { ...poll, readAt: now, ...(d.doneAt !== undefined ? { doneAt: d.doneAt } : {}) }))) return false;
  // Sent once: the save that recorded deployedAt / failedAt is the only one that sees them new.
  for (const n of involved.notify) await notifyAgent(env, next, n.kind, n.summary);
  return true;
}

/**
 * Reads one open ship again and applies what GitHub says. No installation for the repository any more keeps the last stages, so
 * time still ends the watch; a rate limit skips this pass.
 */
export async function refreshShip(env: RuntimeEnv, id: number, opts: { minGapMs?: number; now?: number; priority?: Priority } = {}) {
  const ship = await getShip(env, id);
  if (!ship || ship.endedAt !== undefined) return false;
  const now = opts.now ?? Date.now();
  if (opts.minGapMs && now - (ship.poll?.readAt ?? 0) < opts.minGapMs) return false;
  let read: (path: string) => Promise<GateRead>;
  try {
    read = await githubReader(env as GithubAppEnv, ship.orgId, ship.repo, opts.priority ?? "event");
  } catch (e) {
    if (!(e instanceof GithubAppError)) throw e;
    return apply(env, ship, { stages: ship.stages.filter((s) => s.kind !== "verify"), poll: ship.poll ?? {} }, now);
  }
  let obs: { stages: ShipStage[]; poll: ShipPoll };
  try {
    obs = await observe(read, ship);
  } catch (e) {
    if (e instanceof GhGone) return apply(env, ship, { stages: ship.stages.filter((s) => s.kind !== "verify"), poll: ship.poll ?? {} }, now);
    if (e instanceof GhFatal) {
      if (!e.held) console.error("ships: " + ship.repo + "#" + ship.number + ": " + e.message + ", skipped this pass");
      return false;
    }
    throw e;
  }
  return apply(env, ship, obs, now);
}

// ---------------------------------------------------------------- the App's webhooks

type Payload = {
  action?: string;
  installation?: { id?: number };
  repository?: { full_name?: string; default_branch?: string };
  pull_request?: { number: number; title?: string; html_url?: string; merged?: boolean; merge_commit_sha?: string | null; merged_at?: string | null; base?: { ref?: string } };
};

/** Sessions following this PR in orgs linked to the webhook's installation (as src/runtime/github.ts notifies them). */
async function subscribers(env: RuntimeEnv, repo: string, number: number, installation: number) {
  const { results } = await env.DB.prepare(
    "select s.session_id, s.org_id from runtime_pr_subscriptions s join runtime_sessions r on r.id = s.session_id" +
      " where s.repo = ? and s.number = ? and r.deleting = 0" +
      " and exists (select 1 from github_installations g where g.installation_id = ? and g.org_id = s.org_id and g.suspended_at is null)",
  )
    .bind(repo, number, installation)
    .all<{ session_id: string; org_id: string }>();
  return results;
}

/** Starts one ship for a followed merge. A webhook and a REST read may observe the same merge concurrently. */
export async function startShip(env: RuntimeEnv, merge: { sessionId: string; repo: string; number: number; title?: string | null; url?: string; baseRef: string; sha: string; mergedAt?: number }) {
  const { sessionId, repo, number, title, url, baseRef, sha, mergedAt } = merge;
  const now = Date.now();
  // A new follower can catch a live ship, but following an old merged PR should not restart its deployment watch.
  const latestSubscription = mergedAt !== undefined && now - mergedAt >= SHIP_MAX_MS ? mergedAt : now;
  const row = await env.DB.prepare(
    "insert into runtime_ships (session_id, org_id, repo, number, url, title, base_ref, sha, status, stages, poll, started_at)" +
      " select s.session_id, s.org_id, s.repo, s.number, ?, ?, ?, ?, 'watching', '[]', ?, ?" +
      " from runtime_pr_subscriptions s join runtime_sessions r on r.id = s.session_id" +
      " where s.session_id = ? and s.repo = ? and s.number = ? and r.deleting = 0 and s.created_at <= ?" +
      " on conflict (session_id, repo, number) do nothing returning *",
  )
    .bind(
      url ?? "https://github.com/" + repo + "/pull/" + number,
      title?.slice(0, 300) ?? null,
      baseRef,
      sha,
      mergedAt ? JSON.stringify({ mergedAt }) : null,
      mergedAt ?? now,
      sessionId,
      repo,
      number,
      latestSubscription,
    )
    .first<Row>();
  if (row) await sendCard(env, shipOf(row));
  return row?.id;
}

/**
 * pull_request closed, merged into the repository's default branch (a stacked PR merging into its parent's branch is not a release):
 * each session that follows it starts a ship, once per PR per session. Runs before the closed PR's subscriptions end. Returns the
 * new ships' ids, to read at once.
 */
export async function startShips(env: RuntimeEnv, name: string, p: Payload): Promise<number[]> {
  const pr = p.pull_request;
  const repo = p.repository?.full_name?.toLowerCase();
  const installation = p.installation?.id;
  if (name !== "pull_request" || p.action !== "closed" || !pr?.merged || !pr.merge_commit_sha || !repo || !installation) return [];
  const baseRef = pr.base?.ref ?? "";
  if (!p.repository?.default_branch || baseRef !== p.repository.default_branch) return [];
  const mergedAt = pr.merged_at && !Number.isNaN(Date.parse(pr.merged_at)) ? Date.parse(pr.merged_at) : undefined;
  const ids: number[] = [];
  for (const sub of await subscribers(env, repo, pr.number, installation)) {
    const id = await startShip(env, {
      sessionId: sub.session_id,
      repo,
      number: pr.number,
      title: pr.title,
      url: pr.html_url,
      baseRef,
      sha: pr.merge_commit_sha,
      mergedAt,
    });
    if (id !== undefined) ids.push(id);
  }
  return ids;
}

/**
 * A webhook about what a merge set off: the repository's open ships it is news for (shipEventOf: its commit's, or for a finished run
 * or a deployment its branch's), of orgs linked to the installation. Every read here spends the installation's hourly budget, which
 * the agents' git and gh share, so a CI event on a pull request branch reads nothing.
 */
export async function shipsTouchedBy(env: RuntimeEnv, name: string, p: Payload): Promise<number[]> {
  const repo = p.repository?.full_name?.toLowerCase();
  const installation = p.installation?.id;
  const about = shipEventOf(name, p as never);
  if (!about || !repo || !installation) return [];
  const { results } = await env.DB.prepare(
    "select id from runtime_ships s where s.repo = ? and s.ended_at is null and (s.sha = ? or s.base_ref = ?)" +
      " and exists (select 1 from github_installations g where g.installation_id = ? and g.org_id = s.org_id and g.suspended_at is null) order by id limit 20",
  )
    .bind(repo, about.sha, about.branch ?? null, installation)
    .all<{ id: number }>();
  return results.map((r) => r.id);
}

/** The webhook's share for ships: starts them on a merge, reads them again on what merges set off. defer runs after the answer. */
export async function shipWebhook(env: RuntimeEnv, name: string, payload: Payload, defer: (p: Promise<unknown>) => void) {
  const started = await startShips(env, name, payload);
  const touched = started.length ? started : await shipsTouchedBy(env, name, payload);
  if (touched.length)
    defer(
      (async () => {
        for (const id of touched)
          await refreshShip(env, id, started.length ? {} : { minGapMs: WEBHOOK_MIN_GAP_MS }).catch((e) => console.error("ships: refresh failed", e instanceof Error ? e.message : e));
      })(),
    );
  return { ships: touched.length };
}

/** The minute cron: every open ship of a live session is read again (oldest read first), at the gate's `poll` priority. */
export async function shipTick(env: RuntimeEnv, now = Date.now()) {
  const { results } = await env.DB.prepare(
    "select s.id, s.org_id, s.repo from runtime_ships s join runtime_sessions r on r.id = s.session_id" +
      " where s.ended_at is null and r.deleting = 0 order by coalesce(json_extract(s.poll, '$.readAt'), 0) limit ?",
  )
    .bind(TICK_LIMIT)
    .all<{ id: number; org_id: string; repo: string }>();
  let read = 0;
  for (const r of results) {
    try {
      if (await refreshShip(env, r.id, { now, priority: "poll" })) read++;
    } catch (e) {
      console.error("ships: tick", e instanceof Error ? e.message : e);
    }
  }
  return read;
}

// ---------------------------------------------------------------- the bridge's ship op (ship_verify)

export class ShipError extends Error {
  constructor(
    readonly status: number,
    readonly code: "invalid" | "not_found" | "conflict",
    message: string,
  ) {
    super(message);
  }
}

/**
 * The bridge's ship op, the agent's ship_verify tool (apps/server shipOp): records its check of the live deployment on the session's
 * ship that waits for one; a failed check fails the ship.
 */
export async function shipOp(env: RuntimeEnv, s: SessionRow, args: Record<string, unknown>): Promise<{ text: string }> {
  if (args.action !== "verify") throw new ShipError(400, "invalid", "unknown ship action");
  if (typeof args.ok !== "boolean" || typeof args.note !== "string" || !args.note.trim()) throw new ShipError(400, "invalid", "`ok` and a non-empty `note` are required");
  const ok = args.ok;
  const note = args.note;
  // The agent's screenshot of the live page (the bridge shared it first): an image id of this org, shown on the card under the note.
  const image = typeof args.image === "string" && /^[0-9a-f]{32}$/.test(args.image) ? args.image : undefined;
  const pr = typeof args.repo === "string" && typeof args.number === "number" ? { repo: args.repo.toLowerCase(), number: args.number } : null;
  const { results } = await env.DB.prepare("select * from runtime_ships where session_id = ? order by id desc").bind(s.id).all<Row>();
  const waiting = results.map(shipOf).filter((x) => x.agent?.verify?.state === "pending");
  const label = (x: Ship) => x.repo + "#" + x.number;
  const matching = pr ? waiting.filter((x) => x.repo.toLowerCase() === pr.repo && x.number === pr.number) : waiting;
  if (!pr && waiting.length > 1) throw new ShipError(400, "invalid", "Several merged PRs wait for a check (" + waiting.map(label).join(", ") + "): pass `pr` to say which one you checked.");
  const ship = matching[0];
  if (!ship?.agent?.verify)
    throw new ShipError(
      404,
      "not_found",
      pr ? pr.repo + "#" + pr.number + " is not waiting for a check." : "No merged PR of this worker is waiting for verification: ship_verify answers a `deployed` notification.",
    );
  const now = Date.now();
  const verify = { ...ship.agent.verify, state: ok ? ("passed" as const) : ("failed" as const), note: note.trim().slice(0, 300), ...(image ? { image } : {}), at: now };
  const agent = { ...ship.agent, verify };
  const stages = [...ship.stages.filter((x) => x.kind !== "verify"), verifyStage(verify, agent.deployedAt ?? now)];
  const d = decide(ship.startedAt, stages, ship.poll?.doneAt, now);
  const next: Ship = { ...ship, stages, agent, status: d.status, ...(d.end ? { endedAt: now } : {}) };
  if (!(await save(env, ship, next, { ...ship.poll, ...(d.doneAt !== undefined ? { doneAt: d.doneAt } : {}) })))
    throw new ShipError(409, "conflict", "The ship changed while recording your check: call ship_verify again.");
  return {
    text: ok
      ? "Recorded: #" + ship.number + " verified on " + verify.env + ". The ship card shows your note" + (image ? " and the screenshot." : ".")
      : "Recorded: #" +
        ship.number +
        " failed verification on " +
        verify.env +
        ". Open a fix-forward PR, or a revert PR when the fix is not obvious, and tell the user when it is ready to merge (they merge it from the pull request panel). Do not deploy or roll back yourself.",
  };
}
