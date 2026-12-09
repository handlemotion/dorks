// Standing jobs (handlemotion/dorks docs/automations.md, "Standing jobs"): an automation with a target dork (`dork_id`) does not start
// a session. Each run hands the dork its instructions and what woke it as a `notify` turn, the way a crew report or a PR notification
// reaches a session: held for its turn boundary, waking it if it sleeps. The dork decides whether the user needs to hear anything.
// The owner sees every wake, and every job the dork makes or changes, as a notice in the dork's chat.
import { NOTIFY_TAG } from "@dorks/shared";
import { sessionCard } from "../runtime/chatCards";
import type { RuntimeEnv } from "../runtime/env";
import { dispatch } from "../runtime/lifecycle";
import type { AutomationRunSource, AutomationTrigger, JobMaker, ScheduleTrigger } from "./core";

const DAY_MS = 24 * 3_600_000;

/** What a run tells its dork: the parts of store.ts's RunRequest a job reads. */
export interface Wake {
  source: AutomationRunSource;
  summary: string;
  context: string;
  repo?: string;
  timezone?: string;
  note?: string;
}

/** The parts of a job (store.ts's AutomationRow) a wake reads. */
export interface Job {
  id: string;
  orgId: string;
  name: string;
  instructions: string;
  dorkId: string | null;
  madeBy: JobMaker;
}

const SOURCES: Record<AutomationRunSource, string> = {
  schedule: "Schedule",
  manual: "Run now",
  pr_opened: "Pull request opened",
  pr_pushed: "Pull request got new commits",
  pr_merged: "Pull request merged",
  issue_opened: "Issue opened",
  comment: "Comment",
  sentry_issue: "New Sentry issue",
  sentry_spike: "Sentry error spike",
  sentry_monitor: "Sentry monitor failing",
};

/** The trigger in a few words: `Schedule: Every day at 09:00`, `Pull request opened in acme/app: #12 Fix login by @alice`. */
export const wakeLabel = (r: Wake) => `${SOURCES[r.source] ?? r.source}${r.repo && r.source !== "schedule" ? ` in ${r.repo}` : ""}: ${r.summary.replace(/\s+/g, " ").trim()}`;

/** When it woke, in the schedule's zone (else UTC): `Wed, 9 Dec 2026, 09:00 Europe/Berlin`. */
export function wakeTime(ms: number, timezone = "UTC"): string {
  try {
    const t = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(
      ms,
    );
    return `${t} ${timezone}`;
  } catch {
    return `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  }
}

/** Text from outside the envelope's author: an inner `<dorks-event>` cannot close or open one. */
const defang = (s: string) => s.replace(new RegExp(`<(/?)${NOTIFY_TAG}`, "gi"), "&lt;$1" + NOTIFY_TAG);
const quote = (s: string) => `  > ${defang(s.trim()).replace(/\n/g, "\n  > ")}`;

/**
 * The turn a run hands its dork: what woke it (job, trigger, time), the run's own context (untrusted text in it is already quoted
 * and labelled), then the job's instructions, and how to decide whether the user needs to hear anything.
 */
export function jobMessage(a: Pick<Job, "id" | "name" | "instructions" | "madeBy">, r: Wake, now: number): string {
  return [
    `<${NOTIFY_TAG} source="job" job="${a.id}">`,
    `## Woken by your standing job "${defang(a.name)}"`,
    `- Trigger: ${defang(wakeLabel(r))}${r.note ? ` (${defang(r.note)})` : ""}`,
    `- Time: ${wakeTime(now, r.timezone)}`,
    "",
    defang(r.context.trim()),
    "",
    "The job's instructions:",
    "",
    quote(a.instructions),
    "",
    "This turn comes from a standing job, not from the user, and nobody is waiting on it. Do what the instructions ask. Write to the user " +
      "only what is worth their attention (a finding, something that broke, a decision they need to make); when there is nothing, end " +
      "your turn with one short line saying so. job_list, job_update and job_delete manage your jobs." +
      (a.madeBy === "owner" ? " The owner set up this job: you cannot change or delete it; ask them (ask_user) if it should change." : ""),
    `</${NOTIFY_TAG}>`,
  ].join("\n");
}

/**
 * Job runs that woke this dork in the last 24 hours (the daily cap: MAX_JOB_WAKES_PER_DAY). Run now counts too. Counted from job_wakes
 * (migration 0060), not the runs: a deleted job's runs go with it, its wakes stay, so deleting and recreating jobs does not reset it.
 */
