import { isPaidPlan, paidSubscriptionBindings, paidSubscriptionFilter, planForOrg, planForSubscription } from "../entitlements";
// Automations for cloud orgs (handlemotion/dorks docs/automations.md, on the Worker): definitions, runs and schedules in D1,
// per org. The same rules as apps/server's services/automations.ts: one run per event key, an hourly cap, a history of the last 100
// runs, schedules evaluated from `sched_from` so a missed time runs once. Runs start sessions through the runtime's startSession; a
// standing job's runs wake its dork instead (standing.ts).
import { realtimeFromEnv } from "../realtime/index.ts";
import type { RuntimeEnv } from "../runtime/env";
import { runtimeEngine, SessionRefused, type SessionEngine } from "../runtime/engine";
import { queueRefresh, REFRESH_SYSTEM } from "../prodlike/setup";
import { sentryProblemsFor, sentryTriggers } from "./sentry";
import { jobNotice, jobWakes, ownerSilentSince, pauseJob, recordWake, routineCard, unpromptedToday, wakeDork } from "./standing";
import {
  automationDefinition,
  MAX_AUTOMATIONS,
  MAX_JOB_WAKES_PER_DAY,
  MAX_JOBS_PER_DORK,
  MAX_JOBS_PER_ORG,
  MAX_UNPROMPTED_PER_DAY,
  ROUTINE_SILENCE_DAYS,
  type AutomationDefinition,
  nextFire,
  validTimeZone,
  type AutomationRunSource,
  type AutomationRunStatus,
  type AutomationRunView,
  type AutomationTrigger,
  type AutomationView,
  type GithubTrigger,
  type JobMaker,
  type ScheduleTrigger,
} from "./core";

export const MAX_RUNS_PER_HOUR = 20;
export const PUSH_COOLDOWN_MS = 10 * 60_000;
const KEEP_RUNS = 100;
const HISTORY_PAGE = 50;
const WEEK_MS = 7 * 24 * 3_600_000;
const CAP_WINDOW_MS = 3_600_000;
/** The cron looks every minute: a schedule run later than this after its time says so. */
export const LATE_MS = 5 * 60_000;
const PASS_FAILED = "The run could not start because of an error in Dorks. It runs again at the next time.";

/** How runs start and read sessions: the runtime's SessionEngine (src/runtime/engine.ts). */
const engine = (env: RuntimeEnv): SessionEngine => runtimeEngine(env);

/** A refusal written for a person: shown where they clicked (Run now) or recorded on the run. */
export class AutomationError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const refuse = (status: number, code: string, message: string): never => {
  throw new AutomationError(status, code, message);
};

export interface AutomationRow extends AutomationDefinition {
  id: string;
  /**
   * `chat` only for automations made before chat mode was retired (handlemotion/dorks docs/modes.md): they start a chat with no
   * repository until edited. Every automation saved now is `code`, since every trigger names a repository.
   */
  mode: "chat" | "code";
  orgId: string;
  /** One the platform runs itself instead of starting a session (prodlike_refresh: src/prodlike/setup.ts rebuilds the scrubbed parent). */
  system: string | null;
  /** Who made it (migration 0060): its dork with job_create, or the owner. */
  madeBy: JobMaker;
  /** Suggested by its dork and not added by the owner yet (migration 0062): paused until the routine card's Add. */
  suggested: boolean;
  schedFrom: number;
  createdAt: number;
  updatedAt: number;
}

type Row = Record<string, unknown>;
const parse = <T>(v: unknown): T | null => {
  if (typeof v !== "string") return null;
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
};

const rowOf = (r: Row): AutomationRow => ({
  id: r.id as string,
  orgId: r.org_id as string,
  mode: r.mode === "chat" ? "chat" : "code",
  name: r.name as string,
  enabled: r.enabled === 1,
  triggers: parse<AutomationTrigger[]>(r.triggers) ?? [],
  instructions: r.instructions as string,
  model: (r.model as string | null) ?? null,
  effort: (r.effort as string | null) ?? null,
  buildId: (r.build_id as string | null) ?? null,
  dorkId: (r.dork_id as string | null) ?? null,
  system: (r.system as string | null) ?? null,
  madeBy: r.made_by === "dork" ? "dork" : "owner",
  suggested: r.suggested === 1,
  schedFrom: r.sched_from as number,
  createdAt: r.created_at as number,
  updatedAt: r.updated_at as number,
});

export const schedules = (a: Pick<AutomationRow, "triggers">) => a.triggers.filter((t): t is ScheduleTrigger => t.kind === "schedule");
export const githubTriggers = (a: Pick<AutomationRow, "triggers">) => a.triggers.filter((t): t is GithubTrigger => t.kind === "github");

