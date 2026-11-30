import {
  SENTRY_PLUGIN,
  sentryConnectionOf,
  orgFor,
  sentryOrganizations,
  sentryProblem,
  sentryProjectChoices,
  observeProject,
  sentryRunRequest,
  sentryTriggerFor,
  sentryWatches,
  ISSUE_COOLDOWN_MS,
  watchLabel,
  type SentryIssueEvent,
  type SentryOrg,
  type SentryProjectChoice,
  type SentryWatch,
  type SentryWatchState,
} from "@dorks/core/sentryWatch";
import type { SentryTrigger } from "@dorks/shared";
import { aad } from "../lib/aad";
import { decrypt } from "@dorks/core/crypto";
import { fail, OWNER, touch, type App } from "../app";
import { json } from "../db";
import { latestEventDigest, SentryError, type SentryClient } from "@dorks/core/sentry";
import { setTimer } from "../lifecycle/dispatch";
import { open, putMcpServer } from "./mcpServers";
import { readSettings } from "./settings";
import { allAutomations, SENTRY_JOB, sentryTriggers, startRun, type AutomationRow, type RunRequest } from "./automations";

// The Sentry watcher for automations' Sentry triggers (docs/automations.md, "Sentry"). No webhooks, as for GitHub: the server runs on
// the owner's computer, so every minute it reads, per watched project and environment, only the issue lists its triggers need, with
// the token of the `sentry` plugin (Plugins), and turns what changed since the last read into events (@dorks/core/sentryWatch, which
// dorks-cloud shares). The first read of a list is its baseline: nothing already there starts a run.

export const SENTRY_WATCH_MS = 60_000;
const NOT_CONNECTED_MS = 5 * 60_000;

/** The `sentry` plugin's token and API origin, or why there is none. */
export async function sentryClient(app: App): Promise<{ client: SentryClient } | { problem: string }> {
  const row = app.db.get<Parameters<typeof open>[1]>("SELECT * FROM mcp_servers WHERE name = ?", SENTRY_PLUGIN);
  const c = sentryConnectionOf(row && { transport: row.transport, url: row.url, ...(await open(app, row)) });
  return "problem" in c ? c : { client: { fetch: app.fetch, token: c.token, base: c.base, now: () => app.now() } };
}

/** Whether the `sentry` plugin exists at all (the view says so without opening it). */
export const sentryPluginSaved = (app: App) => !!app.db.get("SELECT 1 AS x FROM mcp_servers WHERE name = ?", SENTRY_PLUGIN);

/** The projects and environments enabled automations watch, with the lists each needs. */
export const watchedProjects = (app: App) => sentryWatches(allAutomations(app).flatMap((a) => (a.enabled ? sentryTriggers(a) : [])));

/** The trigger of this automation an event starts a run of, if any. */
export function matchingTrigger(app: App, a: AutomationRow, e: SentryIssueEvent): SentryTrigger | undefined {
  const t = sentryTriggerFor(sentryTriggers(a), e);
  if (!t) return undefined;
  // One issue is one investigation: not again while this automation's session for it works, nor within the cooldown.
  if (recentlyRanOnIssue(app, a.id, e.issue.permalink)) return undefined;
  return t;
}

const recentlyRanOnIssue = (app: App, automationId: string, url: string) =>
  !!app.db.get(
    `SELECT 1 AS x FROM automation_runs r LEFT JOIN dorks d ON d.id = r.dork_id
     WHERE r.automation_id = ? AND r.url = ? AND r.status = 'started' AND (r.created_at > ? OR d.state IN ('creating', 'working', 'waking'))`,
    automationId,
    url,
    app.now() - ISSUE_COOLDOWN_MS,
  );

