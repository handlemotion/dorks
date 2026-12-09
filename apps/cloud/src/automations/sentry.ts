// Sentry triggers for cloud orgs (handlemotion/dorks docs/automations.md, "Sentry"), on the minute cron. The connection is the org's
// `sentry` plugin (the MCP server Customize › Plugins saves, src/runtime/mcp.ts): its token is opened here, in the Worker, and never
// sent anywhere but Sentry. Watching, events and the run's text are apps/server's lib/sentryWatch.ts, imported unchanged; this file
// keeps the state in D1 (`sentry_watch`, per org) and starts runs through store.ts's startRun.
import { latestEventDigest, SentryError, type SentryClient } from "@dorks/core/sentry";
import {
  ISSUE_COOLDOWN_MS,
  NOT_CONNECTED,
  observeProject,
  orgFor,
  SENTRY_PLUGIN,
  sentryConnectionOf,
  sentryOrganizations,
  sentryProblem,
  sentryProjectChoices,
  sentryRunRequest,
  sentryTriggerFor,
  sentryWatches,
  watchLabel,
  type SentryIssueEvent,
  type SentryOrg,
  type SentryProjectChoice,
  type SentryWatch,
  type SentryWatchState,
} from "@dorks/core/sentryWatch";
import type { RuntimeEnv } from "../runtime/env";
import { runtimeEngine } from "../runtime/engine";
import { open, serverRow } from "../runtime/mcp";
import { AutomationError, startRun, type AutomationRow, type RunRequest } from "./store";
import type { SentryTrigger } from "./core";

/** The org's automations with Sentry triggers, read by the cron, and each one's triggers. */
type Watched = { a: AutomationRow; triggers: SentryTrigger[] };

export const sentryTriggers = (a: Pick<AutomationRow, "triggers">) => a.triggers.filter((t): t is SentryTrigger => t.kind === "sentry");

/** The `sentry` plugin's token and API origin, or why there is none. */
export async function sentryClientFor(env: RuntimeEnv, orgId: string): Promise<{ client: SentryClient } | { problem: string }> {
  const row = await serverRow(env, orgId, SENTRY_PLUGIN);
  const c = sentryConnectionOf(row && { transport: row.transport, url: row.url, ...(await open(env, row)) });
  return "problem" in c ? c : { client: { fetch: (input, init) => fetch(input, init), token: c.token, base: c.base, now: () => Date.now() } };
}

/** `GET …/api/sentry/projects`: every project the plugin's token sees, in all its organizations. */
export async function sentryProjectsFor(env: RuntimeEnv, orgId: string): Promise<{ projects: SentryProjectChoice[] }> {
  const sentry = await sentryClientFor(env, orgId);
  if ("problem" in sentry) throw new AutomationError(412, "not_configured", sentry.problem);
  try {
    return { projects: await sentryProjectChoices(sentry.client) };
  } catch (e) {
    if (!(e instanceof SentryError)) throw e;
    throw new AutomationError(502, "failed", sentryProblem(e, "organizations") ?? "Sentry could not be reached. Try again.");
  }
}

/** Why an automation's Sentry triggers cannot watch, for its view: the plugin missing, or a watch's last read failed. */
export async function sentryProblemsFor(env: RuntimeEnv, orgId: string, triggers: SentryTrigger[]): Promise<{ repo: string; message: string }[]> {
  if (!triggers.length) return [];
  if (!(await env.DB.prepare("select 1 as x from org_mcp_servers where org_id = ? and name = ?").bind(orgId, SENTRY_PLUGIN).first())) return [{ repo: "Sentry", message: NOT_CONNECTED }];
  const keys = [...sentryWatches(triggers).keys()];
  const { results } = await env.DB.prepare(`select key, error from sentry_watch where org_id = ? and error is not null and key in (${keys.map(() => "?").join(", ")})`)
    .bind(orgId, ...keys)
    .all<{ key: string; error: string }>();
  return results.map((w) => ({ repo: `${watchLabel(w.key)} on Sentry`, message: w.error }));
}

// ---------------------------------------------------------------- the cron

async function readState(env: RuntimeEnv, orgId: string, key: string): Promise<{ state: SentryWatchState; seen: boolean }> {
  const r = await env.DB.prepare("select state from sentry_watch where org_id = ? and key = ?").bind(orgId, key).first<{ state: string }>();
  if (!r) return { state: {}, seen: false };
  try {
    return { state: JSON.parse(r.state) as SentryWatchState, seen: true };
  } catch {
    return { state: {}, seen: true };
  }
}

/** Saves a watch's state and error; the org's automations feed hears when the error changed (store.ts's touch, via startRun or here). */
async function saveWatch(env: RuntimeEnv, orgId: string, key: string, state: SentryWatchState, error: string | null) {
  await env.DB.prepare(
    `insert into sentry_watch (org_id, key, state, error, updated_at) values (?, ?, ?, ?, ?)
     on conflict (org_id, key) do update set state = excluded.state, error = excluded.error, updated_at = excluded.updated_at`,
  )
    .bind(orgId, key, JSON.stringify(state), error, Date.now())
    .run();
}

const WORKING = new Set(["creating", "working", "waking"]);

