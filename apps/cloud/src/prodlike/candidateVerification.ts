import { candidateVerificationStages, verificationObservations, verificationStep, type VerificationObservation, type VerificationStep } from "@dorks/shared";
import { z } from "zod";
import { pendingCheckRun, postCheckRun } from "../github/checks";
import { sessionCard } from "../runtime/chatCards";
import type { RuntimeEnv } from "../runtime/env";
import { GateError } from "./access";
import { candidateDatabase, dropRunBranches } from "./store";
import { activeTelemetry, prodlikeSettings } from "./traces";
import { prodlikeAllowance, rememberBox } from "./limits";
import { boxEnvironment, verificationEnvironment } from "./tracesSentry";

const LEASE_MS = 60 * 60_000;
const SHA = /^[0-9a-f]{40}$/;
const readSteps = z.array(verificationStep).length(candidateVerificationStages.length);

type Session = { id: string; org_id: string };
type Run = {
  id: string;
  session_id: string;
  org_id: string;
  repo: string | null;
  branch: string | null;
  sha: string;
  draft: number;
  state: "starting" | "running" | "done" | "blocked";
  branch_name: string | null;
  steps: string;
  report: string | null;
  check_url: string | null;
  created_at: number;
  updated_at: number;
};

type Report = { observations: VerificationObservation[]; error?: string };

const lookup = (env: RuntimeEnv, sessionId: string, runId: unknown) =>
  typeof runId === "string"
    ? env.DB.prepare("select * from candidate_verifications where session_id = ? and id = ?").bind(sessionId, runId).first<Run>()
    : env.DB.prepare("select * from candidate_verifications where session_id = ? order by created_at desc limit 1").bind(sessionId).first<Run>();

function outcome(report: Report) {
  if (report.error || report.observations.some((o) => o.outcome === "blocked")) return "blocked";
  return report.observations.some((o) => o.outcome === "failed") ? "failed" : "passed";
}

function view(run: Run) {
  const report: Report | null = run.report ? JSON.parse(run.report) : null;
  const result = report ? outcome(report) : null;
  return {
    id: run.id,
    headSha: run.sha,
    repo: run.repo,
    branch: run.branch,
    draft: Boolean(run.draft),
    // A run that could not start (an error) failed; one the agent finished as blocked is done, with no verdict on the change.
    status: run.state === "blocked" && report?.error ? "failed" : run.state === "done" || run.state === "blocked" ? "done" : "running",
    verdict: result === "passed" ? "success" : result === "failed" ? "failure" : result === "blocked" ? "neutral" : null,
    error: report?.error,
    observations: report?.observations.length ? report.observations : undefined,
    steps: JSON.parse(run.steps) as VerificationStep[],
    checkUrl: run.check_url,
    startedAt: run.created_at,
    finishedAt: report ? run.updated_at : null,
  };
}

async function emit(env: RuntimeEnv, run: Run) {
  const card = view(run);
  await sessionCard(env, run.session_id, [{ type: "preview_run", run: card }], `candidate-verification|${JSON.stringify(card)}`);
}

async function release(env: RuntimeEnv, run: Run) {
  if (!run.branch_name) return;
  await dropRunBranches(env, run.org_id, run.session_id, [run.branch_name]);
  await env.DB.prepare("update candidate_verifications set branch_name = null where id = ?").bind(run.id).run();
}

export async function dropCandidateVerificationBranches(env: RuntimeEnv, sessionId: string) {
  const { results } = await env.DB.prepare("select * from candidate_verifications where session_id = ? and branch_name is not null").bind(sessionId).all<Run>();
  await Promise.all(results.map((run) => release(env, run)));
}

async function publish(env: RuntimeEnv, run: Run) {
  if (run.draft || !run.repo || run.check_url || !run.report || !(await prodlikeSettings(env, run.org_id)).check) return;
  const report = JSON.parse(run.report) as Report;
  const result = outcome(report);
  const title = result === "passed" ? "Verified" : result === "failed" ? "Verification failed" : "Verification blocked";
  const summary = report.error ?? report.observations.map((o) => `- ${o.outcome.toUpperCase()} · ${o.expected}\n  Observed: ${o.observed}\n  Evidence: ${o.evidence}`).join("\n");
  const check = await pendingCheckRun(env, run.org_id, run.repo, run.sha, { externalId: run.id, title, summary });
  const conclusion = result === "passed" ? "success" : result === "failed" ? "failure" : "neutral";
  const published = await postCheckRun(env, run.org_id, run.repo, run.sha, { title, summary, conclusion }, check.id);
  run.check_url = published.url;
  await env.DB.prepare("update candidate_verifications set check_url = ? where id = ?").bind(published.url, run.id).run();
}

async function complete(env: RuntimeEnv, run: Run, steps: VerificationStep[], report: Report) {
  const state = outcome(report) === "blocked" ? "blocked" : "done";
  const now = Date.now();
  const updated = await env.DB.prepare("update candidate_verifications set state = ?, steps = ?, report = ?, updated_at = ? where id = ? and state in ('starting', 'running') returning *")
    .bind(state, JSON.stringify(steps), JSON.stringify(report), now, run.id)
    .first<Run>();
  if (!updated) return view((await lookup(env, run.session_id, run.id))!);
  await emit(env, updated);
  await Promise.allSettled([release(env, updated), publish(env, updated)]);
  if (updated.check_url) await emit(env, updated);
  return view(updated);
}

