// The pure half of ships (src/runtime/ships.ts): GitHub's words as ship stages, and where a ship stands. Ported unchanged from
// handlemotion/dorks apps/server/src/services/ships.ts (docs/shipping.md), so a cloud session's Ship card reads like a Mac's.
import type { ShipStage, ShipStageState, ShipStatus, ShipView } from "@dorks/shared";

/** After everything finished, wait this long for follow-ups (a deploy workflow CI starts) before calling it shipped. */
export const SHIP_SETTLE_MS = 60_000;
/** Nothing at all on the merge commit after this long: nothing runs on a merge here. */
export const SHIP_QUIET_MS = 5 * 60_000;
/** The watch ends this long after the merge, whatever is still running (`stalled`). A failed ship is watched until then for re-runs. */
export const SHIP_MAX_MS = 60 * 60_000;
/** How long the agent has to verify a live deployment (ship_verify); @dorks/shared SHIP_VERIFY_MS. */
export const SHIP_VERIFY_MS = 20 * 60_000;
export const MAX_RUNS = 15;
const MAX_OTHERS = 15;
const MIGRATION = /migrat/i;

export type GhRun = {
  id: number;
  name?: string | null;
  event: string;
  status: string | null;
  conclusion: string | null;
  html_url: string;
  head_sha?: string;
  workflow_id?: number;
  run_started_at?: string | null;
  updated_at?: string | null;
};
type GhStep = { name: string; number: number; status: string; conclusion: string | null; started_at?: string | null; completed_at?: string | null };
export type GhJobs = {
  jobs: { id: number; name: string; status: string; conclusion: string | null; html_url?: string | null; started_at?: string | null; completed_at?: string | null; steps?: GhStep[] }[];
};
export type GhCheckRuns = {
  check_runs: {
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    details_url?: string | null;
    html_url?: string | null;
    started_at?: string | null;
    completed_at?: string | null;
    app?: { slug?: string } | null;
  }[];
};
export type GhStatus = { context: string; state: string; target_url?: string | null; description?: string | null; created_at?: string; updated_at?: string };
export type GhDeployment = { id: number; sha: string; environment: string; created_at?: string };
export type GhDeploymentStatus = { state: string; log_url?: string | null; target_url?: string | null; environment_url?: string | null; created_at?: string; updated_at?: string };

const ms = (iso: string | null | undefined) => (iso && !Number.isNaN(Date.parse(iso)) ? Date.parse(iso) : undefined);
export const short = (sha: string) => sha.slice(0, 7);

type ShipEventPayload = {
  action?: string;
  sha?: string;
  check_run?: { head_sha?: string };
  check_suite?: { head_sha?: string };
  workflow_run?: { head_sha?: string; head_branch?: string | null };
  workflow_job?: { head_sha?: string };
  deployment?: { sha?: string; ref?: string };
};

/**
 * Which open ships a webhook about CI or deployments is news for: those of its commit (`sha`), and with `branch` also every ship
 * on that branch. A ship's stages come from its merge commit's runs, checks, statuses and deployments, so only an event on that
 * commit can change them, except two things on a later commit of the base: a finished run (it may replace the merge's cancelled one)
 * and a deployment (it may carry the merge). CI on pull request branches, most of a busy repository's webhooks, is news for no
 * ship. Null for anything else.
 */
export function shipEventOf(name: string, p: ShipEventPayload): { sha: string; branch?: string } | null {
  const of = (sha: string | undefined, branch?: string | null) => (sha ? { sha, ...(branch ? { branch } : {}) } : null);
  switch (name) {
    case "check_run":
      return of(p.check_run?.head_sha);
    case "check_suite":
      return of(p.check_suite?.head_sha);
    case "workflow_job":
      return of(p.workflow_job?.head_sha);
    case "status":
      return of(p.sha);
    case "workflow_run":
      return of(p.workflow_run?.head_sha, p.action === "completed" ? p.workflow_run?.head_branch : undefined);
    case "deployment":
    case "deployment_status":
      return of(p.deployment?.sha, p.deployment?.ref);
  }
  return null;
}