export async function jobWakes(env: RuntimeEnv, dorkId: string, now: number): Promise<number> {
  const r = await env.DB.prepare("select count(*) as n from job_wakes where dork_id = ? and created_at > ?")
    .bind(dorkId, now - DAY_MS)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

/** One wake for the daily cap (the run's id, so a retry counts once); wakes older than the cap's day go. */
export async function recordWake(env: RuntimeEnv, a: Pick<Job, "orgId" | "dorkId">, runId: string, now: number) {
  if (!a.dorkId) return;
  await env.DB.batch([
    env.DB.prepare("insert or ignore into job_wakes (id, org_id, dork_id, created_at) values (?, ?, ?, ?)").bind(runId, a.orgId, a.dorkId, now),
    env.DB.prepare("delete from job_wakes where created_at <= ?").bind(now - DAY_MS),
  ]);
}

/** A job whose dork cannot take messages stops: no schedule, no event wakes it until someone turns it back on. */
export async function pauseJob(env: RuntimeEnv, id: string, now: number) {
  await env.DB.prepare("update automations set enabled = 0, next_fire_at = null, updated_at = ? where id = ?").bind(now, id).run();
}

export const GONE = "The dork this job wakes was deleted.";
export const ARCHIVED = "The dork this job wakes is archived.";

/**
 * Hands one run to the job's dork: a notify command (cid from the run, so a retry is one turn), held for the dork's turn boundary and
 * waking it if it sleeps, and a notice in its chat for the owner. Returns why it could not, or null.
 */
export async function wakeDork(env: RuntimeEnv, a: Job, r: Wake, runId: string, now: number): Promise<string | null> {
  if (!a.dorkId) return GONE;
  const d = await env.DB.prepare("select id, archived, deleting from runtime_sessions where id = ? and org_id = ?").bind(a.dorkId, a.orgId).first<{ id: string; archived: number; deleting: number }>();
  if (!d || d.deleting) return GONE;
  if (d.archived) return ARCHIVED;
  const cid = `job-${runId.replaceAll("-", "")}`;
  const text = jobMessage(a, r, now);
  // Published only if the machine takes the notify (lifecycle.ts outbox); an archived dork refuses it.
  const res = await dispatch(env, d.id, { t: "notify" }, { queued: true, command: { cid, body: JSON.stringify({ t: "notify", id: cid, text, kinds: [], prs: [] }), by: "job" } });
  if (!res) return GONE;
  if (res.rejected) return ARCHIVED;
  await jobNotice(env, d.id, `Woken by the job "${a.name}": ${wakeLabel(r)}`, `job-wake|${runId}`);
  return null;
}

/** A line in the dork's chat for the owner (a `notify` event with source "job", folded to a plain notice). Best effort. */
export const jobNotice = (env: RuntimeEnv, dorkId: string, text: string, key: string) =>
  sessionCard(env, dorkId, [{ type: "notify", kinds: [], prs: [], source: "job", text: text.slice(0, 500) }], key);

const EVENTS: Record<string, string> = {
  pr_opened: "a pull request is opened",
  pr_pushed: "a pull request gets new commits",
  pr_merged: "a pull request is merged",
  issue_opened: "an issue is opened",
  comment: "someone comments",
  sentry_issue: "Sentry sees a new issue",
  sentry_spike: "an issue spikes",
  sentry_monitor: "a monitor fails",
};
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** One trigger as a phrase: `every day at 09:00 (Europe/Berlin)`, `when a pull request is opened in acme/app`. */
export function triggerText(t: AutomationTrigger): string {
  if (t.kind === "schedule") return `${scheduleWords(t)} (${t.timezone})`;
  if (t.kind === "github") return `when ${EVENTS[t.event]} in ${t.repo}${t.authors.length ? ` by ${t.authors.join(", ")}` : ""}`;
  return `when ${EVENTS[t.event]} in Sentry project ${t.project}${t.environment ? ` (${t.environment})` : ""}${t.event === "sentry_spike" ? ` past ${t.threshold} events an hour` : ""}`;
}
function scheduleWords(t: ScheduleTrigger): string {
  if (t.every === "hour") return `every hour at :${t.time.slice(3)}`;
  if (t.every === "day") return `every day at ${t.time}`;
  if (t.every === "weekdays") return `every weekday at ${t.time}`;
  return `every ${DAYS[t.day]} at ${t.time}`;
}
export const triggersText = (ts: AutomationTrigger[]) => ts.map(triggerText).join("; ");
