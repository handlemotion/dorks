// Prod-like testing, the gate (docs/prod-like-testing.md, "Gate"): an A/B run of a PR's base and head commits on the same box,
// against the same branch data, compared on error groups, error rate, queries per request and p95, and posted as the
// `Dorks / Verification` check run on the head commit (src/github/checks.ts).
//
// The box runs it ([redacted]/dorks infra/bridge, the verification_run tool): it starts each commit's service in turn, replays the
// repository's load scripts against it (GET and HEAD only unless the org allows writes), and measures each route's latency itself.
// Each half reports to Sentry under its own environment (box-<id>-base, box-<id>-head). The bridge op `prodlike` is how it talks to
// the Worker:
//
//   {action: "start", baseSha, headSha, draft?}               -> run ID, telemetry settings, and fresh databases when configured
//   {action: "report", runId, base, head, background: true}   -> durable handoff and preliminary HTTP result
//   {action: "report", runId, base, head, final?}              -> older bridges poll until Sentry is ready or final is true
//   {action: "abort", runId}                       -> the run failed on the box: its branches go now
//   {action: "get", runId?}                        -> a run of this session (the latest by default)
//
// draft: head is the box's working tree with uncommitted changes. It is compared like any run but never posted as a check (the check
// would name a commit that does not hold them).
//
// The client-side numbers (requests, failures, per-round p95) come from the box; errors, server p95 and queries per request come from
// Sentry, read here under the box's own environments. The agent runs the box, so a check is evidence, not proof.
import { isPaidPlan, planForOrg } from "../entitlements";
import type { RuntimeEnv } from "../runtime/env";
import { CheckError, CHECK_NAME, pendingCheckRun, postCheckRun } from "../github/checks";
import { compare, markdown, type Comparison, type Half, type ServerHalf } from "./gateCompare";
import { prodlikeAllowance } from "./limits";
import { dropRunBranches, runBranchNames, runBranches } from "./store";
import { sessionCard } from "../runtime/chatCards";
import { activeTelemetry, boxEnvironment, errorGroups, prodlikeSettings, routeMetrics, spanUsage, sentryTarget, TelemetryError } from "./traces";

/**
 * Whether the org's plan includes prod-like testing: Dorks Teams. The single switch for the plan gate.
 */
export async function prodlikeAllowed(env: RuntimeEnv, orgId: string): Promise<boolean> {
  return isPaidPlan(await planForOrg(env, orgId));
}

// ---- the bridge op