function saveWatch(app: App, key: string, state: SentryWatchState, error: string | null) {
  const old = app.db.get<{ error: string | null }>("SELECT error FROM sentry_watch WHERE key = ?", key);
  app.db.run(
    "INSERT INTO sentry_watch (key, state, error, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (key) DO UPDATE SET state = excluded.state, error = excluded.error, updated_at = excluded.updated_at",
    key,
    JSON.stringify(state),
    error,
    app.now(),
  );
  if (!old || old.error !== error) touch(app, { t: "automations" });
}

/** One pass over every watched project. Returns when to come back, or null when nothing is watched. */
export async function sentryWatchOnce(app: App): Promise<number | null> {
  const watches = watchedProjects(app);
  app.db.tx(() => {
    for (const r of app.db.all<{ key: string }>("SELECT key FROM sentry_watch")) if (!watches.has(r.key)) app.db.run("DELETE FROM sentry_watch WHERE key = ?", r.key);
  });
  if (!watches.size) return null;
  /** Every watch keeps its state and shows `problem` (the connection's, which no project read can get past). */
  const blocked = (problem: string) => {
    app.db.tx(() => {
      for (const key of watches.keys()) saveWatch(app, key, json<SentryWatchState>(stateOf(app, key)?.state) ?? {}, problem);
    });
    return NOT_CONNECTED_MS;
  };
  const sentry = await sentryClient(app);
  if ("problem" in sentry) return blocked(sentry.problem);
  let orgs: SentryOrg[];
  try {
    orgs = await sentryOrganizations(sentry.client);
  } catch (e) {
    if (!(e instanceof SentryError)) throw e;
    const problem = sentryProblem(e, "organizations");
    if (problem) return blocked(problem);
    console.error("sentry watch: organizations", e.reason);
    return e.reason === "rate_limited" ? Math.max(SENTRY_WATCH_MS, (e.retryAt ?? 0) - app.now()) : SENTRY_WATCH_MS;
  }
  let wait = SENTRY_WATCH_MS;
  for (const [key, w] of watches) wait = Math.max(wait, await watchOne(app, sentry.client, orgs, key, w));
  return wait;
}

const stateOf = (app: App, key: string) => app.db.get<{ state: string }>("SELECT state FROM sentry_watch WHERE key = ?", key);

/** Reads one watch and starts the runs its events owe. Returns how long to wait before the next pass (longer when rate limited). */
async function watchOne(app: App, base: SentryClient, orgs: SentryOrg[], key: string, w: SentryWatch): Promise<number> {
  const row = stateOf(app, key);
  const old = json<SentryWatchState>(row?.state) ?? {};
  const org = orgFor(orgs, w.org || undefined);
  if ("problem" in org) {
    app.db.tx(() => saveWatch(app, key, old, org.problem));
    return SENTRY_WATCH_MS;
  }
  const client = { ...base, base: org.api };
  let result: Awaited<ReturnType<typeof observeProject>>;
  try {
    result = await observeProject(client, org.slug, w, old, app.now());
  } catch (e) {
    if (!(e instanceof SentryError)) throw e;
    const problem = sentryProblem(e, `project ${w.project}`);
    // A project that moved or was renamed is looked up again next time.
    const keep = e.reason === "not_found" ? { ...old, projectId: undefined } : old;
    if (problem || !row) app.db.tx(() => saveWatch(app, key, keep, problem));
    else console.error("sentry watch failed", key, e.reason);
    return e.reason === "rate_limited" ? (e.retryAt ?? 0) - app.now() : SENTRY_WATCH_MS;
  }
  // The latest event of each issue that will start a run, read before the transaction (it is a network call).
  for (const e of result.events) if (allAutomations(app).some((a) => a.enabled && matchingTrigger(app, a, e))) e.digest = await latestEventDigest(client, org.slug, e.issue.id);
  app.db.tx(() => {
    saveWatch(app, key, result.state, null);
    for (const e of result.events)
      for (const a of allAutomations(app)) {
        if (!a.enabled) continue;
        const t = matchingTrigger(app, a, e);
        if (t) startRun(app, a, sentryRunRequest(e, t, org.slug) as RunRequest);
      }
  });
  return SENTRY_WATCH_MS;
}