/** One issue is one investigation: not again while this automation's session for it works, nor within the cooldown. */
async function recentlyRanOnIssue(env: RuntimeEnv, a: AutomationRow, url: string, now: number): Promise<boolean> {
  const last = await env.DB.prepare("select dork_id, created_at from automation_runs where automation_id = ? and url = ? and status = 'started' order by created_at desc limit 1")
    .bind(a.id, url)
    .first<{ dork_id: string | null; created_at: number }>();
  if (!last) return false;
  if (last.created_at > now - ISSUE_COOLDOWN_MS) return true;
  // A standing job's dork is long-lived and works on other things too: only the cooldown holds it back.
  if (!last.dork_id || a.dorkId) return false;
  const s = (await runtimeEngine(env).sessions(a.orgId, [last.dork_id])).get(last.dork_id);
  return !!s && WORKING.has(s.state);
}

/** The automations (and their triggers) an event starts a run of. */
async function matching(env: RuntimeEnv, watched: Watched[], e: SentryIssueEvent, now: number) {
  const out: { a: AutomationRow; t: SentryTrigger }[] = [];
  for (const { a, triggers } of watched) {
    const t = sentryTriggerFor(triggers, e);
    if (t && !(await recentlyRanOnIssue(env, a, e.issue.permalink, now))) out.push({ a, t });
  }
  return out;
}

/** Reads one watch and starts the runs its events owe. */
async function watchOne(env: RuntimeEnv, orgId: string, base: SentryClient, orgs: SentryOrg[], watched: Watched[], key: string, w: SentryWatch, now: number) {
  const { state: old, seen } = await readState(env, orgId, key);
  const org = orgFor(orgs, w.org || undefined);
  if ("problem" in org) return saveWatch(env, orgId, key, old, org.problem);
  const client = { ...base, base: org.api };
  let result: Awaited<ReturnType<typeof observeProject>>;
  try {
    result = await observeProject(client, org.slug, w, old, now);
  } catch (e) {
    if (!(e instanceof SentryError)) throw e;
    const problem = sentryProblem(e, `project ${w.project}`);
    // A project that moved or was renamed is looked up again next time.
    const keep = e.reason === "not_found" ? { ...old, projectId: undefined } : old;
    if (problem || !seen) await saveWatch(env, orgId, key, keep, problem);
    else console.error("sentry watch failed", orgId, key, e.reason);
    return;
  }
  // The state first: a pass that fails while starting runs must not replay its events (event keys would stop a second run anyway).
  await saveWatch(env, orgId, key, result.state, null);
  for (const e of result.events) {
    const due = await matching(env, watched, e, now);
    if (!due.length) continue;
    e.digest = await latestEventDigest(client, org.slug, e.issue.id);
    for (const { a, t } of due) {
      try {
        await startRun(env, a, sentryRunRequest(e, t, org.slug) as RunRequest, now);
      } catch (err) {
        console.error("sentry run failed to start", a.id, err instanceof Error ? err.message : err);
      }
    }
  }
}

/** One org's pass: its plugin's token, the organizations it sees, then every watch. */
async function watchOrg(env: RuntimeEnv, orgId: string, watched: Watched[], now: number) {
  const watches = sentryWatches(watched.flatMap((x) => x.triggers));
  // Watches no automation needs any more go.
  const { results } = await env.DB.prepare("select key from sentry_watch where org_id = ?").bind(orgId).all<{ key: string }>();
  const stale = results.filter((r) => !watches.has(r.key));
  if (stale.length) await env.DB.batch(stale.map((r) => env.DB.prepare("delete from sentry_watch where org_id = ? and key = ?").bind(orgId, r.key)));
  /** Every watch keeps its state and shows `problem`: the connection's, which no project read gets past. */
  const blocked = async (problem: string) => {
    for (const key of watches.keys()) await saveWatch(env, orgId, key, (await readState(env, orgId, key)).state, problem);
  };
  const sentry = await sentryClientFor(env, orgId);
  if ("problem" in sentry) return blocked(sentry.problem);
  let orgs: SentryOrg[];
  try {
    orgs = await sentryOrganizations(sentry.client);
  } catch (e) {
    if (!(e instanceof SentryError)) throw e;
    const problem = sentryProblem(e, "organizations");
    if (problem) return blocked(problem);
    console.error("sentry watch: organizations", orgId, e.reason);
    return;
  }
  for (const [key, w] of watches) await watchOne(env, orgId, sentry.client, orgs, watched, key, w, now);
}

/**
 * The minute cron's Sentry pass: every org with an active automation that has a Sentry trigger. Orgs are read one after another and
 * one failing does not stop the others. A watch's first read is its baseline.
 */
export async function sentryWatchTick(env: RuntimeEnv, rows: AutomationRow[], now = Date.now()): Promise<void> {
  const byOrg = new Map<string, Watched[]>();
  for (const a of rows) {
    const triggers = a.enabled && !a.system ? sentryTriggers(a) : [];
    if (triggers.length) byOrg.set(a.orgId, [...(byOrg.get(a.orgId) ?? []), { a, triggers }]);
  }
  for (const [orgId, watched] of byOrg) {
    try {
      await watchOrg(env, orgId, watched, now);
    } catch (e) {
      console.error("sentry watch:", orgId, e instanceof Error ? e.message : e);
    }
  }
}