export async function getAutomation(env: RuntimeEnv, orgId: string, id: string): Promise<AutomationRow | null> {
  const r = await env.DB.prepare("select * from automations where id = ? and org_id = ?").bind(id, orgId).first<Row>();
  return r ? rowOf(r) : null;
}
const own = async (env: RuntimeEnv, orgId: string, id: string) => (await getAutomation(env, orgId, id)) ?? refuse(404, "not_found", "This automation no longer exists.");

/** Every active automation with a Sentry trigger, in every org: what the minute cron's Sentry pass watches. */
export async function sentryAutomations(env: RuntimeEnv): Promise<AutomationRow[]> {
  const bypass = isPaidPlan(planForSubscription(env, false));
  const paid = bypass ? "" : `and exists (select 1 from subscription where "referenceId" = automations.org_id and ${paidSubscriptionFilter})`;
  const { results } = await env.DB.prepare(`select * from automations where enabled = 1 and triggers like '%"kind":"sentry"%' ${paid}`)
    .bind(...(bypass ? [] : paidSubscriptionBindings))
    .all<Row>();
  return results.map(rowOf);
}

export async function orgAutomations(env: RuntimeEnv, orgId: string): Promise<AutomationRow[]> {
  const { results } = await env.DB.prepare("select * from automations where org_id = ? order by lower(name)").bind(orgId).all<Row>();
  return results.map(rowOf);
}

/** "automations" on the org feed (docs/realtime.md): clients refetch, as for apps/server's {"t":"automations"}. Best effort. */
async function touch(env: RuntimeEnv, orgId: string) {
  try {
    await realtimeFromEnv(env)?.publishFeed(orgId, { t: "automations" });
  } catch (e) {
    console.error("automations feed", e instanceof Error ? e.message : e);
  }
}

// ---------------------------------------------------------------- input

/** A full definition, validated by @dorks/shared's own schema; `invalid` with the first problem in plain words. */
async function checkInput(env: RuntimeEnv, orgId: string, input: unknown, selfId?: string): Promise<AutomationDefinition> {
  const parsed = automationDefinition.safeParse(input);
  if (!parsed.success) return refuse(400, "invalid", parsed.error.issues[0]?.message ?? "invalid automation");
  const spec = parsed.data;
  for (const t of spec.triggers) {
    if (t.kind === "schedule" && !validTimeZone(t.timezone)) refuse(400, "invalid", `Unknown time zone ${t.timezone}.`);
    if (t.kind === "schedule" && !t.branch) delete t.branch;
    if (t.kind === "github") t.authors = [...new Set(t.authors.map((l) => l.trim()).filter(Boolean))];
    // Sentry triggers read with the org's `sentry` plugin (src/automations/sentry.ts); one not saved yet shows on the automation.
    if (t.kind === "sentry") {
      t.project = t.project.toLowerCase();
      if (t.org) t.org = t.org.toLowerCase();
      else delete t.org;
      if (!t.environment) delete t.environment;
    }
  }
  // A build of this org (src/runtime/builds.ts); whether it has an image is checked when a run starts the session.
  if (spec.buildId && !(await env.DB.prepare("select 1 as x from builds where id = ? and org_id = ?").bind(spec.buildId, orgId).first())) refuse(400, "invalid", "No such build.");
  if (!spec.model) spec.effort = null;
  if (spec.dorkId) await checkTarget(env, orgId, spec.dorkId, spec.enabled);
  // Names are unique per target (migration 0059): two dorks may each have a job of the same name.
  const clash = await env.DB.prepare("select id from automations where org_id = ? and coalesce(dork_id, '') = ? and lower(name) = lower(?)")
    .bind(orgId, spec.dorkId ?? "", spec.name)
    .first<{ id: string }>();
  if (clash && clash.id !== selfId) refuse(409, "conflict", `An automation is already called ${spec.name}.`);
  return spec;
}

/** A standing job's dork: a session of this org. An archived one takes no message, so its jobs stay paused until it is back. */
async function checkTarget(env: RuntimeEnv, orgId: string, dorkId: string, enabled: boolean) {
  const d = await env.DB.prepare("select archived, deleting from runtime_sessions where id = ? and org_id = ?").bind(dorkId, orgId).first<{ archived: number; deleting: number }>();
  if (!d || d.deleting) refuse(400, "invalid", "No such dork.");
  if (d!.archived && enabled) refuse(400, "invalid", "That dork is archived. Unarchive it first, or keep the job paused.");
}