/** A workflow run, job, step or check run: `status` and `conclusion` as GitHub names them. */
export function runState(status: string | null | undefined, conclusion: string | null | undefined): { state: ShipStageState; detail?: string } {
  if (status !== "completed") {
    if (status === "waiting") return { state: "pending", detail: "Waiting for approval" };
    return { state: status === "in_progress" ? "running" : "pending" };
  }
  switch (conclusion) {
    case "success":
    case "neutral":
      return { state: "passed" };
    case "failure":
    case "timed_out":
    case "startup_failure":
      return { state: "failed", ...(conclusion === "timed_out" ? { detail: "Timed out" } : {}) };
    case "action_required":
      return { state: "failed", detail: "Action required" };
    case "cancelled":
      return { state: "skipped", detail: "Cancelled" };
    default:
      return { state: "skipped", detail: "Skipped" };
  }
}

function statusState(state: string): ShipStageState {
  if (state === "success") return "passed";
  if (state === "failure" || state === "error") return "failed";
  return "running";
}

function deploymentState(state: string | undefined): ShipStageState {
  switch (state) {
    case "success":
    case "inactive": // a newer deployment replaced it: it was live
      return "passed";
    case "failure":
    case "error":
      return "failed";
    case "in_progress":
      return "running";
    default:
      return "pending";
  }
}

const times = (start: string | null | undefined, end: string | null | undefined, done: boolean) => ({
  ...(ms(start) !== undefined ? { startedAt: ms(start) } : {}),
  ...(done && ms(end) !== undefined ? { endedAt: ms(end) } : {}),
});

/**
 * `id`: the run on the merge commit, kept when a later run that replaced it is shown instead (`via` says which commit it ran).
 * `jobs`: the run's jobs, which name what it is doing or what failed (`jobLine`).
 */
export const runStage = (r: GhRun, id = r.id, via?: string, jobs?: GhJobs): ShipStage => {
  const { state, detail: d } = runState(r.status, r.conclusion);
  const detail = via ? `with ${short(via)}` : ((jobs && jobLine(jobs, state)) ?? d);
  return { id: `run:${id}`, kind: "workflow", name: r.name || "Workflow", state, url: r.html_url, ...(detail ? { detail } : {}), ...times(r.run_started_at, r.updated_at, r.status === "completed") };
};

const FAILED = new Set(["failure", "timed_out", "startup_failure"]);

/**
 * What a run is at, for its row: the jobs running, or the ones that failed. A run with one job names its step instead, as the job's
 * name mostly repeats the workflow's.
 */
export function jobLine(jobs: GhJobs, state: ShipStageState): string | undefined {
  const at = (s: { status: string; conclusion: string | null }) =>
    state === "running" ? s.status === "in_progress" : state === "failed" && s.status === "completed" && FAILED.has(s.conclusion ?? "");
  const picked = jobs.jobs.filter(at);
  if (!picked.length) return undefined;
  const one = jobs.jobs.length === 1 ? picked[0].steps?.find(at) : undefined;
  const name = (j: { name: string; conclusion: string | null }) => (j.conclusion === "timed_out" ? `${j.name} (timed out)` : j.name);
  if (one) return name(one);
  return picked.length > 1 ? `${name(picked[0])} and ${picked.length - 1} more` : name(picked[0]);
}

/** Jobs named for migrations, else steps that are: what a merge does to the database, as its own stages. */
export function migrationStages(runId: number, jobs: GhJobs): ShipStage[] {
  const out: ShipStage[] = [];
  for (const job of jobs.jobs) {
    const steps = MIGRATION.test(job.name) ? [] : (job.steps ?? []).filter((s) => MIGRATION.test(s.name));
    const parts = MIGRATION.test(job.name) ? [{ ...job, id: `mig:${runId}:${job.id}` }] : steps.map((s) => ({ ...s, id: `mig:${runId}:${job.id}:${s.number}` }));
    for (const p of parts) {
      const { state, detail } = runState(p.status, p.conclusion);
      out.push({
        id: p.id,
        kind: "migration",
        name: p.name,
        state,
        ...(job.html_url ? { url: job.html_url } : {}),
        ...(detail ? { detail } : {}),
        ...times(p.started_at, p.completed_at, p.status === "completed"),
      });
    }
  }
  return out;
}

/** An http(s) URL, else nothing: links come from other apps' statuses and deployments, and the card and the agent open them. */
const web = (url: string | undefined) => {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? url : undefined;
  } catch {
    return undefined;
  }
};

export function webLinks(s: ShipStage): ShipStage {
  const { url, environmentUrl, ...rest } = s;
  const u = web(url);
  const e = web(environmentUrl);
  return { ...rest, ...(u ? { url: u } : {}), ...(e ? { environmentUrl: e } : {}) };
}

