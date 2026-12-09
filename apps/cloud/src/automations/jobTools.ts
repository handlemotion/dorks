// The bridge op `job` (handlemotion/dorks docs/automations.md, "Standing jobs"): the job_* tools a session uses to manage its own
// standing jobs, always scoped to the calling session. A job is an automation whose target is the caller (store.ts, `dork_id`), so it
// is listed, run and fenced like any other: the plan rule, the hourly cap, plus MAX_JOBS_PER_DORK jobs and MAX_JOB_WAKES_PER_DAY wakes
// per dork and MAX_JOBS_PER_ORG jobs per org. Every job made, changed or deleted here is a notice in the dork's chat for the owner.
// Jobs the owner set up through the API are listed, marked as theirs, but are read-only here: the dork asks the owner to change them.
import { isPaidPlan, planForOrg } from "../entitlements";
import type { RuntimeEnv } from "../runtime/env";
import type { SessionRow } from "../runtime/lifecycle";
import { MAX_JOB_WAKES_PER_DAY, MAX_JOBS_PER_DORK, type JobLine, type JobResult } from "@dorks/shared";
import { jobNotice, jobWakes, triggersText } from "./standing";
import { AutomationError, createAutomation, deleteAutomation, getAutomation, nextRunAt, updateAutomation, type AutomationRow } from "./store";

const lineOf = (a: AutomationRow): JobLine => ({
  id: a.id,
  name: a.name,
  enabled: a.enabled,
  triggers: a.triggers,
  when: triggersText(a.triggers),
  instructions: a.instructions,
  nextRunAt: nextRunAt(a),
  madeBy: a.madeBy,
});

/** The fields the agent may set: never the target, nor the session settings (a job runs in its dork). */
function fields(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of ["name", "instructions", "triggers", "enabled"] as const) if (args[k] !== undefined) out[k] = args[k];
  return out;
}

/** One of the caller's own jobs; anything else is the same 404 as a job that does not exist. */
async function ownJob(env: RuntimeEnv, s: SessionRow, id: unknown): Promise<AutomationRow> {
  const a = typeof id === "string" && id ? await getAutomation(env, s.org_id, id) : null;
  if (!a || a.dorkId !== s.id) throw new AutomationError(404, "not_found", "No job of yours with that id (job_list lists them).");
  return a;
}

/** One of the caller's jobs that it made itself: the owner's stay as the owner set them. */
async function ownMadeJob(env: RuntimeEnv, s: SessionRow, id: unknown, what: string): Promise<AutomationRow> {
  const a = await ownJob(env, s, id);
  if (a.madeBy !== "dork") throw new AutomationError(403, "forbidden", `The owner set up the job "${a.name}", so you cannot ${what} it. If it should change, ask the owner (ask_user).`);
  return a;
}

const notice = (env: RuntimeEnv, s: SessionRow, what: string, a: AutomationRow) =>
  jobNotice(env, s.id, `${what} the standing job "${a.name}"${a.enabled ? "" : " (paused)"}: ${triggersText(a.triggers)}.`, `job-${what}|${a.id}|${a.updatedAt}`);

export async function jobOp(env: RuntimeEnv, s: SessionRow, args: Record<string, unknown>): Promise<JobResult> {
  if (!isPaidPlan(await planForOrg(env, s.org_id))) throw new AutomationError(403, "plan_required", "Standing jobs come with Dorks Teams.");
  const row = await env.DB.prepare("select deleting from runtime_sessions where id = ?").bind(s.id).first<{ deleting: number }>();
  if (!row || row.deleting) throw new AutomationError(403, "forbidden", "This session is gone.");
  switch (args.action) {
    case "list": {
      const { results } = await env.DB.prepare("select id from automations where org_id = ? and dork_id = ? order by lower(name)").bind(s.org_id, s.id).all<{ id: string }>();
      const jobs = (await Promise.all(results.map((r) => getAutomation(env, s.org_id, r.id)))).filter((a): a is AutomationRow => !!a);
      return { action: "list", jobs: jobs.map(lineOf), limit: MAX_JOBS_PER_DORK, wakesToday: await jobWakes(env, s.id, Date.now()), wakeLimit: MAX_JOB_WAKES_PER_DAY };
    }
    case "create": {
      const id = await createAutomation(env, s.org_id, { ...fields(args), dorkId: s.id }, "dork");
      const a = (await getAutomation(env, s.org_id, id))!;
      await notice(env, s, "Created", a);
      return { action: "create", job: lineOf(a) };
    }
    case "update": {
      const before = await ownMadeJob(env, s, args.id, "change");
      const patch = fields(args);
      if (!Object.keys(patch).length) throw new AutomationError(400, "invalid", "Name at least one of name, instructions, triggers or enabled to change.");
      await updateAutomation(env, s.org_id, before.id, patch);
      const a = (await getAutomation(env, s.org_id, before.id))!;
      await notice(env, s, "Changed", a);
      return { action: "update", job: lineOf(a) };
    }
    case "delete": {
      const a = await ownMadeJob(env, s, args.id, "delete");
      await deleteAutomation(env, s.org_id, a.id);
      await jobNotice(env, s.id, `Deleted the standing job "${a.name}".`, `job-deleted|${a.id}`);
      return { action: "delete", id: a.id, name: a.name };
    }
    default:
      throw new AutomationError(400, "invalid", "action must be list, create, update or delete");
  }
}