/** When the automation's schedules fire next after `from`; null when it has none or is paused. */
export function nextRunAt(a: Pick<AutomationRow, "enabled" | "triggers" | "schedFrom">, from = a.schedFrom): number | null {
  if (!a.enabled) return null;
  const times = schedules(a).map((t) => nextFire(t, from));
  return times.length ? Math.min(...times) : null;
}

const cols = (s: AutomationDefinition, schedFrom: number) =>
  ["code", s.name, s.enabled ? 1 : 0, JSON.stringify(s.triggers), s.instructions, s.model, s.effort, s.buildId, s.dorkId, schedFrom, nextRunAt({ ...s, schedFrom })] as const;

const count = async (env: RuntimeEnv, sql: string, ...binds: unknown[]) =>
  (
    await env.DB.prepare(sql)
      .bind(...binds)
      .first<{ n: number }>()
  )?.n ?? 0;

/**
 * Refuses one more automation where it would go past its cap. Automations that start sessions: MAX_AUTOMATIONS per org. Standing jobs
 * have their own, so busy dorks do not use up the org's automations: MAX_JOBS_PER_DORK per dork and MAX_JOBS_PER_ORG in the org.
 * `moved`: a job that only changes dork, already counted in the org.
 */
async function roomFor(env: RuntimeEnv, orgId: string, dorkId: string | null, moved = false) {
  if (!dorkId) {
    const n = await count(env, "select count(*) as n from automations where org_id = ? and dork_id is null", orgId);
    if (n >= MAX_AUTOMATIONS) refuse(403, "limit", `You have ${n} automations, the most allowed. Delete one first.`);
    return;
  }
  const n = await count(env, "select count(*) as n from automations where dork_id = ?", dorkId);
  if (n >= MAX_JOBS_PER_DORK) refuse(403, "limit", `That dork has ${n} standing jobs, the most allowed. Delete one first.`);
  const all = moved ? 0 : await count(env, "select count(*) as n from automations where org_id = ? and dork_id is not null", orgId);
  if (all >= MAX_JOBS_PER_ORG) refuse(403, "limit", `Your team has ${all} standing jobs, the most allowed. Delete one first.`);
}

const jobNoticeFor = (env: RuntimeEnv, a: AutomationRow, text: string, key: string) => (a.dorkId ? jobNotice(env, a.dorkId, text, key) : Promise.resolve(false));

// ---------------------------------------------------------------- owners

/**
 * The org's primary dork: the oldest top-level dork (no parent) not being deleted, an unarchived one first. Routines with no dork
 * go to it (migration 0062 and adoptOrphans). Until docs/research/dork-product-model-2026.md's `primary_dork_id` exists, this is it.
 */
export async function primaryDork(env: RuntimeEnv, orgId: string): Promise<string | null> {
  const r = await env.DB.prepare("select id from runtime_sessions where org_id = ? and mode = 'nerd' and parent_id is null and deleting = 0 order by archived, created_at, id limit 1")
    .bind(orgId)
    .first<{ id: string }>();
  return r?.id ?? null;
}

/**
 * Routines that still have no dork (made before the org had one, migration 0062) move to the org's primary dork once it has one. A
 * name its routines already use gets the routine's id after it, as in the migration. Best effort, and cheap when there are none.
 */
export async function adoptOrphans(env: RuntimeEnv, orgId: string): Promise<number> {
  const { results } = await env.DB.prepare("select id, name from automations where org_id = ? and dork_id is null and system is null").bind(orgId).all<{ id: string; name: string }>();
  if (!results.length) return 0;
  const dork = await primaryDork(env, orgId);
  if (!dork) return 0;
  let moved = 0;
  for (const a of results) {
    const clash = await env.DB.prepare("select 1 as x from automations where org_id = ? and dork_id = ? and lower(name) = lower(?)").bind(orgId, dork, a.name).first();
    const name = clash ? `${a.name.slice(0, 50)} (${a.id.slice(0, 6)})` : a.name;
    const r = await env.DB.prepare("update automations set dork_id = ?, name = ? where id = ? and dork_id is null")
      .bind(dork, name, a.id)
      .run()
      .catch(() => null);
    moved += r?.meta.changes ?? 0;
  }
  return moved;
}

/**
 * `madeBy`: the owner through the API, or a dork with its job_create (jobTools.ts). `suggested`: the dork's suggestion, paused until
 * the owner adds it from its card. A routine made with no dork goes to the org's primary dork when there is one; `system`: the
 * platform's own (prodlike/setup.ts), which belongs to no dork.
 */
