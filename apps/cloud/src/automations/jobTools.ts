// The bridge op `job` (handlemotion/dorks docs/automations.md): the job_* tools a dork uses to manage its own routines, always scoped to
// the calling dork. A routine is an automation the dork owns (store.ts, `dork_id`), so it is listed, run and fenced like any other:
// the plan rule, the hourly cap, plus MAX_JOBS_PER_DORK routines, MAX_JOB_WAKES_PER_DAY wakes and MAX_UNPROMPTED_PER_DAY unprompted
// messages per dork, and MAX_JOBS_PER_ORG routines per org. job_create only suggests: the routine waits, paused, for the owner's Add on
// its card in the chat. The dork manages every routine it owns, including the ones the owner set up before routines; each change is a
// notice in its chat for the owner.
import { isPaidPlan, planForOrg } from "../entitlements";
import type { RuntimeEnv } from "../runtime/env";
import type { SessionRow } from "../runtime/lifecycle";
import { MAX_JOB_WAKES_PER_DAY, MAX_JOBS_PER_DORK, MAX_UNPROMPTED_PER_DAY, type JobLine, type JobResult } from "@dorks/shared";
import { jobNotice, jobWakes, routineCard, triggersText, unpromptedToday } from "./standing";
import { AutomationError, createAutomation, deleteAutomation, getAutomation, nextRunAt, updateAutomation, type AutomationRow } from "./store";

const lineOf = (a: AutomationRow): JobLine => ({
  id: a.id,
  name: a.name,
  enabled: a.enabled,
  suggested: a.suggested,
  triggers: a.triggers,
  when: triggersText(a.triggers),
  instructions: a.instructions,
  nextRunAt: nextRunAt(a),
  madeBy: a.madeBy,
});

/** The fields the agent may set: never the target, nor the session settings (a routine runs in its dork). */
function fields(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of ["name", "instructions", "triggers", "enabled"] as const) if (args[k] !== undefined) out[k] = args[k];
  return out;
}

/** One of the caller's own routines; anything else is the same 404 as a routine that does not exist. */
async function ownJob(env: RuntimeEnv, s: SessionRow, id: unknown): Promise<AutomationRow> {
  const a = typeof id === "string" && id ? await getAutomation(env, s.org_id, id) : null;
  if (!a || a.dorkId !== s.id) throw new AutomationError(404, "not_found", "No routine of yours with that id (job_list lists them).");
  return a;
}

const state = (a: AutomationRow) => (a.suggested ? " (suggested, waiting for the owner's Add)" : a.enabled ? "" : " (paused)");
const notice = (env: RuntimeEnv, s: SessionRow, what: string, a: AutomationRow) =>
  jobNotice(env, s.id, `${what} the routine "${a.name}"${state(a)}: ${triggersText(a.triggers)}.`, `job-${what}|${a.id}|${a.updatedAt}`);

export async function jobOp(env: RuntimeEnv, s: SessionRow, args: Record<string, unknown>): Promise<JobResult> {
  if (!isPaidPlan(await planForOrg(env, s.org_id))) throw new AutomationError(403, "plan_required", "Routines come with Dorks Teams.");
  const row = await env.DB.prepare("select deleting from runtime_sessions where id = ?").bind(s.id).first<{ deleting: number }>();
  if (!row || row.deleting) throw new AutomationError(403, "forbidden", "This worker is gone.");
  switch (args.action) {
    case "list": {
      const { results } = await env.DB.prepare("select id from automations where org_id = ? and dork_id = ? order by lower(name)").bind(s.org_id, s.id).all<{ id: string }>();
      const jobs = (await Promise.all(results.map((r) => getAutomation(env, s.org_id, r.id)))).filter((a): a is AutomationRow => !!a);
      const now = Date.now();
      return {
        action: "list",
        jobs: jobs.map(lineOf),
        limit: MAX_JOBS_PER_DORK,
        wakesToday: await jobWakes(env, s.id, now),
        wakeLimit: MAX_JOB_WAKES_PER_DAY,
        unpromptedToday: await unpromptedToday(env, s.id, now),
        unpromptedLimit: MAX_UNPROMPTED_PER_DAY,
      };
    }
    case "create": {
      // A suggestion: paused until the owner taps Add on its card (store.ts decideRoutine), deleted by Dismiss.
      const id = await createAutomation(env, s.org_id, { ...fields(args), enabled: false, dorkId: s.id }, "dork", { suggested: true });
      const a = (await getAutomation(env, s.org_id, id))!;
      await routineCard(env, s.id, { type: "routine_suggested", routineId: a.id, name: a.name, when: triggersText(a.triggers), instructions: a.instructions.slice(0, 600) });
      return { action: "create", job: lineOf(a) };
    }
    case "update": {
      const before = await ownJob(env, s, args.id);
      const patch = fields(args);
      if (!Object.keys(patch).length) throw new AutomationError(400, "invalid", "Name at least one of name, instructions, triggers or enabled to change.");
      await updateAutomation(env, s.org_id, before.id, patch, "dork");
      const a = (await getAutomation(env, s.org_id, before.id))!;
      await notice(env, s, a.enabled === before.enabled ? "Changed" : a.enabled ? "Resumed" : "Paused", a);
      return { action: "update", job: lineOf(a) };
    }
    case "delete": {
      const a = await ownJob(env, s, args.id);
      await deleteAutomation(env, s.org_id, a.id);
      if (!a.suggested) await jobNotice(env, s.id, `Deleted the routine "${a.name}".`, `job-deleted|${a.id}`);
      return { action: "delete", id: a.id, name: a.name };
    }
    default:
      throw new AutomationError(400, "invalid", "action must be list, create, update or delete");
  }
}