async function begin(env: RuntimeEnv, session: Session, args: Record<string, unknown>) {
  if (typeof args.sha !== "string" || !SHA.test(args.sha)) throw new GateError(400, "invalid", "sha must be a full commit SHA");
  const id = crypto.randomUUID();
  const now = Date.now();
  const branch = `dorks_verify_${id.replaceAll("-", "")}`;
  const steps = candidateVerificationStages.map((label, i): VerificationStep => ({ label, state: i ? "pending" : "running" }));
  const inserted = await env.DB.prepare(
    `insert into candidate_verifications (id, session_id, org_id, repo, sha, draft, state, branch_name, steps, created_at, updated_at, branch)
       select ?, id, org_id, case when lower(repo) = lower(?) then repo end, ?, ?, 'starting', ?, ?, ?, ?, ?
       from runtime_sessions where id = ? and org_id = ? and deleting = 0 and archived = 0
       on conflict do nothing returning *`,
  )
    .bind(
      id,
      typeof args.repo === "string" ? args.repo : "",
      args.sha,
      args.draft === true ? 1 : 0,
      branch,
      JSON.stringify(steps),
      now,
      now,
      typeof args.branch === "string" ? args.branch.slice(0, 255) : null,
      session.id,
      session.org_id,
    )
    .first<Run>();
  if (!inserted) throw new GateError(409, "invalid", "Finish the active verification before starting another");
  await emit(env, inserted);
  try {
    const database = await candidateDatabase(env, session.org_id, session.id, branch);
    if (!database && args.requireMaskedData === true) {
      await env.DB.prepare("update candidate_verifications set branch_name = null where id = ?").bind(id).run();
      throw new GateError(409, "not_configured", "This check needs a masked production database, but no source is configured.");
    }
    const telemetry = (await prodlikeAllowance(env, session.org_id)).paused.traces ? null : await activeTelemetry(env, session.org_id);
    if (telemetry) await rememberBox(env, session.org_id, boxEnvironment(session.id));
    await env.DB.prepare("update candidate_verifications set state = 'running', branch_name = ?, updated_at = ? where id = ?")
      .bind(database ? branch : null, Date.now(), id)
      .run();
    return {
      runId: id,
      database,
      expiresAt: now + LEASE_MS,
      telemetry: telemetry ? { dsn: telemetry.target.dsn, environment: verificationEnvironment(session.id, id), sampleRate: telemetry.settings.tracesSampleRate } : null,
    };
  } catch (e) {
    const error = e instanceof GateError ? e.message : "Could not provision the verification environment";
    steps[0] = { label: steps[0]!.label, state: "failed", detail: error };
    await complete(env, (await lookup(env, session.id, id)) ?? inserted, steps, { observations: [], error });
    throw new GateError(409, "not_configured", error);
  }
}

export async function candidateVerificationOp(env: RuntimeEnv, session: Session, args: Record<string, unknown>) {
  if (args.action === "start") return begin(env, session, args);
  if (args.action !== "get" && typeof args.runId !== "string") throw new GateError(400, "invalid", "runId is required");
  const run = await lookup(env, session.id, args.runId);
  if (args.action === "get") return run ? view(run) : null;
  if (!run) throw new GateError(404, "not_found", "No such verification in this session");
  if (run.state === "done" || run.state === "blocked") return view(run);
  const steps = readSteps.safeParse(args.steps);
  if (!steps.success || steps.data.some((step, i) => step.label !== candidateVerificationStages[i])) throw new GateError(400, "invalid", "Invalid verification stages");
  if (args.action === "progress") {
    const updated = await env.DB.prepare("update candidate_verifications set steps = ? where id = ? and state = 'running' returning *").bind(JSON.stringify(steps.data), run.id).first<Run>();
    if (updated) await emit(env, updated);
    return { ok: Boolean(updated) };
  }
  if (args.action === "abort") {
    const error = typeof args.error === "string" ? args.error.slice(0, 1000) : "The verification stopped";
    return complete(env, run, steps.data, { error, observations: [] });
  }
  if (args.action === "finish") return finish(env, run, steps.data, args);
  throw new GateError(400, "invalid", "Unknown verification action");
}

async function finish(env: RuntimeEnv, run: Run, steps: VerificationStep[], args: Record<string, unknown>) {
  if (run.state !== "running" || steps.slice(0, -1).some((step) => !["passed", "skipped"].includes(step.state)))
    throw new GateError(409, "invalid", "The candidate must finish booting before reporting checks");
  const observations = verificationObservations.safeParse(args.observations);
  if (!observations.success) throw new GateError(400, "invalid", "Provide expected behavior, observed behavior, evidence, and an outcome for each check");
  if (observations.data.every((o) => o.outcome === "passed") && (typeof args.requests !== "number" || !Number.isSafeInteger(args.requests) || args.requests < 1))
    throw new GateError(400, "invalid", "A passing verification needs recorded requests");
  return complete(env, run, steps, { observations: observations.data });
}

export async function sweepCandidateVerifications(env: RuntimeEnv) {
  const now = Date.now();
  const { results } = await env.DB.prepare(
    `select * from candidate_verifications
       where (state in ('starting', 'running') and created_at < ?)
          or (state in ('done', 'blocked') and branch_name is not null)
          or (state in ('done', 'blocked') and draft = 0 and repo is not null and check_url is null and updated_at > ?)
       order by updated_at limit 20`,
  )
    .bind(now - LEASE_MS, now - LEASE_MS)
    .all<Run>();
  await Promise.allSettled(
    results.map(async (run) => {
      if (run.state === "starting" || run.state === "running") {
        const steps: VerificationStep[] = JSON.parse(run.steps);
        const step = steps.find((s) => s.state === "running");
        if (step) step.state = "failed";
        await complete(env, run, steps, { observations: [], error: "The verification environment expired" });
        return;
      }
      await Promise.allSettled([release(env, run), publish(env, run)]);
      if (run.check_url) await emit(env, run);
    }),
  );
}