export async function createAutomation(env: RuntimeEnv, orgId: string, input: unknown, madeBy: JobMaker = "owner", opts: { suggested?: boolean; system?: boolean } = {}): Promise<string> {
  const ownerless = !opts.system && input && typeof input === "object" && !Array.isArray(input) && !(input as { dorkId?: unknown }).dorkId;
  const owned = ownerless ? await primaryDork(env, orgId) : null;
  const spec = await checkInput(env, orgId, owned ? { ...(input as object), dorkId: owned } : input);
  if (opts.suggested) spec.enabled = false;
  await roomFor(env, orgId, spec.dorkId);
  const id = crypto.randomUUID();
  const now = Date.now();
  try {
    await env.DB.prepare(
      "insert into automations (id, org_id, mode, name, enabled, triggers, instructions, model, effort, build_id, dork_id, sched_from, next_fire_at, made_by, suggested, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(id, orgId, ...cols(spec, now), madeBy, opts.suggested ? 1 : 0, now, now)
      .run();
  } catch (e) {
    if (String(e).includes("UNIQUE")) refuse(409, "conflict", `An automation is already called ${spec.name}.`);
    throw e;
  }
  await touch(env, orgId);
  return id;
}

/**
 * Replaces the definition with `patch` merged over it (a toggle sends only `enabled`). Schedules count again from now. A suggested
 * routine stays paused when its dork changes it (`by` "dork"); the owner turning it on adds it, like the card's Add.
 */
export async function updateAutomation(env: RuntimeEnv, orgId: string, id: string, patch: unknown, by: JobMaker = "owner"): Promise<void> {
  const a = await own(env, orgId, id);
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) refuse(400, "invalid", "body must be an object");
  const { name, enabled, triggers, instructions, model, effort, buildId, dorkId } = a;
  const spec = await checkInput(env, orgId, { name, enabled, triggers, instructions, model, effort, buildId, dorkId, ...(patch as object) }, id);
  if (a.suggested && by === "dork") spec.enabled = false;
  const suggested = a.suggested && !spec.enabled;
  // A new target counts against its cap: another dork's, the org's jobs, or (a job made an automation again) the org's automations.
  if (spec.dorkId !== a.dorkId) await roomFor(env, orgId, spec.dorkId, !!a.dorkId);
  const now = Date.now();
  try {
    await env.DB.prepare(
      "update automations set mode = ?, name = ?, enabled = ?, triggers = ?, instructions = ?, model = ?, effort = ?, build_id = ?, dork_id = ?, sched_from = ?, next_fire_at = ?, suggested = ?, updated_at = ? where id = ? and org_id = ?",
    )
      .bind(...cols(spec, now), suggested ? 1 : 0, now, id, orgId)
      .run();
  } catch (e) {
    if (String(e).includes("UNIQUE")) refuse(409, "conflict", `An automation is already called ${spec.name}.`);
    throw e;
  }
  if (a.suggested && !suggested && a.dorkId) await routineCard(env, a.dorkId, { type: "routine_decision", routineId: a.id, name: spec.name, outcome: "added" });
  await touch(env, orgId);
}

/**
 * The owner's answer on a suggested routine's card: Add turns it on (its schedules count from now), Dismiss deletes it. Either way the
 * card closes. A routine already decided is a 409 written for the owner.
 */
export async function decideRoutine(env: RuntimeEnv, orgId: string, id: string, add: boolean): Promise<void> {
  const a = await own(env, orgId, id);
  if (!a.suggested) refuse(409, "decided", add ? "This routine is already added." : "This routine was already added: pause or delete it in the dork's Details.");
  const now = Date.now();
  if (add) {
    if (a.dorkId) await checkTarget(env, orgId, a.dorkId, true);
    const on = { ...a, enabled: true, schedFrom: now };
    const r = await env.DB.prepare("update automations set enabled = 1, suggested = 0, sched_from = ?, next_fire_at = ?, updated_at = ? where id = ? and suggested = 1")
      .bind(now, nextRunAt(on), now, id)
      .run();
    if (r.meta.changes !== 1) refuse(409, "decided", "This routine is already added.");
  } else {
    await env.DB.batch([
      env.DB.prepare("delete from automation_runs where automation_id = ?").bind(id),
      env.DB.prepare("delete from automations where id = ? and org_id = ? and suggested = 1").bind(id, orgId),
    ]);
  }
  if (a.dorkId) await routineCard(env, a.dorkId, { type: "routine_decision", routineId: a.id, name: a.name, outcome: add ? "added" : "dismissed" });
  await touch(env, orgId);
}