/** The projects of every organization the `sentry` plugin's token sees, for the trigger editor. */
export async function sentryProjects(app: App): Promise<{ projects: SentryProjectChoice[] }> {
  const sentry = await sentryClient(app);
  if ("problem" in sentry) return fail("not_configured", sentry.problem);
  try {
    return { projects: await sentryProjectChoices(sentry.client) };
  } catch (e) {
    if (!(e instanceof SentryError)) throw e;
    return fail("failed", sentryProblem(e, "organizations") ?? "Sentry could not be reached. Try again.");
  }
}

/** Why the triggers' watches cannot read, by watch: `acme/web on Sentry`. */
export function sentryWatchProblems(app: App, triggers: SentryTrigger[]): { repo: string; message: string }[] {
  if (!triggers.length) return [];
  if (!sentryPluginSaved(app)) return [{ repo: "Sentry", message: "Connect Sentry in Plugins so its triggers can watch your projects." }];
  const keys = [...sentryWatches(triggers).keys()];
  return app.db
    .all<{ key: string; error: string | null }>(`SELECT key, error FROM sentry_watch WHERE error IS NOT NULL AND key IN (${keys.map(() => "?").join(", ")})`, ...keys)
    .map((w) => ({ repo: `${watchLabel(w.key)} on Sentry`, message: w.error! }));
}

/** The Sentry watcher job: one pass, then the next one, unless nothing is left to watch. */
export async function runSentryWatch(app: App) {
  let next: number | null = SENTRY_WATCH_MS;
  try {
    next = await sentryWatchOnce(app);
  } finally {
    if (next !== null) app.db.tx(() => setTimer(app, "", SENTRY_JOB, next!));
  }
}

/**
 * Before Sentry triggers read the `sentry` plugin's token, Settings held a Sentry token, organization and URL. On start, a token still
 * there becomes the `sentry` plugin (the hosted MCP server; for a self-hosted Sentry, its local server with SENTRY_HOST) unless one is
 * saved already, Sentry triggers that name no organization get the saved one, and the Settings columns are cleared. Never throws.
 */
export async function adoptSentrySettings(app: App): Promise<void> {
  try {
    const s = readSettings(app);
    if (!s.sentryTokenEnc) return;
    const token = await decrypt(app.ring, s.sentryTokenEnc, aad.sentryToken(OWNER));
    if (!sentryPluginSaved(app))
      await putMcpServer(
        app,
        SENTRY_PLUGIN,
        s.sentryUrl
          ? { transport: "stdio", command: "npx", args: ["-y", "@sentry/mcp-server@latest"], env: { SENTRY_ACCESS_TOKEN: token, SENTRY_HOST: new URL(s.sentryUrl).host } }
          : { transport: "http", url: "https://mcp.sentry.dev/mcp", headers: { Authorization: `Sentry-Bearer ${token}` } },
      );
    app.db.tx(() => {
      if (s.sentryOrg)
        for (const a of allAutomations(app)) {
          if (!sentryTriggers(a).some((t) => !t.org)) continue;
          const triggers = a.triggers.map((t) => (t.kind === "sentry" && !t.org ? { ...t, org: s.sentryOrg!.toLowerCase() } : t));
          app.db.run("UPDATE automations SET triggers = ? WHERE id = ?", JSON.stringify(triggers), a.id);
        }
      app.db.run("UPDATE settings SET sentry_token_enc = NULL, sentry_org = NULL, sentry_url = NULL, sentry_api = NULL WHERE id = 1");
      touch(app, { t: "automations" });
    });
    console.error("sentry: moved the Settings connection to the sentry plugin");
  } catch (e) {
    console.error("sentry: could not move the Settings connection", e instanceof Error ? e.message : e);
  }
}