/** At most `MAX_OTHERS` rows, dropping only finished ones: a check still running or failed always stays. */
export function capRows(stages: ShipStage[]): ShipStage[] {
  if (stages.length <= MAX_OTHERS) return stages;
  const open = stages.filter((s) => s.state !== "passed" && s.state !== "skipped").length;
  let room = Math.max(0, MAX_OTHERS - open);
  return stages.filter((s) => (s.state !== "passed" && s.state !== "skipped") || room-- > 0);
}

/** Cloudflare's Workers Builds check, named for the Worker: on the default branch, the build that deploys it. */
const WORKERS_BUILD = /^Workers Builds: (.+)$/;
const checkName = (c: GhCheckRuns["check_runs"][number]) => {
  const worker = c.app?.slug === "cloudflare-workers-and-pages" ? WORKERS_BUILD.exec(c.name)?.[1] : undefined;
  return worker ? `Deploy ${worker}` : c.name;
};

/**
 * Other apps' check runs (Actions' own are the runs), the newest per name. A check created already finished (Cloudflare's) has no
 * real duration, so it shows none.
 */
export function checkStages(checks: GhCheckRuns): ShipStage[] {
  const byName = new Map<string, GhCheckRuns["check_runs"][number]>();
  for (const c of checks.check_runs) if (c.app?.slug !== "github-actions" && (byName.get(c.name)?.id ?? -1) < c.id) byName.set(c.name, c);
  return capRows(
    [...byName.values()].map((c) => {
      const { state, detail } = runState(c.status, c.conclusion);
      const url = c.details_url || c.html_url;
      const timed = !c.started_at || c.started_at !== c.completed_at;
      return {
        id: `check:${c.name}`,
        kind: "check",
        name: checkName(c),
        state,
        ...(url ? { url } : {}),
        ...(detail ? { detail } : {}),
        ...(timed ? times(c.started_at, c.completed_at, c.status === "completed") : {}),
      };
    }),
  );
}

export function statusStage(s: GhStatus): ShipStage {
  const state = statusState(s.state);
  return {
    id: `status:${s.context}`,
    kind: "status",
    name: s.context,
    state,
    ...(s.target_url ? { url: s.target_url } : {}),
    ...(s.description ? { detail: s.description.slice(0, 120) } : {}),
    ...times(s.created_at, s.updated_at, state !== "running"),
  };
}

export function deploymentStage(d: GhDeployment, latest: GhDeploymentStatus | undefined, sha: string): ShipStage {
  const state = deploymentState(latest?.state);
  const url = latest?.log_url || latest?.target_url;
  return {
    id: `dep:${d.environment}`,
    kind: "deployment",
    name: `Deploy to ${d.environment}`,
    state,
    ...(url ? { url } : {}),
    ...(latest?.environment_url ? { environmentUrl: latest.environment_url } : {}),
    ...(d.sha !== sha ? { detail: `with ${short(d.sha)}` } : {}),
    ...times(d.created_at, latest?.updated_at ?? latest?.created_at, state === "passed" || state === "failed"),
  };
}

/** Workflow runs to show: not the PR's own (a rebase merge keeps its commits), in start order, the cap dropping only finished ones. */
export function shownRuns(runs: GhRun[]): GhRun[] {
  const list = runs.filter((r) => !r.event.startsWith("pull_request")).toSorted((a, b) => (ms(a.run_started_at) ?? 0) - (ms(b.run_started_at) ?? 0) || a.id - b.id);
  const finished = (r: GhRun) => ["passed", "skipped"].includes(runState(r.status, r.conclusion).state);
  let room = Math.max(0, MAX_RUNS - list.filter((r) => !finished(r)).length);
  return list.filter((r) => !finished(r) || room-- > 0);
}

/** Where a ship stands, from its stages and how long it has been watched. Pure. */
export function decide(startedAt: number, stages: ShipStage[], doneAt: number | undefined, now: number): { status: ShipStatus; doneAt?: number; end: boolean } {
  const active = stages.some((s) => s.state === "pending" || s.state === "running");
  const failed = stages.some((s) => s.state === "failed");
  const over = now - startedAt >= SHIP_MAX_MS;
  if (!stages.length) return now - startedAt >= SHIP_QUIET_MS ? { status: "quiet", end: true } : { status: "watching", end: false };
  const done = active ? undefined : (doneAt ?? now);
  if (over) return { status: active ? "stalled" : failed ? "failed" : "shipped", end: true };
  if (failed) return { status: "failed", doneAt: done, end: false };
  if (done !== undefined && now - done >= SHIP_SETTLE_MS) return { status: "shipped", doneAt: done, end: true };
  return { status: "watching", doneAt: done, end: false };
}