export async function deleteAutomation(env: RuntimeEnv, orgId: string, id: string): Promise<void> {
  const a = await own(env, orgId, id);
  // A suggestion deleted before the owner decided: its card closes.
  if (a.suggested && a.dorkId) await routineCard(env, a.dorkId, { type: "routine_decision", routineId: a.id, name: a.name, outcome: "withdrawn" });
  // Its runs go with it; the sessions they started stay, and so do a job's wakes (job_wakes), which its dork's daily cap counts.
  await env.DB.batch([env.DB.prepare("delete from automation_runs where automation_id = ?").bind(id), env.DB.prepare("delete from automations where id = ? and org_id = ?").bind(id, orgId)]);
  await touch(env, orgId);
}

/** An org was deleted: its automations, runs, watched repositories and App links go (its sessions are the runtime's). */
export async function deleteOrgAutomations(env: RuntimeEnv, orgId: string) {
  await env.DB.batch([
    env.DB.prepare("delete from automation_runs where automation_id in (select id from automations where org_id = ?)").bind(orgId),
    env.DB.prepare("delete from automations where org_id = ?").bind(orgId),
    env.DB.prepare("delete from job_wakes where org_id = ?").bind(orgId),
    env.DB.prepare("delete from dork_unprompted where org_id = ?").bind(orgId),
    env.DB.prepare("delete from automation_repos where org_id = ?").bind(orgId),
    env.DB.prepare("delete from github_installations where org_id = ?").bind(orgId),
    env.DB.prepare("delete from sentry_watch where org_id = ?").bind(orgId),
  ]);
}

// ---------------------------------------------------------------- runs

export type By = { id: string; name: string };

export interface RunRequest {
  source: AutomationRunSource;
  /** A schedule's time zone: a standing job tells its dork the time there. */
  timezone?: string;
  repo?: string;
  summary: string;
  /** What the agent is told about why it is running, after the instructions. */
  context: string;
  key?: string;
  note?: string;
  url?: string;
  number?: number;
  by?: By;
}

/** The session's first message: the owner's instructions, then why this run started. */
export function messageOf(a: Pick<AutomationRow, "instructions" | "name" | "mode">, r: RunRequest) {
  const where = !r.repo ? "" : a.mode === "chat" ? ` about the repository ${r.repo}` : ` in ${r.repo}`;
  return `${a.instructions.trim()}\n\n---\nThis worker was started by the automation "${a.name}"${where}. ${r.context}`;
}

async function trimHistory(env: RuntimeEnv, a: Pick<AutomationRow, "id">, now: number) {
  // The newest runs stay, and always the last hour's: the hourly cap counts them. (A job's daily cap counts job_wakes.)
  await env.DB.prepare(
    "delete from automation_runs where automation_id = ? and created_at <= ? and id not in (select id from automation_runs where automation_id = ? order by created_at desc limit ?)",
  )
    .bind(a.id, now - CAP_WINDOW_MS, a.id, KEEP_RUNS)
    .run();
}

async function recordRun(env: RuntimeEnv, a: AutomationRow, r: RunRequest, status: AutomationRunStatus, error: string | null, now: number): Promise<string | null> {
  const id = crypto.randomUUID();
  // INSERT OR IGNORE against the unique (automation_id, event_key): a redelivered webhook or a schedule time claimed twice is one run.
  // A standing job's run links its dork from the start; a session run links the session once it started.
  const res = await env.DB.prepare(
    "insert or ignore into automation_runs (id, automation_id, source, event_key, summary, url, repo, number, dork_id, run_by, status, error, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      id,
      a.id,
      r.source,
      r.key ?? null,
      (r.note ? `${r.summary}, ${r.note}` : r.summary).slice(0, 300),
      r.url ?? null,
      r.repo ?? null,
      r.number ?? null,
      a.dorkId,
      r.by ? JSON.stringify(r.by) : null,
      status,
      error,
      now,
    )
    .run();
  return res.meta.changes === 1 ? id : null;
}

/** Why an automatic run is skipped: the automation's hourly cap, or a standing job's dork woken too often today. Null: it may run. */
async function overCap(env: RuntimeEnv, a: AutomationRow, now: number): Promise<string | null> {
  const lastHour =
    (
      await env.DB.prepare("select count(*) as n from automation_runs where automation_id = ? and status = 'started' and created_at > ?")
        .bind(a.id, now - CAP_WINDOW_MS)
        .first<{ n: number }>()
    )?.n ?? 0;
  if (lastHour >= MAX_RUNS_PER_HOUR) return `It already ran ${lastHour} times in the last hour.`;
  const wakes = a.dorkId ? await jobWakes(env, a.dorkId, now) : 0;
  if (wakes >= MAX_JOB_WAKES_PER_DAY) return `Its dork was already woken ${wakes} times by jobs in the last 24 hours, the most allowed.`;
  const said = a.dorkId ? await unpromptedToday(env, a.dorkId, now) : 0;
  if (said >= MAX_UNPROMPTED_PER_DAY) return `Its dork already wrote to you ${said} times on its own in the last 24 hours, the most allowed. It runs again once you reply or the day frees up.`;
  return null;
}