export class GateError extends Error {
  readonly status: 400 | 404 | 409;
  /** Codes of @dorks/shared's AppError (never forbidden: that one stops the bridge). */
  readonly code: "invalid" | "not_found" | "not_configured" | "limit";
  constructor(status: GateError["status"], code: GateError["code"], message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type RunRow = {
  id: string;
  session_id: string;
  org_id: string;
  repo: string | null;
  base_sha: string;
  head_sha: string;
  state: string;
  verdict: string | null;
  metrics: string | null;
  check_run_id: number | null;
  check_url: string | null;
  branches: string | null;
  draft: number;
  report: string | null;
  final_metrics: string | null;
  sample_rate: number | null;
  created_at: number;
  updated_at: number;
};

/** The verdict in a few words, for the chat's scene: what got worse, or how much held. */
function shortVerdict(c: { verdict: string; rows: { findings: string[] }[]; newErrors: unknown[] }) {
  if (c.verdict === "neutral") return "nothing to compare";
  const worse = c.rows.filter((r) => r.findings.some((f) => !f.includes("too few") && f !== "new in head")).length;
  if (c.verdict === "success") return `${c.rows.length} route${c.rows.length === 1 ? "" : "s"} held`;
  const parts = [c.newErrors.length ? `${c.newErrors.length} new error${c.newErrors.length === 1 ? "" : "s"}` : "", worse ? `${worse} route${worse === 1 ? "" : "s"} worse` : ""];
  return parts.filter(Boolean).join(" · ");
}

type Step = { label: string; state: "pending" | "running" | "passed" | "failed" | "skipped"; detail?: string; issues?: string[] };

/** What got worse, one line each, for the chat's Compare row (it lists them on hover): new error groups first, then routes. */
function issuesOf(c: { rows: { route: string; findings: string[] }[]; newErrors: { title: string; count: number }[] }) {
  const errors = c.newErrors.map((e) => `New error: ${e.title.replaceAll("\n", " ")} (${e.count}×)`);
  const routes = c.rows
    .map((r) => ({ route: r.route, bad: r.findings.filter((f) => !f.includes("too few") && f !== "new in head") }))
    .filter((r) => r.bad.length)
    .map((r) => `${r.route}: ${r.bad.join("; ")}`);
  return [...errors, ...routes].slice(0, 20).map((s) => s.slice(0, 300));
}
const STEP_STATES = new Set(["pending", "running", "passed", "failed", "skipped"]);

/** The box's steps for the chat's card, checked (they are shown to the session's members); null when they are not a valid list. */
function stepsOf(v: unknown): Step[] | null {
  if (!Array.isArray(v) || v.length > 16) return null;
  const out: Step[] = [];
  for (const x of v as Record<string, unknown>[]) {
    if (!x || typeof x.label !== "string" || !x.label || x.label.length > 120 || !STEP_STATES.has(x.state as string)) return null;
    if (x.detail !== undefined && (typeof x.detail !== "string" || x.detail.length > 200)) return null;
    out.push({ label: x.label, state: x.state as Step["state"], ...(typeof x.detail === "string" ? { detail: x.detail } : {}) });
  }
  return out;
}

/** The run as a `preview_run` card in the session's chat (handlemotion/dorks packages/shared events.ts): one card, updated in place. */
async function card(
  env: RuntimeEnv,
  sessionId: string,
  run: RunRow,
  v: { status: "running" | "done" | "failed"; steps: Step[]; verdict?: string; title?: string; checkUrl?: string | null; error?: string; finishedAt?: number },
) {
  const view = { id: run.id, baseSha: run.base_sha, headSha: run.head_sha, draft: !!run.draft, startedAt: run.created_at, ...v };
  return sessionCard(env, sessionId, [{ type: "preview_run", run: view }], `preview-run|${JSON.stringify(view)}`);
}

async function ownRun(env: RuntimeEnv, sessionId: string, runId: unknown): Promise<RunRow> {
  if (typeof runId !== "string") throw new GateError(400, "invalid", "runId is required");
  const run = await env.DB.prepare("select * from prodlike_runs where id = ? and session_id = ?").bind(runId, sessionId).first<RunRow>();
  if (!run) throw new GateError(404, "not_found", "No such run of this session");
  return run;
}

/** Deletes a run's branches and forgets them; a provider error keeps them for the session's destroy job (store.ts dropBranch). */
async function releaseBranches(env: RuntimeEnv, orgId: string, sessionId: string, run: Pick<RunRow, "id" | "branches">) {
  if (!run.branches) return;
  try {
    await dropRunBranches(env, orgId, sessionId, Object.values(JSON.parse(run.branches) as Record<string, string>));
    await env.DB.prepare("update prodlike_runs set branches = null where id = ?").bind(run.id).run();
  } catch (e) {
    console.error(`prodlike run ${run.id.slice(0, 8)}: branches not deleted yet: ${e instanceof Error ? e.message : e}`);
  }
}
const SHA = /^[0-9a-f]{40}$/;
/** The Sentry share of ingestion a report waits for before it compares (unless final). */
const INGESTED = 0.9;

function half(v: unknown, what: string): Half {
  const h = v as Half | null;
  if (!h || typeof h !== "object" || typeof h.sha !== "string" || !SHA.test(h.sha) || !Array.isArray(h.rounds) || h.rounds.length > 20)
    throw new GateError(400, "invalid", `${what} must be {sha, rounds}`);
  const rounds = h.rounds.map((r) => {
    if (!r || typeof r !== "object" || Object.keys(r).length > 200) throw new GateError(400, "invalid", `${what}.rounds: at most 200 routes a round`);
    return Object.fromEntries(
      Object.entries(r).map(([route, m]) => {
        if (route.length > 200 || typeof m?.requests !== "number" || typeof m.failures !== "number" || !(m.p95Ms === null || typeof m.p95Ms === "number"))
          throw new GateError(400, "invalid", `${what}.rounds: {route: {requests, failures, p95Ms}}`);
        return [route, { requests: m.requests, failures: m.failures, p95Ms: m.p95Ms }];
      }),
    );
  });
  return { sha: h.sha, rounds };
}

function runView(run: RunRow) {
  const report = run.state === "ingesting" && run.report ? (JSON.parse(run.report) as Report) : null;
  let metrics: Partial<Metrics> = run.metrics ? (JSON.parse(run.metrics) as Metrics) : {};
  if (report) {
    const preview = compare(report.base, report.head, noServer);
    if (run.sample_rate !== null) preview.notes[0] = "Preliminary HTTP comparison. Sentry evidence is still being collected.";
    metrics = metricsFor(run, report, preview);
  }
  return {
    runId: run.id,
    state: run.state,
    verdict: metrics.comparison?.verdict ?? run.verdict,
    baseSha: run.base_sha,
    headSha: run.head_sha,
    checkUrl: run.check_url,
    draft: !!run.draft,
    ...metrics,
    createdAt: run.created_at,
  };
}

export async function prodlikeOp(env: RuntimeEnv, s: { id: string; org_id: string }, args: Record<string, unknown>, defer?: (task: Promise<unknown>) => void) {
  if (!(await prodlikeAllowed(env, s.org_id))) throw new GateError(409, "not_configured", "Production-like testing comes with Dorks Teams");
  const action = args.action;
  if (action === "get") {
    const r =
      typeof args.runId === "string"
        ? await env.DB.prepare("select * from prodlike_runs where id = ? and session_id = ?").bind(args.runId, s.id).first<RunRow>()
        : await env.DB.prepare("select * from prodlike_runs where session_id = ? order by created_at desc limit 1").bind(s.id).first<RunRow>();
    return r ? runView(r) : null;
  }
  if (action === "start") {
    const t = await activeTelemetry(env, s.org_id);
    if (typeof args.baseSha !== "string" || !SHA.test(args.baseSha) || typeof args.headSha !== "string" || !SHA.test(args.headSha))
      throw new GateError(400, "invalid", "baseSha and headSha must be full commit shas");
    // The month's allowance (limits.ts): past it, A/B runs pause until the 1st.
    const paused = (await prodlikeAllowance(env, s.org_id)).paused;
    if (paused.traces || paused.data) throw new GateError(409, "limit", `${paused.traces ?? paused.data} Test on the box's running servers meanwhile.`);
    let budget: Awaited<ReturnType<typeof spanUsage>> | null = null;
    if (t) {
      budget = await spanUsage(env, t.target, t.settings, s.id).catch((e) => (console.error("prodlike: span usage", e instanceof Error ? e.message : e), null));
      if (budget && budget.remaining < budget.budget * 0.1)
        throw new GateError(409, "limit", `This box used ${budget.spans} of its ${budget.budget} spans in the last hour; run again later or with less load`);
    }
    const row = await env.DB.prepare("select repo from runtime_sessions where id = ?").bind(s.id).first<{ repo: string | null }>();
    // A run of this session that never reported or aborted (the agent stopped mid-run) gives its branches back first: one run's worth at most.
    const { results: stale } = await env.DB.prepare("select id, branches from prodlike_runs where session_id = ? and branches is not null and state != 'ingesting'")
      .bind(s.id)
      .all<Pick<RunRow, "id" | "branches">>();
    for (const r of stale) await releaseBranches(env, s.org_id, s.id, r);
    const id = crypto.randomUUID();
    const now = Date.now();
    const draft = args.draft === true;
    await env.DB.prepare(
      "insert into prodlike_runs (id, session_id, org_id, repo, base_sha, head_sha, state, draft, created_at, updated_at, sample_rate) values (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)",
    )
      .bind(id, s.id, s.org_id, row?.repo ?? null, args.baseSha, args.headSha, draft ? 1 : 0, now, now, t?.settings.tracesSampleRate ?? null)
      .run();
    // Each half on a fresh branch of the scrubbed parent. Failing that, the run goes on with the box's own branch (the bridge says so).
    // Their names are recorded first: whatever a failed create leaves behind is found by name and deleted (here, or at the next start
    // or the session's end when the provider cannot delete it now).
    await env.DB.prepare("update prodlike_runs set branches = ? where id = ?")
      .bind(JSON.stringify(runBranchNames(s.id, id)), id)
      .run();
    const dbs = await runBranches(env, s.org_id, s.id, id).then(
      async (made) => (made ? made : (await env.DB.prepare("update prodlike_runs set branches = null where id = ?").bind(id).run(), null)), // no data source: nothing made
      async (e) => {
        console.error(`prodlike run ${id.slice(0, 8)}: no branches: ${e instanceof Error ? e.message : e}`);
        await releaseBranches(env, s.org_id, s.id, { id, branches: JSON.stringify(runBranchNames(s.id, id)) });
        return null;
      },
    );

    const settings = t?.settings ?? (await prodlikeSettings(env, s.org_id));
    return {
      runId: id,
      backgroundReport: true,
      environments: t ? { base: boxEnvironment(s.id, "base"), head: boxEnvironment(s.id, "head") } : null,
      dsn: t?.target.dsn ?? null,
      sampleRate: settings.tracesSampleRate,
      writes: settings.writes,
      budget,
      databases: dbs ? { envVar: dbs.envVar, base: dbs.base.url, head: dbs.head.url } : null,
    };
  }
  if (action === "progress") {
    const run = await ownRun(env, s.id, args.runId);
    const steps = stepsOf(args.steps);
    if (run.state === "running" && steps) await card(env, s.id, run, { status: "running", steps });
    return { ok: true };
  }
  if (action === "abort") {
    const run = await ownRun(env, s.id, args.runId);
    const aborted = await env.DB.prepare("update prodlike_runs set state = 'aborted', updated_at = ? where id = ? and state = 'running'").bind(Date.now(), run.id).run();
    if (aborted.meta.changes) {
      await releaseBranches(env, s.org_id, s.id, run);
      const error = typeof args.error === "string" ? args.error.slice(0, 1000) : "The run stopped on the box.";
      await card(env, s.id, run, { status: "failed", steps: stepsOf(args.steps) ?? [], error, finishedAt: Date.now() });
    }
    return { runId: run.id, state: aborted.meta.changes ? "aborted" : (await ownRun(env, s.id, run.id)).state };
  }
  if (action === "report") {
    const run = await ownRun(env, s.id, args.runId);
    if (run.state === "done" || run.state === "ingesting") return runView(run);
    if (run.state === "aborted") throw new GateError(409, "invalid", "This run was aborted; start another");
    const base = half(args.base, "base"),
      head = half(args.head, "head");
    if (base.sha !== run.base_sha || head.sha !== run.head_sha) throw new GateError(400, "invalid", "the report's shas are not the run's");
    const report = { base, head, steps: stepsOf(args.steps) ?? [], reportedAt: Date.now() };
    if (args.background === true) {
      const queued = await env.DB.prepare("update prodlike_runs set state = 'ingesting', report = ?, next_attempt_at = ?, updated_at = ? where id = ? and state = 'running' returning *")
        .bind(JSON.stringify(report), report.reportedAt, report.reportedAt, run.id)
        .first<RunRow>();
      const saved = queued ?? (await ownRun(env, s.id, run.id));
      if (saved.state === "aborted") throw new GateError(409, "invalid", "This run was aborted; start another");
      if (queued && defer) defer(finalizeDueRun(env, run.id).catch((e) => console.error("prodlike: could not kick finalization", e)));
      return runView(saved);
    }
    await releaseBranches(env, s.org_id, s.id, run);
    return legacyReport(env, run, report, args.final === true);
  }
  throw new GateError(400, "invalid", "action must be start, progress, report, abort or get");
}

type Report = { base: Half; head: Half; steps: Step[]; reportedAt: number };
type Metrics = ReturnType<typeof metricsFor>;
type Server = { base: ServerHalf; head: ServerHalf };
const noServer: Server = { base: null, head: null };
const TRACE_WAIT = 180_000;
const FIRST_TRACE_READ = 30_000;
const RETRY = 30_000;
const LEASE = 120_000;
const PUBLISH_WAIT = 10 * 60_000;

function metricsFor(run: RunRow, report: Report, comparison: Comparison, checkNote: string | null = null, tracesUnavailable = false) {
  const rounds = Math.max(report.base.rounds.length, report.head.rounds.length);
  return { comparison, ...markdown(comparison, { baseSha: run.base_sha, headSha: run.head_sha, rounds }), checkName: CHECK_NAME, checkNote, tracesUnavailable };
}

async function evidence(env: RuntimeEnv, run: RunRow, target: NonNullable<ReturnType<typeof sentryTarget>>, w: { start: number; end: number }): Promise<Server> {
  const read = async (which: "base" | "head"): Promise<ServerHalf> => {
    const envs = [boxEnvironment(run.session_id, which)];
    const [routes, errors] = await Promise.all([routeMetrics(env, target, envs, w), errorGroups(env, target, envs, w)]);
    return { routes, errors };
  };
  const [base, head] = await Promise.all([read("base"), read("head")]);
  return { base, head };
}

const sent = (h: Half) => h.rounds.reduce((a, r) => a + Object.values(r).reduce((b, m) => b + m.requests, 0), 0);
const seen = (h: ServerHalf) => (h?.routes ?? []).reduce((a, r) => a + r.requests, 0);

function hasCoverage(report: Report, server: Server, rate: number) {
  return seen(server.base) >= sent(report.base) * rate * INGESTED && seen(server.head) >= sent(report.head) * rate * INGESTED;
}

function noCheckReason(run: RunRow, enabled: boolean) {
  if (run.draft) return "Uncommitted changes: compared, not posted as a check";
  if (!run.repo) return "A chat session has no repository to post a check on";
  return enabled ? null : "Posting the check is off for this team";
}

async function finish(env: RuntimeEnv, run: RunRow, report: Report, metrics: Metrics, check: { id: number; url: string } | null) {
  const finishedAt = Date.now();
  const c = metrics.comparison;
  await env.DB.prepare(
    "update prodlike_runs set state = 'done', verdict = ?, metrics = ?, check_run_id = ?, check_url = ?, updated_at = ?, next_attempt_at = null, report = null, final_metrics = null where id = ?",
  )
    .bind(c.verdict, JSON.stringify(metrics), check?.id ?? null, check?.url ?? null, finishedAt, run.id)
    .run();
  const steps = report.steps.map((st, i, all) =>
    i === all.length - 1
      ? { ...st, state: c.verdict === "failure" ? ("failed" as const) : ("passed" as const), detail: shortVerdict(c), ...(c.verdict === "failure" ? { issues: issuesOf(c) } : {}) }
      : st.state === "running"
        ? { ...st, state: metrics.tracesUnavailable ? ("skipped" as const) : ("passed" as const), ...(metrics.tracesUnavailable ? { detail: "No Sentry evidence available" } : {}) }
        : st,
  );
  await card(env, run.session_id, run, { status: "done", steps, verdict: c.verdict, title: metrics.title, checkUrl: check?.url ?? null, finishedAt });
  return { runId: run.id, state: "done", verdict: c.verdict, title: metrics.title, summary: metrics.summary, checkUrl: check?.url ?? null, checkNote: metrics.checkNote };
}

/** Older bridges poll their report until it is final. */
async function legacyReport(env: RuntimeEnv, run: RunRow, report: Report, final: boolean) {
  const t = await activeTelemetry(env, run.org_id);
  let server = noServer;
  if (t) {
    try {
      server = await evidence(env, run, t.target, { start: run.created_at - 60_000, end: Date.now() + 60_000 });
      if (!final && !hasCoverage(report, server, t.settings.tracesSampleRate))
        return { state: "ingesting", seen: { base: seen(server.base), head: seen(server.head) }, sent: { base: sent(report.base), head: sent(report.head) } };
    } catch (e) {
      if (!(e instanceof TelemetryError)) throw e;
      console.error(`prodlike ${run.id.slice(0, 8)}: Sentry unavailable: ${e.message}`);
    }
  }
  const metrics = metricsFor(run, report, compare(report.base, report.head, server), noCheckReason(run, (t?.settings ?? (await prodlikeSettings(env, run.org_id))).check));
  let check = null;
  if (!metrics.checkNote && run.repo) {
    try {
      check = await postCheckRun(env, run.org_id, run.repo, run.head_sha, { ...metrics, conclusion: metrics.comparison.verdict, externalId: run.id });
    } catch (e) {
      if (!(e instanceof CheckError)) throw e;
      metrics.checkNote = e.message;
    }
  }
  return finish(env, run, report, metrics, check);
}

async function collect(env: RuntimeEnv, run: RunRow, report: Report): Promise<Metrics | null> {
  let server = noServer;
  let note: string | undefined;
  if (run.sample_rate !== null) {
    const elapsed = Date.now() - report.reportedAt;
    if (elapsed < (run.sample_rate === 0 ? TRACE_WAIT : FIRST_TRACE_READ)) return null;
    const target = sentryTarget(env);
    if (target) {
      try {
        // Keep the window fixed while the box moves on to other runs.
        server = await evidence(env, run, target, { start: run.created_at, end: report.reportedAt });
        const covered = run.sample_rate === 0 || hasCoverage(report, server, run.sample_rate);
        if (!covered && elapsed < TRACE_WAIT) return null;
        if (!covered)
          note = `Sentry coverage was incomplete at the collection deadline (${seen(server.base)}/${sent(report.base)} base and ${seen(server.head)}/${sent(report.head)} head requests observed). Server metrics reflect the samples available.`;
      } catch (e) {
        if (elapsed < TRACE_WAIT) return null;
        console.error(`prodlike ${run.id.slice(0, 8)}: Sentry read failed:`, e instanceof Error ? e.message : e);
        note = "Sentry could not be read before the collection deadline.";
      }
    } else note = "Sentry is no longer configured.";
  }
  const noEvidence = run.sample_rate !== null && ![server.base, server.head].some((half) => half?.routes.length || half?.errors.length);
  const comparison = compare(report.base, report.head, noEvidence ? noServer : server);
  if (note) comparison.notes.push(note);
  return metricsFor(run, report, comparison, null, noEvidence);
}

async function advance(env: RuntimeEnv, run: RunRow, report: Report) {
  let check = run.check_run_id === null ? null : { id: run.check_run_id, url: run.check_url! };
  let checkNote = check || run.draft || !run.repo ? noCheckReason(run, true) : noCheckReason(run, (await prodlikeSettings(env, run.org_id)).check);
  let retryCheck = false;
  if (!check && !checkNote && run.repo) {
    try {
      check = await pendingCheckRun(env, run.org_id, run.repo, run.head_sha, {
        externalId: run.id,
        title: "Verification in progress",
        summary: "HTTP replay is complete. Dorks Cloud is finalizing the verification.",
      });
      await env.DB.prepare("update prodlike_runs set check_run_id = ?, check_url = ? where id = ?").bind(check.id, check.url, run.id).run();
    } catch (e) {
      checkNote = e instanceof CheckError ? e.message : "GitHub could not be reached to post the check.";
      retryCheck = (!(e instanceof CheckError) || e.retryable) && Date.now() - report.reportedAt < PUBLISH_WAIT;
    }
  }

  // A retry of the GitHub update must use the same comparison, without another Sentry read.
  const finalMetrics = run.final_metrics ? (JSON.parse(run.final_metrics) as Metrics) : await collect(env, run, report);
  if (!finalMetrics) {
    await card(env, run.session_id, run, { status: "running", steps: report.steps, checkUrl: check?.url ?? null });
    return;
  }
  if (!run.final_metrics) await env.DB.prepare("update prodlike_runs set final_metrics = ? where id = ?").bind(JSON.stringify(finalMetrics), run.id).run();
  if (retryCheck) return;
  if (check && run.repo) {
    try {
      check = await postCheckRun(env, run.org_id, run.repo, run.head_sha, { ...finalMetrics, conclusion: finalMetrics.comparison.verdict, externalId: run.id }, check.id);
    } catch (e) {
      // An existing required check stays pending on transient GitHub failures. Retry the same ID.
      if (!(e instanceof CheckError) || e.retryable) throw e;
      checkNote = e.message;
    }
  }
  await finish(env, run, report, { ...finalMetrics, checkNote }, check);
}

/** Claim one pass with a lease. D1 retains replay input across Worker or sandbox restarts. */
async function finalizeDueRun(env: RuntimeEnv, id: string) {
  const now = Date.now();
  const run = await env.DB.prepare("update prodlike_runs set next_attempt_at = ? where id = ? and state = 'ingesting' and next_attempt_at <= ? returning *")
    .bind(now + LEASE, id, now)
    .first<RunRow>();
  if (!run?.report) return;
  const advanceRun = async () => {
    try {
      await advance(env, run, JSON.parse(run.report!) as Report);
    } catch (e) {
      console.error(`prodlike ${id.slice(0, 8)}: finalization will retry:`, e instanceof Error ? e.message : e);
    }
    await env.DB.prepare("update prodlike_runs set next_attempt_at = ? where id = ? and state = 'ingesting' and next_attempt_at = ?")
      .bind(Date.now() + RETRY, id, now + LEASE)
      .run();
  };
  await Promise.all([advanceRun(), releaseBranches(env, run.org_id, run.session_id, run)]);
}

export async function finalizeVerificationRuns(env: RuntimeEnv) {
  const { results } = await env.DB.prepare("select id from prodlike_runs where state = 'ingesting' and next_attempt_at <= ? order by next_attempt_at limit 20").bind(Date.now()).all<{ id: string }>();
  const completed = await Promise.allSettled(results.map(({ id }) => finalizeDueRun(env, id)));
  for (const result of completed) if (result.status === "rejected") console.error("prodlike: could not claim finalization", result.reason);
}