/** The agent's part in a ship (docs/shipping.md, "The agent"). */
export interface ShipAgent {
  deployedAt?: number;
  failedAt?: number;
  /** `image`: the agent's screenshot of the live page (ship_verify), a dorks-image id. */
  verify?: { state: "pending" | "passed" | "failed" | "skipped"; env: string; url: string; note?: string; image?: string; at?: number };
}

export const verifyStage = (v: NonNullable<ShipAgent["verify"]>, since: number): ShipStage => ({
  id: "verify",
  kind: "verify",
  name: `Verify on ${v.env}`,
  state: v.state,
  url: v.url,
  ...(v.note ? { detail: v.note } : v.state === "pending" ? { detail: "The agent is checking the change" } : {}),
  ...(v.image ? { image: v.image } : {}),
  startedAt: since,
  ...(v.at !== undefined ? { endedAt: v.at } : {}),
});

export const failureLine = (s: ShipStage) => `${s.name} failed${s.detail ? ` (${s.detail})` : ""}${s.url ? `: ${s.url}` : ""}`;

/**
 * The agent's part, from what the tracker just saw (apps/server involveAgent): told once that the ship is live (it verifies there; the
 * ship waits for its verify stage) and once that it failed. `wakeable`: the session is live. Returns what to send, and the stages.
 */
export function involveAgent(
  agent0: ShipAgent | undefined,
  github: ShipStage[],
  ship: { sha: string; baseRef: string },
  wakeable: boolean,
  now: number,
): { agent: ShipAgent; stages: ShipStage[]; notify: { kind: "deployed" | "ship_failed"; summary: string }[] } {
  const agent: ShipAgent = { ...agent0 };
  const notify: { kind: "deployed" | "ship_failed"; summary: string }[] = [];
  const failures = github.filter((s) => s.state === "failed");
  const live = github.find((s) => s.kind === "deployment" && s.state === "passed" && s.environmentUrl);
  if (agent.deployedAt === undefined && live && !failures.length && wakeable) {
    const env = live.name.replace(/^Deploy to /, "");
    agent.deployedAt = now;
    agent.verify = { state: "pending", env, url: live.environmentUrl! };
    notify.push({ kind: "deployed", summary: `Merge commit ${short(ship.sha)} is live on ${env}: ${live.environmentUrl}` });
  }
  if (agent.verify?.state === "pending" && now - (agent.deployedAt ?? now) >= SHIP_VERIFY_MS) agent.verify = { ...agent.verify, state: "skipped", note: "Not verified in time", at: now };
  if (agent.failedAt === undefined && failures.length && wakeable) {
    agent.failedAt = now;
    notify.push({ kind: "ship_failed", summary: `${failures.map(failureLine).join("; ")}. Merge commit ${ship.sha} on ${ship.baseRef}.` });
  }
  return { agent, stages: agent.verify ? [...github, verifyStage(agent.verify, agent.deployedAt ?? now)] : github, notify };
}

/** The agent's check as skipped: the watch ended before it reported. */
export function closeVerify(agent: ShipAgent, github: ShipStage[], now: number): { agent: ShipAgent; stages: ShipStage[] } {
  const verify = { ...agent.verify!, state: "skipped" as const, note: "Not verified before the watch ended", at: now };
  return { agent: { ...agent, verify }, stages: [...github, verifyStage(verify, agent.deployedAt ?? now)] };
}

export type ShipCore = {
  id: number;
  repo: string;
  number: number;
  url: string;
  title?: string;
  baseRef: string;
  sha: string;
  status: ShipStatus;
  stages: ShipStage[];
  startedAt: number;
  endedAt?: number;
};

export const shipView = (s: ShipCore): ShipView => ({
  id: s.id,
  repo: s.repo,
  number: s.number,
  url: s.url,
  ...(s.title ? { title: s.title } : {}),
  baseRef: s.baseRef,
  sha: s.sha,
  status: s.status,
  stages: s.stages,
  startedAt: s.startedAt,
  ...(s.endedAt !== undefined ? { endedAt: s.endedAt } : {}),
});