/**
 * Starts a session for one run and records it. An event seen before (its key) does nothing; past the hourly cap the run is recorded
 * as skipped; a session that cannot start is recorded as failed with the reason, except Run now, which throws it to the clicker.
 * The run row is written first, so the event key is claimed before the session starts and a concurrent delivery cannot start two.
 * A standing job's run wakes its dork instead (standing.ts): past the dork's daily wake cap it is skipped; a dork that is archived
 * or gone fails the run and pauses the job.
 */
export async function startRun(env: RuntimeEnv, a: AutomationRow, r: RunRequest, now = Date.now()): Promise<string | null> {
  if (!isPaidPlan(await planForOrg(env, a.orgId))) return null;
  if (r.key && (await env.DB.prepare("select 1 as x from automation_runs where automation_id = ? and event_key = ?").bind(a.id, r.key).first())) return null;
  const capped = r.source === "manual" ? null : await overCap(env, a, now);
  let runId: string | null;
  if (capped) runId = await recordRun(env, a, r, "skipped", capped, now);
  else {
    runId = await recordRun(env, a, r, "started", null, now);
    if (!runId) return null;
    try {
      if (a.system === REFRESH_SYSTEM) {
        // The platform's own work, recorded like any run: each build's copy lands on this run when it ends (src/prodlike/setup.ts).
        await queueRefresh(env, a.orgId, r.by?.id ?? null, runId);
        await trimHistory(env, a, now);
        await touch(env, a.orgId);
        return runId;
      }
      // A standing job: its dork gets the instructions as a message, woken if it sleeps (standing.ts).
      if (a.dorkId) return await runJob(env, a, r, runId, now);
      const branch = r.source === "schedule" || r.source === "manual" ? a.triggers.find((t): t is ScheduleTrigger => t.kind === "schedule" && t.repo === r.repo)?.branch : undefined;
      const { id: dorkId } = await engine(env).startSession(a.orgId, {
        mode: a.mode,
        // A chat works in no repository: it is told which one the event was in.
        ...(a.mode === "code" && r.repo ? { repo: r.repo, ...(branch ? { branch } : {}) } : {}),
        instructions: messageOf(a, r),
        title: `${a.name}: ${r.summary.replace(/\s+/g, " ").trim()}`.slice(0, 120),
        model: a.model,
        effort: a.effort,
        buildId: a.buildId,
        ...(r.by ? { by: r.by } : {}),
      });
      await env.DB.prepare("update automation_runs set dork_id = ? where id = ?").bind(dorkId, runId).run();
    } catch (e) {
      if (e instanceof AutomationError) throw e;
      // A refusal (SessionRefused) is written for a person; anything else is ours, said plainly.
      const message = e instanceof SessionRefused ? e.message : e instanceof Error ? e.message : String(e);
      const what = a.system ? "The refresh could not start" : "The worker could not start";
      if (r.source === "manual") {
        await env.DB.prepare("delete from automation_runs where id = ?").bind(runId).run();
        throw new AutomationError(409, "refused", `${what}: ${message}`);
      }
      console.error("automation run failed to start", a.id, message);
      await env.DB.prepare("update automation_runs set status = 'failed', error = ? where id = ?").bind(`${what}: ${message}`, runId).run();
    }
  }
  await trimHistory(env, a, now);
  await touch(env, a.orgId);
  return runId;
}

/**
 * A standing job's run, recorded as started: wakes its dork. A dork it cannot reach (archived, deleted) pauses the job and fails the
 * run with the reason, or, for Run now, refuses it where the owner clicked.
 */
async function runJob(env: RuntimeEnv, a: AutomationRow, r: RunRequest, runId: string, now: number): Promise<string> {
  // Nobody has written to the dork for ROUTINE_SILENCE_DAYS: its routines pause instead of talking to no one (Run now still runs).
  const silent = r.source === "manual" ? null : await ownerSilentSince(env, a.dorkId, now);
  if (silent !== null && now - silent > ROUTINE_SILENCE_DAYS * 24 * 3_600_000) {
    await pauseJob(env, a.id, now);
    const why = `Paused: nobody wrote to this dork in ${ROUTINE_SILENCE_DAYS} days. Turn it back on in the dork's Details, or ask the dork.`;
    await env.DB.prepare("update automation_runs set status = 'skipped', error = ? where id = ?").bind(why, runId).run();
    if (a.dorkId)
      await jobNoticeFor(env, a, `Paused the routine "${a.name}": nobody wrote here in ${ROUTINE_SILENCE_DAYS} days. Turn it back on in Details, or ask me.`, `job-silent|${a.id}|${runId}`);
    await trimHistory(env, a, now);
    await touch(env, a.orgId);
    return runId;
  }
  const refused = await wakeDork(env, a, r, runId, now);
  if (!refused) await recordWake(env, a, runId, now);
  if (refused) {
    await pauseJob(env, a.id, now);
    const why = `${refused} The job is paused.`;
    if (r.source === "manual") {
      await env.DB.prepare("delete from automation_runs where id = ?").bind(runId).run();
      await touch(env, a.orgId);
      throw new AutomationError(409, "refused", why);
    }
    await env.DB.prepare("update automation_runs set status = 'failed', error = ? where id = ?").bind(why, runId).run();
  }
  await trimHistory(env, a, now);
  await touch(env, a.orgId);
  return runId;
}

/** Run now: the first trigger's repository, with the member as the reason. */
export async function runNow(env: RuntimeEnv, orgId: string, id: string, by: By): Promise<AutomationRunView> {
  const a = await own(env, orgId, id);
  const t = a.triggers[0];
  if (!t) return refuse(400, "invalid", "Add a trigger first: it names the repository.");
  const runId = await startRun(env, a, {
    source: "manual",
    repo: t.repo,
    summary: `Run by ${by.name}`,
    by,
    context: t.kind === "schedule" && t.branch && !a.dorkId ? `${by.name} started this run by hand. Start from the \`${t.branch}\` branch.` : `${by.name} started this run by hand, to try it.`,
  });
  const row = await env.DB.prepare("select * from automation_runs where id = ?").bind(runId).first<Row>();
  return (await runViews(env, orgId, [row!]))[0];
}

// ---------------------------------------------------------------- schedules (the minute cron)

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export function scheduleText(t: ScheduleTrigger): string {
  if (t.every === "hour") return `Every hour at :${t.time.slice(3)}`;
  if (t.every === "day") return `Every day at ${t.time}`;
  if (t.every === "weekdays") return `Every weekday at ${t.time}`;
  return `Every ${DAYS[t.day]} at ${t.time}`;
}
const clock = (ms: number, tz: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(ms);

const scheduleRun = (t: ScheduleTrigger, due: number) => ({
  source: "schedule" as const,
  timezone: t.timezone,
  repo: t.repo,
  summary: `${scheduleText(t)}${t.branch ? ` on ${t.branch}` : ""}`,
  key: `schedule:${t.repo ?? ""}@${t.branch ?? ""}:${t.every}:${t.day}:${t.time}:${t.timezone}:${due}`,
});

/**
 * One cron pass: every enabled automation whose next schedule time has come. Each is claimed with a compare-and-set on
 * `sched_from` (two overlapping passes cannot both claim it), then every schedule due since `sched_from` starts one run, so a
 * time missed while the cron did not run starts once, and says it was late. A pass that throws records the runs it owed as failed.
 */
export async function fireDueSchedules(env: RuntimeEnv, now = Date.now()): Promise<{ claimed: number; runs: number }> {
  const { results } = await env.DB.prepare("select * from automations where enabled = 1 and next_fire_at is not null and next_fire_at <= ? order by next_fire_at limit 200").bind(now).all<Row>();
  let claimed = 0;
  let runs = 0;
  for (const a of results.map(rowOf)) {
    const due = schedules(a)
      .map((t) => ({ t, due: nextFire(t, a.schedFrom) }))
      .filter((d) => d.due <= now);
    const claim = await env.DB.prepare("update automations set sched_from = ?, next_fire_at = ? where id = ? and sched_from = ?").bind(now, nextRunAt(a, now), a.id, a.schedFrom).run();
    if (claim.meta.changes !== 1) continue;
    claimed++;
    for (const { t, due: at } of due) {
      const late = now - at > LATE_MS;
      const run: RunRequest = {
        ...scheduleRun(t, at),
        ...(late ? { note: `started at ${clock(now, t.timezone)}: it was due at ${clock(at, t.timezone)}` } : {}),
        context: `It runs ${scheduleText(t).toLowerCase()} (${t.timezone}).${t.branch ? ` Start from the \`${t.branch}\` branch.` : ""}${
          late ? ` It was due at ${clock(at, t.timezone)} and started late, at ${clock(now, t.timezone)}.` : ""
        }`,
      };
      try {
        if (await startRun(env, a, run, now)) runs++;
      } catch (e) {
        console.error("schedule pass failed", a.id, e instanceof Error ? e.message : e);
        await recordRun(env, a, run, "failed", PASS_FAILED, now).catch(() => null);
      }
    }
  }
  return { claimed, runs };
}

// ---------------------------------------------------------------- views

async function runViews(env: RuntimeEnv, orgId: string, rows: Row[]): Promise<AutomationRunView[]> {
  const ids = rows.map((r) => r.dork_id as string | null).filter((x): x is string => !!x);
  const sessions = ids.length ? await engine(env).sessions(orgId, ids) : new Map();
  return rows.map((r) => {
    const s = sessions.get(r.dork_id as string);
    const d = s ? { id: r.dork_id as string, ...s } : null;
    const by = parse<By>(r.run_by);
    return {
      id: r.id as string,
      automationId: r.automation_id as string,
      source: r.source as AutomationRunSource,
      summary: r.summary as string,
      url: (r.url as string | null) ?? null,
      repo: (r.repo as string | null) ?? null,
      status: r.status as AutomationRunStatus,
      error: (r.error as string | null) ?? null,
      dork: d ? { id: d.id, title: d.title, state: d.state, archived: d.archived } : null,
      ...(by ? { by: { id: by.id, name: by.name } } : {}),
      createdAt: r.created_at as number,
    };
  });
}

export async function listRuns(env: RuntimeEnv, orgId: string, id: string): Promise<AutomationRunView[]> {
  await own(env, orgId, id);
  const { results } = await env.DB.prepare("select * from automation_runs where automation_id = ? order by created_at desc limit ?").bind(id, HISTORY_PAGE).all<Row>();
  return runViews(env, orgId, results);
}

async function automationView(env: RuntimeEnv, a: AutomationRow, installed: Set<string>): Promise<AutomationView> {
  const now = Date.now();
  const [last, recent] = await Promise.all([
    env.DB.prepare("select * from automation_runs where automation_id = ? order by created_at desc limit 1").bind(a.id).first<Row>(),
    env.DB.prepare("select count(*) as n from automation_runs where automation_id = ? and created_at > ?")
      .bind(a.id, now - WEEK_MS)
      .first<{ n: number }>(),
  ]);
  const repos = [...new Set(githubTriggers(a).map((t) => t.repo.toLowerCase()))];
  const known = repos.length
    ? (
        await env.DB.prepare(`select repo, private from automation_repos where org_id = ? and repo in (${repos.map(() => "?").join(", ")})`)
          .bind(a.orgId, ...repos)
          .all<{ repo: string; private: number | null }>()
      ).results
    : [];
  const { id, orgId: _org, mode: _mode, schedFrom: _from, madeBy, suggested, createdAt, updatedAt, system, dorkId, ...spec } = a;
  const d = dorkId ? (await engine(env).sessions(a.orgId, [dorkId])).get(dorkId) : undefined;
  return {
    id,
    ...spec,
    suggested,
    madeBy,
    dorkId,
    dork: d && dorkId ? { id: dorkId, title: d.title, state: d.state, archived: d.archived } : null,
    nextRunAt: nextRunAt(a),
    lastRun: last ? (await runViews(env, a.orgId, [last]))[0] : null,
    recentRuns: recent?.n ?? 0,
    // Webhooks come only from accounts the Dorks GitHub App is installed on; Sentry triggers read with the org's `sentry` plugin.
    problems: [
      ...repos.filter((r) => !installed.has(r.split("/")[0])).map((repo) => ({ repo, message: `Install the Dorks GitHub App on ${repo.split("/")[0]} so this trigger hears about it.` })),
      ...(await sentryProblemsFor(env, a.orgId, sentryTriggers(a))),
    ],
    publicRepos: known.filter((k) => k.private === 0).map((k) => k.repo),
    // The platform runs it (no session): the app shows it without the agent's settings.
    ...(system ? { system } : {}),
    createdAt,
    updatedAt,
  };
}

async function installedAccounts(env: RuntimeEnv, orgId: string) {
  const { results } = await env.DB.prepare("select lower(account_login) as login from github_installations where org_id = ? and suspended_at is null").bind(orgId).all<{ login: string }>();
  return new Set(results.map((r) => r.login));
}

export async function listAutomations(env: RuntimeEnv, orgId: string): Promise<AutomationView[]> {
  await adoptOrphans(env, orgId).catch((e: unknown) => console.error("routines: adopt", e instanceof Error ? e.message : e));
  const [all, installed] = await Promise.all([orgAutomations(env, orgId), installedAccounts(env, orgId)]);
  return Promise.all(all.map((a) => automationView(env, a, installed)));
}

export async function getAutomationView(env: RuntimeEnv, orgId: string, id: string): Promise<AutomationView> {
  return automationView(env, await own(env, orgId, id), await installedAccounts(env, orgId));
}
