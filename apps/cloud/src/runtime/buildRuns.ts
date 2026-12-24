// A build run for cloud orgs (handlemotion/dorks apps/server services/buildRuns.ts; docs/builds.md "A run, step by step"): a sandbox
// from the org's base snapshot runs the build's setup; an `image` run then checks the disk for secrets and saves it as the build's
// Boat saved snapshot, a `trial` run stops after the setup. The Boat calls are the dorks app's own driver (lib/boatSnapshots.ts).
//
// Where apps/server holds a run in one fiber, the Worker runs it as a chain of Queue messages (`{buildRun}`, src/runtime/jobs.ts's
// queue): each carries on from the step stored on the row (sandbox, setup command, attach offsets, save started) and hands over to a
// fresh message before the consumer's 15 minutes run out. The minute cron re-sends a run whose last message went quiet (beat_at), and
// a cancel or a failure deletes the sandbox. Teams orgs build on their own Boat key; Dorks Cloud orgs on Dorks' account through cloud
// credit (the org's scoped key in its environment, the grant asked before the sandbox is made), like their sessions' boxes.
//
// Secrets: an image run of the approved spec gets the build-time variables; a trial only the plain ones. GitHub installation tokens
// are used by the clone step and deleted before the setup script starts. Output is redacted before it is stored.
import type { BuildSpec, DraftVar, RunKind } from "@dorks/shared";
import { Effect, Fiber } from "effect";
import { boatSnapshotDriver, boatBuildFailureMessage } from "@dorks/core/boatSnapshots";
import type { SnapshotDriver } from "@dorks/core/snapshot";
import { creditCredentials, CreditError, hasCloudCredit } from "../cloud-credit/accounts";
import { grantSandbox } from "../cloud-credit/credit";
import { mintInstallationToken, type GithubAppEnv } from "../github/app";
import { inEnvironment } from "./boatEnv";
import { buildVarValues, digestVars, dorkBuild, draftView, getBuild, isProposal, ownBuild, runViewOf, secretValues, varsOf, type BuildRow, type RunRow } from "./builds";
import { appendLog, BuildError, byteLength, CRED_HELPER, cloneCommand, hashSpec, imageName, logFrom, redactor, refuse, setupFiles, specOf, tail, TMP } from "./buildSpec";
import type { RuntimeEnv } from "./env";
import { getSecret } from "./secrets";
import { NO_BASE, teamBase } from "./baseSnapshot";
import { BoatAuthError, boatConnected, teamBoatFetch, teamBoatKey } from "./boatAuth";
import { sessionCard } from "./chatCards";
import { refreshDue } from "./buildDrift";

export type BuildMessage = { buildRun: string } | { buildForget: string };

export const AGENT_TRIALS_PER_DAY = 10;
export const AGENT_IMAGES_PER_DAY = 5;
const DAY = 24 * 3600_000;
const SETUP_CAP_MS = 30 * 60_000;
const SAVE_POLL_MS = 3_000;
const SAVE_CAP_MS = 20 * 60_000;
const SCAN_CAP_MS = 20 * 60_000;
const FLUSH_MS = 2_000;
/** A message stops starting new waits after this long, so it ends within the consumer's 15 minutes (an attach lasts up to 10). */
const HANDOVER_MS = 3 * 60_000;
/** A run whose last message has said nothing for this long is sent again by the cron. */
export const QUIET_MS = 16 * 60_000;

type Provider = "teams" | "cloud";
/** `base` is Boat's `from` (for Teams, possibly Dorks' share code); `baseId` the snapshot's stable identity, recorded as image_base. */
type Boat = { driver: SnapshotDriver; base: string | undefined; baseId?: string; provider: Provider };

/** A failure already written for the person (or agent) reading it. */
class RunError extends Error {}
/** A cancel (or a newer attempt) took the run over: this message stops; the sandbox is cleaned up by whoever holds it now. */
class Superseded extends Error {}
/** This message has done its share: a fresh one carries on after `delaySeconds`. */
class Handover extends Error {
  constructor(readonly delaySeconds: number) {
    super("handover");
  }
}

// ---------------------------------------------------------------- the org's Boat for builds
/** The Boat account the org builds on now (its plan), with the base snapshot images are layered on. */
export async function buildBoat(env: RuntimeEnv, orgId: string, provider?: Provider): Promise<Boat> {
  if (provider === "cloud") {
    if (!(await hasCloudCredit(env, orgId))) {
      // A cloud run (or image) of an org that has left Dorks Cloud: Dorks' own key cleans it up, scoped to that org's labels.
      if (!env.BOAT_API_KEY) throw new RunError("Legacy cloud storage is not configured.");
      return { driver: boatSnapshotDriver({ apiKey: env.BOAT_API_KEY, org: env.BOAT_ORG || undefined }), base: env.CLOUD_BOAT_SNAPSHOT, provider: "cloud" };
    }
    let creds: { apiKey: string; environment: string };
    try {
      creds = await creditCredentials(env, orgId);
    } catch (e) {
      if (e instanceof CreditError) throw new RunError(e.message);
      throw e;
    }
    return { driver: boatSnapshotDriver({ apiKey: creds.apiKey, org: env.BOAT_ORG || undefined, fetch: inEnvironment(creds.environment) }), base: env.CLOUD_BOAT_SNAPSHOT, provider: "cloud" };
  }
  const apiKey = await teamBoatKey(env, orgId).catch((e) => Promise.reject(e instanceof BoatAuthError ? new RunError(e.message) : e));
  if (!apiKey) throw new RunError("Connect Boat first (Settings).");
  const org = (await getSecret(env, orgId, "BOAT_ORG")) || undefined;
  const base = await teamBase(env, orgId);
  return { driver: boatSnapshotDriver({ apiKey, org, fetch: await teamBoatFetch(env, orgId) }), base: base?.from, baseId: base?.id, provider: "teams" };
}

/** The org's base snapshot and provider now, for staleness (no Boat call). Null when the org has none. */
export async function currentBase(env: RuntimeEnv, orgId: string): Promise<{ snapshot: string; from: string; provider: Provider } | null> {
  const base = await teamBase(env, orgId, { tolerant: true });
  return base ? { snapshot: base.id, from: base.from, provider: "teams" } : null;
}

// ---------------------------------------------------------------- starting and stopping
export interface StartOpts {
  kind: RunKind;
  /** `owner`, `dork:<id>` (an agent, through its machine_* tools), or `auto` (the refresh of a drifted build). */
  by: string;
  /** Agent trials run the session's draft when it has one. */
  draftOf?: string;
  /** The session the run belongs to; an agent's own runs default to its session. */
  dorkId?: string | null;
}

const getRun = (env: RuntimeEnv, id: string) => env.DB.prepare("select * from build_runs where id = ?").bind(id).first<RunRow>();

export const sendRun = (env: RuntimeEnv, runId: string, delaySeconds = 0) => env.RUNTIME_JOBS.send({ buildRun: runId } satisfies BuildMessage, delaySeconds ? { delaySeconds } : undefined);

/** Queues a run. `conflict` while this build has a run in progress. */
export async function startRun(env: RuntimeEnv, orgId: string, buildId: string, o: StartOpts) {
  const base = await currentBase(env, orgId);
  if (!base) refuse("not_configured", NO_BASE);
  if (base!.provider === "teams" && !(await boatConnected(env, orgId))) refuse("not_configured", "Connect Boat first (Settings).");
  const dorkId = o.dorkId ?? (o.by.startsWith("dork:") ? o.by.slice("dork:".length) : null);
  const b = await ownBuild(env, orgId, buildId);
  const vars = await varsOf(env, buildId);
  let spec: BuildSpec = specOf(b, vars);
  let draftVars: DraftVar[] | undefined;
  if (o.by.startsWith("dork:")) {
    const since = Date.now() - DAY;
    if (o.kind === "trial") {
      const n = (await env.DB.prepare("select count(*) as n from build_runs where started_by = ? and kind = 'trial' and created_at > ?").bind(o.by, since).first<{ n: number }>())?.n ?? 0;
      if (n >= AGENT_TRIALS_PER_DAY) refuse("limit", `You used ${AGENT_TRIALS_PER_DAY} trial runs today. Ask the owner to run more.`);
      const draft = o.draftOf ? await draftView(env, b, o.draftOf) : null;
      if (draft && draft.status === "editing") {
        spec = draft.spec;
        draftVars = draft.vars;
      }
    } else {
      // decision 7: an agent may only (re)build the spec an owner or admin approved, never its draft.
      if (b.approvedHash !== b.specHash) refuse("forbidden", "The build's current spec was not approved by the owner.");
      const n =
        (await env.DB.prepare("select count(*) as n from build_runs where build_id = ? and kind = 'image' and started_by like 'dork:%' and created_at > ?").bind(buildId, since).first<{ n: number }>())
          ?.n ?? 0;
      if (n >= AGENT_IMAGES_PER_DAY) refuse("limit", `Agents started ${AGENT_IMAGES_PER_DAY} image builds of this machine today. Ask the owner.`);
    }
  }
  if (o.kind === "image") {
    if (isProposal(b)) refuse("forbidden", "This build was proposed by an agent and is not approved yet: review its draft first.");
    const missing = vars.filter((v) => v.buildTime && !v.valueEnc).map((v) => v.name);
    if (missing.length) refuse("not_configured", `Fill in ${missing.join(", ")} first: the setup script needs ${missing.length === 1 ? "it" : "them"}.`);
  }
  const id = crypto.randomUUID();
  const now = Date.now();
  // One run per build at a time: inserted only if none is queued or running.
  const { meta } = await env.DB.prepare(
    `insert into build_runs (id, org_id, build_id, dork_id, kind, spec, spec_hash, started_by, provider, status, attempt, log, log_bytes, beat_at, created_at)
     select ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 1, '', 0, ?, ? where not exists (select 1 from build_runs where build_id = ? and status in ('queued', 'running'))`,
  )
    .bind(id, orgId, buildId, dorkId, o.kind, JSON.stringify(draftVars ? { ...spec, draftVars } : spec), await hashSpec(spec), o.by, base!.provider, now, now, buildId)
    .run();
  if (meta.changes !== 1) refuse("conflict", "This build is already running. Wait for it, or cancel it.");
  await sendRun(env, id);
  await announceRun(env, id);
  return runViewOf((await getRun(env, id))!);
}

const REFRESH_BATCH = 10;

/**
 * The minute cron: drifted builds whose owner left the refresh on, with an approved spec and no run in progress, start an image run
 * (`started_by` "auto") once merges have settled (refreshDue, buildDrift.ts). A healthy build has no other limit, so a merge later the
 * same day rebuilds again. A refusal (Boat disconnected, a value missing) or a failed or cancelled automatic run counts a failure
 * (refreshFailed): the next try waits an hour, three times, then a day. A successful image run clears the count.
 */
export async function refreshDriftedBuilds(env: RuntimeEnv, now = Date.now()): Promise<number> {
  const { results } = await env.DB.prepare(
    `select id, org_id, drift_at, refresh_at, refresh_failures from builds
       where drift is not null and auto_refresh = 1 and image is not null and approved_hash = spec_hash
         and not exists (select 1 from build_runs r where r.build_id = builds.id and r.status in ('queued', 'running'))`,
  ).all<{ id: string; org_id: string; drift_at: number | null; refresh_at: number | null; refresh_failures: number | null }>();
  const due = results.filter((b) => refreshDue({ driftAt: b.drift_at, refreshAt: b.refresh_at, failures: b.refresh_failures ?? 0, running: false }, now));
  let started = 0;
  for (const b of due.slice(0, REFRESH_BATCH)) {
    // Claims this try: a second cron tick that read the same row finds refresh_at moved and skips it.
    const { meta } = await env.DB.prepare("update builds set refresh_at = ? where id = ? and refresh_at is ?").bind(now, b.id, b.refresh_at).run();
    if (meta.changes !== 1) continue;
    try {
      await startRun(env, b.org_id, b.id, { kind: "image", by: "auto" });
      started++;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // Another run started meanwhile (an owner's Rebuild): not a failure, and the cron looks again once it ends.
      if (e instanceof BuildError && e.code === "conflict") continue;
      console.error(`builds: refresh of ${b.id.slice(0, 8)} not started: ${message.slice(0, 200)}`);
      await refreshFailed(env, b.id, `The automatic rebuild could not start: ${message}`);
    }
  }
  return started;
}

/** An automatic rebuild that could not start, failed or was cancelled: counted, so the cron backs off (retryDelay, buildDrift.ts). */
async function refreshFailed(env: RuntimeEnv, buildId: string, why: string) {
  await env.DB.prepare("update builds set refresh_failures = refresh_failures + 1, refresh_error = ?, refresh_at = ? where id = ?").bind(why.slice(0, 500), Date.now(), buildId).run();
}

/** Stops a queued or running run: its next message (sent now) kills the setup and deletes the sandbox. */
export async function cancelRun(env: RuntimeEnv, orgId: string, buildId: string, runId: string) {
  const r = await getRun(env, runId);
  if (!r || r.build_id !== buildId || r.org_id !== orgId) refuse("not_found", "This run no longer exists.");
  const { meta } = await env.DB.prepare("update build_runs set status = 'cancelled', error = 'Cancelled.', finished_at = ? where id = ? and status in ('queued', 'running')")
    .bind(Date.now(), runId)
    .run();
  if (meta.changes === 1) {
    // Cancelling an automatic rebuild holds the next one back like a failure, so it doesn't start again a minute later.
    if (r && isAuto(r)) await refreshFailed(env, buildId, "The automatic rebuild was cancelled.");
    await sendRun(env, runId);
    await announceRun(env, runId);
  }
}

const isAuto = (r: RunRow) => r.kind === "image" && r.started_by === "auto";

/** The stored (redacted) log from a byte offset, for the UI and the agent's machine_logs. */
export async function runLog(env: RuntimeEnv, orgId: string, buildId: string, runId: string, after = 0) {
  const r = await getRun(env, runId);
  if (!r || r.build_id !== buildId || r.org_id !== orgId) return refuse("not_found", "This run no longer exists.");
  return { text: logFrom(r.log, r.log_bytes, after), next: r.log_bytes, done: r.status !== "queued" && r.status !== "running", run: runViewOf(r) };
}

/** The agent's way in (machine_run): its own session's build only. */
export async function startRunForDork(env: RuntimeEnv, s: { id: string; org_id: string }, kind: RunKind) {
  const b = (await dorkBuild(env, s)) ?? refuse("not_configured", "This worker runs on the base machine, not on a build. Propose one with machine_draft first.");
  return startRun(env, s.org_id, b.id, { kind, by: `dork:${s.id}`, draftOf: s.id });
}

// ---------------------------------------------------------------- the job
const sha256 = async (s: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))), (b) => b.toString(16).padStart(2, "0")).join("");
const runLabel = (orgId: string, buildId: string) => sha256(`build-run\n${orgId}\n${buildId}`);
const active = (r: RunRow) => r.status === "queued" || r.status === "running";

interface Ctx {
  env: RuntimeEnv;
  run: RunRow;
  build: BuildRow;
  boat: Boat;
  spec: BuildSpec & { draftVars?: DraftVar[] };
  startedAt: number;
}

/** Moves the run on (`patch` columns), or throws Superseded when it was cancelled or failed meanwhile. */
async function progress(c: Ctx, patch: Record<string, unknown>) {
  const keys = Object.keys(patch);
  const { meta } = await c.env.DB.prepare(`update build_runs set ${[...keys.map((k) => `${k} = ?`), "beat_at = ?"].join(", ")} where id = ? and status = 'running' and attempt = ?`)
    .bind(...keys.map((k) => patch[k] as string | number | null), Date.now(), c.run.id, c.run.attempt)
    .run();
  if (meta.changes !== 1) throw new Superseded();
  Object.assign(c.run, patch);
}

const elapsed = (c: Ctx) => Date.now() - c.startedAt;

/** One message of a run. Throws only for the Queue to retry a transient failure; everything else is recorded on the run. */
/**
 * Shows a run's state in the chat of the session it belongs to (a `build_run` card, updated in place: the client keeps one card per
 * run id), as apps/server's announce does. Nothing for an owner's own run (no session).
 */
export async function announceRun(env: RuntimeEnv, runId: string) {
  const r = await getRun(env, runId);
  if (!r?.dork_id) return;
  const b = await env.DB.prepare("select name from builds where id = ?").bind(r.build_id).first<{ name: string }>();
  const run = {
    id: r.id,
    buildId: r.build_id,
    buildName: b?.name ?? "",
    kind: r.kind,
    status: r.status,
    step: r.step ?? null,
    error: r.error ?? null,
    createdAt: r.created_at,
    startedAt: r.started_at ?? null,
    finishedAt: r.finished_at ?? null,
  };
  await sessionCard(env, r.dork_id, [{ type: "build_run", run }], `run|${JSON.stringify(run)}`);
}

/** One message of a run's chain; whatever it changed shows in the run's chat card. */
export async function runBuildMessage(env: RuntimeEnv, runId: string, lastAttempt: boolean) {
  try {
    await stepRun(env, runId, lastAttempt);
  } finally {
    await announceRun(env, runId).catch(() => {});
  }
}

async function stepRun(env: RuntimeEnv, runId: string, lastAttempt: boolean) {
  const run = await getRun(env, runId);
  if (!run) return;
  if (!active(run)) {
    if (run.sandbox_id) await cleanUp(env, run);
    return;
  }
  const build = await getBuild(env, run.org_id, run.build_id);
  if (!build) {
    await env.DB.prepare("update build_runs set status = 'cancelled', error = 'The build was deleted.', finished_at = ? where id = ? and status in ('queued', 'running')")
      .bind(Date.now(), runId)
      .run();
    if (run.sandbox_id) await cleanUp(env, run);
    return;
  }
  if (run.status === "queued") {
    // One run at a time per org (Boat's start limits are per account): wait for the other one.
    const other = await env.DB.prepare("select id from build_runs where org_id = ? and status = 'running' and id != ?").bind(run.org_id, runId).first();
    if (other) {
      await env.DB.prepare("update build_runs set beat_at = ? where id = ?").bind(Date.now(), runId).run();
      return sendRun(env, runId, 10);
    }
    const now = Date.now();
    const { meta } = await env.DB.prepare("update build_runs set status = 'running', step = 'prepare', started_at = ?, beat_at = ?, error = null where id = ? and status = 'queued'")
      .bind(now, now, runId)
      .run();
    if (meta.changes !== 1) return;
    Object.assign(run, { status: "running", step: "prepare", started_at: now });
  }
  let c: Ctx | undefined;
  try {
    c = { env, run, build, boat: await buildBoat(env, run.org_id, run.provider as Provider), spec: JSON.parse(run.spec), startedAt: Date.now() };
    await steps(c);
  } catch (e) {
    if (e instanceof Superseded) {
      const now = await getRun(env, runId);
      if (now && !active(now) && now.sandbox_id) await cleanUp(env, now);
      return;
    }
    if (e instanceof Handover) return sendRun(env, runId, e.delaySeconds);
    if (!(e instanceof RunError) && !lastAttempt) {
      await env.DB.prepare("update build_runs set beat_at = ? where id = ?").bind(Date.now(), runId).run();
      throw e;
    }
    const message = e instanceof RunError ? e.message : boatBuildFailureMessage(e);
    console.error(`build run ${run.kind} ${runId.slice(0, 8)} failed: ${message.split("\n")[0].slice(0, 200)}`);
    const { meta } = await env.DB.prepare("update build_runs set status = 'failed', error = ?, finished_at = ? where id = ? and status = 'running' and attempt = ?")
      .bind(message, Date.now(), runId, run.attempt)
      .run();
    if (meta.changes === 1 && isAuto(run)) await refreshFailed(env, run.build_id, `The automatic rebuild failed: ${message}`);
    const now = await getRun(env, runId);
    if (now?.sandbox_id) await cleanUp(env, now);
  }
}

async function steps(c: Ctx) {
  const { env, run, build, boat } = c;
  const driver = boat.driver;
  if (run.step === "prepare") {
    const label = await runLabel(run.org_id, build.id);
    for (const b of await driver.listBuildSandboxes(label, "dorks-run")) await driver.deleteSandbox(b.id);
    await progress(c, { step: "create" });
  }
  if (run.step === "create") {
    if (!boat.base) throw new RunError(boat.provider === "cloud" ? "Cloud sandboxes are not configured on this server (CLOUD_BOAT_SNAPSHOT)." : NO_BASE);
    if (boat.provider === "cloud") {
      const g = await grantSandbox(env, run.org_id);
      if (!g.ok) throw new RunError(g.message);
    }
    const { id } = await driver.createBuildSandbox({
      name: `dorks-build-${build.name}`.slice(0, 120),
      label: await runLabel(run.org_id, build.id),
      labelKey: "dorks-run",
      key: `dorks-run-${run.id}-${run.attempt}`,
      from: boat.base,
      type: c.spec.machineType,
    });
    await progress(c, { step: "start", sandbox_id: id });
  }
  const sandbox = run.sandbox_id!;
  if (run.step === "start") {
    await driver.waitReady(sandbox);
    await progress(c, { step: c.spec.repos.length ? "clone" : "setup" });
  }
  const { env: setupEnv, redact, tokens } = await runInputs(c);
  if (run.step === "clone") {
    await driver.writeFile(sandbox, `${TMP}/cred`, CRED_HELPER, "utf8");
    try {
      for (const repo of c.spec.repos) {
        await driver.writeFile(sandbox, `${TMP}/gh`, tokens.get(repo.repo.toLowerCase())!, "utf8");
        const res = await driver.run(sandbox, cloneCommand(repo), 600);
        if (res.exitCode !== 0) throw new RunError(`Could not clone ${repo.repo}${res.timedOut ? " (it took more than 10 minutes)" : ""}. ${redact(tail(res.stderr || res.stdout, 3))}`.trim());
      }
    } finally {
      await driver.run(sandbox, `rm -rf ${TMP}/gh ${TMP}/cred`, 60).catch(() => {});
    }
    await progress(c, { step: "setup" });
  }
  if (run.step === "setup") {
    if (run.process_id === null) {
      const { files, script } = setupFiles(c.spec, setupEnv);
      for (const [path, content] of files) await driver.writeFile(sandbox, path, content, "utf8");
      const started = await driver.runDetached(sandbox, `bash ${script}`);
      await progress(c, { process_id: started.processId, command_id: started.commandId ?? null });
    }
    const exitCode = await follow(c, redact);
    await progress(c, { exit_code: exitCode });
    if (exitCode !== 0) {
      const now = await getRun(env, run.id);
      throw new RunError(`The setup failed (exit ${exitCode ?? "unknown"}).\n${tail(now?.log ?? "")}`.trim());
    }
    if (run.kind === "trial")
      return finish(c, () => [
        env.DB.prepare("update build_runs set status = 'succeeded', step = null, finished_at = ? where id = ? and status = 'running' and attempt = ?").bind(Date.now(), run.id, run.attempt),
      ]);
    await progress(c, { step: "scan" });
  }
  if (run.step === "scan") {
    // Boat keeps every command's output in ~/.ascii/processes (the setup's included, which may print a secret it was given): it is
    // removed before the scan, so the scan checks what will be saved, and again after it (the scan's own).
    if (run.scan_pid === null) await driver.run(sandbox, "rm -f ~/.ascii/processes/*", 60);
    await scanForSecrets(c, [...tokens.values()]);
    // Boat keeps every command's output in ~/.ascii/processes: the build's own commands are not part of the machine.
    await driver.run(sandbox, `rm -rf ${TMP}; rm -f ~/.ascii/processes/*`, 60).catch(() => {});
    // root's npm cache (the agent CLIs' `sudo npm install -g`, 700 MB) is of no use to a worker, and every new box downloads it first.
    await driver.run(sandbox, "sudo -n rm -rf /root/.npm/_cacache", 60).catch(() => {});
    await progress(c, { step: "save" });
  }
  if (run.step === "save") {
    const image = await imageName(run.org_id, build.id);
    if (!run.save_started) {
      await driver.saveSnapshot(sandbox, image);
      await progress(c, { save_started: 1 });
    }
    for (;;) {
      const info = await driver.getSnapshot(image);
      if (info?.sourceSandboxId === sandbox) {
        if (info.status === "ready") break;
        if (info.status === "failed") throw new RunError(`Boat could not save the image: ${(info.error ?? "no reason given").slice(0, 200)}`);
      }
      if (Date.now() - (run.started_at ?? Date.now()) > SETUP_CAP_MS + SAVE_CAP_MS) throw new RunError("Boat took too long to save the image. Check Boat, then build again.");
      if (elapsed(c) > HANDOVER_MS * 3) throw new Handover(5);
      await new Promise((r) => setTimeout(r, SAVE_POLL_MS));
    }
    await progress(c, { step: "finish" });
    const varsAt = await digestVars(env, run.org_id, build.id, await buildVarValues(env, run.org_id, build.id, true));
    await finish(c, () => {
      const now = Date.now();
      return [
        env.DB.prepare(
          "update builds set image = ?, image_hash = ?, image_base = ?, image_vars = ?, image_at = ?, image_provider = ? where id = ? and exists (select 1 from build_runs where id = ? and status = 'running' and attempt = ?)",
        ).bind(image, run.spec_hash, boat.baseId ?? boat.base ?? "", varsAt, now, boat.provider, build.id, run.id, run.attempt),
        // Merges before this run started are in its clones (buildDrift.ts): the image is no longer behind them.
        env.DB.prepare("update builds set drift = null, drift_at = null where id = ? and drift_at <= ? and exists (select 1 from build_runs where id = ? and status = 'running' and attempt = ?)").bind(
          build.id,
          run.started_at ?? 0,
          run.id,
          run.attempt,
        ),
        // A good image ends any failure backoff (refreshDriftedBuilds).
        env.DB.prepare("update builds set refresh_failures = 0, refresh_error = null where id = ? and exists (select 1 from build_runs where id = ? and status = 'running' and attempt = ?)").bind(
          build.id,
          run.id,
          run.attempt,
        ),
        env.DB.prepare("update build_runs set status = 'succeeded', step = null, finished_at = ? where id = ? and status = 'running' and attempt = ?").bind(now, run.id, run.attempt),
      ];
    });
    // Deleted meanwhile: the image must not be left behind.
    if (!(await getBuild(env, run.org_id, build.id))) await forgetLater(env, run.org_id, image, boat.provider);
    console.log(`build run image ${run.id.slice(0, 8)}: saved ${image}`);
  }
}

/** Applies the run's success (one batch, guarded by the run still being this attempt's), then deletes the sandbox. */
async function finish(c: Ctx, stmts: () => D1PreparedStatement[]) {
  const res = await c.env.DB.batch(stmts());
  if (res[res.length - 1].meta.changes !== 1) throw new Superseded();
  await cleanUp(c.env, (await getRun(c.env, c.run.id))!, c.boat);
}

/** What the run's steps need: the setup's environment, the redaction of every secret, and a GitHub token per repo. */
async function runInputs(c: Ctx) {
  const { env, run, build, spec } = c;
  const tokens = new Map<string, string>();
  if (run.step === "clone")
    for (const repo of spec.repos) {
      try {
        tokens.set(repo.repo.toLowerCase(), (await mintInstallationToken(env as GithubAppEnv, run.org_id, repo.repo)).token);
      } catch (e) {
        throw new RunError(`The Dorks GitHub App cannot reach ${repo.repo}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300));
      }
    }
  const approved = run.kind === "image" && build.approvedHash === run.spec_hash;
  const values = { ...(await buildVarValues(env, run.org_id, build.id, true)) };
  const secrets = new Set((await varsOf(env, build.id)).filter((v) => v.secret).map((v) => v.name));
  for (const v of spec.draftVars ?? []) {
    if (v.remove || v.secret) delete values[v.name];
    else if (v.value !== undefined) values[v.name] = v.value;
    if (v.secret) secrets.add(v.name);
  }
  const setupEnv = Object.fromEntries(Object.entries(values).filter(([k]) => spec.buildTimeVars.includes(k) && (approved || !secrets.has(k))));
  const redact = redactor([...(await secretValues(env, run.org_id, build.id)), ...tokens.values()]);
  return { env: setupEnv, redact, tokens };
}

/** Streams the setup's output into the run's log until it exits; hands over to a fresh message rather than outlive the consumer. */
async function follow(c: Ctx, redact: (s: string) => string): Promise<number | null> {
  const { env, run, boat } = c;
  let pending = "";
  let flushedAt = Date.now();
  let chain: Promise<void> = Promise.resolve();
  let superseded = false;
  const write = (force: boolean) => {
    if (!pending) return;
    const cut = force || pending.length > 64 * 1024 ? pending.length : pending.lastIndexOf("\n") + 1;
    if (!cut) return;
    const chunk = redact(pending.slice(0, cut));
    pending = pending.slice(cut);
    flushedAt = Date.now();
    chain = chain.then(async () => {
      const r = await env.DB.prepare("select log from build_runs where id = ?").bind(run.id).first<{ log: string }>();
      const { meta } = await env.DB.prepare("update build_runs set log = ?, log_bytes = log_bytes + ?, beat_at = ? where id = ? and status = 'running' and attempt = ?")
        .bind(appendLog(r?.log ?? "", chunk), byteLength(chunk), Date.now(), run.id, run.attempt)
        .run();
      if (meta.changes !== 1) superseded = true;
    });
  };
  for (;;) {
    if (Date.now() - (run.started_at ?? Date.now()) > SETUP_CAP_MS) throw new RunError(`The setup did not finish in ${SETUP_CAP_MS / 60_000} minutes, so it was stopped.`);
    if (elapsed(c) > HANDOVER_MS) throw new Handover(0);
    // The driver's Effect form, so a cancel noticed by a flush interrupts the open stream (which ends only every 10 minutes).
    const fiber = Effect.runFork(
      boat.driver.effect!.attach(run.sandbox_id!, run.process_id!, { stdout: run.out_offset, stderr: run.err_offset }, (_s, data) => {
        pending += data;
        if (Date.now() - flushedAt >= FLUSH_MS) write(false);
      }),
    );
    // Flushed as output comes and on a timer, so a quiet setup's last lines show while it runs, and a cancel is noticed.
    const timer = setInterval(() => {
      write(false);
      chain = chain.then(async () => {
        const r = await env.DB.prepare("select status, attempt from build_runs where id = ?").bind(run.id).first<{ status: string; attempt: number }>();
        if (!r || r.status !== "running" || r.attempt !== run.attempt) superseded = true;
        if (superseded) Effect.runFork(Fiber.interrupt(fiber));
      });
    }, FLUSH_MS);
    let res: Awaited<ReturnType<SnapshotDriver["attach"]>>;
    try {
      res = await Effect.runPromise(Fiber.join(fiber));
    } catch (e) {
      if (superseded) throw new Superseded();
      throw e;
    } finally {
      clearInterval(timer);
    }
    write(res.t === "exit");
    await chain;
    if (superseded) throw new Superseded();
    await progress(c, { out_offset: res.offsets.stdout, err_offset: res.offsets.stderr });
    if (res.t === "exit") return res.exitCode;
  }
}

/**
 * Fails the run if a secret value (or a GitHub token) is on the machine's disk. A detached command (a grep over a lazily loaded disk
 * takes minutes), followed across messages like the setup; its output is a few file names, read again from the start each time.
 */
async function scanForSecrets(c: Ctx, tokens: string[]) {
  const { driver } = c.boat;
  const sandbox = c.run.sandbox_id!;
  if (c.run.scan_pid === null) {
    const values = [...(await secretValues(c.env, c.run.org_id, c.build.id)), ...tokens].filter((v) => v.length >= 4 && !v.includes("\n"));
    if (!values.length) return;
    await driver.writeFile(sandbox, "/tmp/dorks-scan", values.join("\n") + "\n", "utf8");
    const started = await driver.runDetached(sandbox, SCAN_COMMAND);
    await progress(c, { scan_pid: started.processId, scan_at: Date.now() });
  }
  let scan: { exitCode: number | null; stdout: string } | undefined;
  while (!scan) {
    if (Date.now() - (c.run.scan_at ?? Date.now()) > SCAN_CAP_MS) {
      await driver.killCommand(sandbox, c.run.scan_pid!).catch(() => {});
      throw new RunError("The secret check took more than 20 minutes, so the image was not saved. Retry the build.");
    }
    if (elapsed(c) > HANDOVER_MS) throw new Handover(0);
    let stdout = "";
    const res = await driver.attach(sandbox, c.run.scan_pid!, { stdout: 0, stderr: 0 }, (s, data) => {
      if (s === "stdout") stdout = (stdout + data).slice(-64 * 1024);
    });
    await progress(c, {}); // still this run's (a cancel stops here)
    if (res.t === "exit") scan = { exitCode: res.exitCode, stdout };
  }
  const hits = scan.stdout.trim();
  if (hits)
    throw new RunError(
      `A secret value was found on the machine, so it was not saved: ${hits.split("\n").join(", ")}. Make the setup keep secrets out of files (pass them in the environment), then build again.`,
    );
  if (scan.exitCode !== 0 && !scan.stdout) throw new RunError("The secret check could not run. Retry the build.");
}

/**
 * Lists the files under the scanned roots that contain a value from /tmp/dorks-scan (at most 5), then deletes the list. A mount point
 * below a root that shows another place (its mountinfo root differs from its path) is pruned: Boat's lazy disk mounts the
 * whole disk again under /var/lib/ascii-lazy (binds of /home/user, /usr, /etc, /root and FUSE views that fetch lazily), and a
 * `grep -r` there read /home three times and all of /usr twice, which made the check take minutes. Those views add no file of their own.
 */
const SCAN_COMMAND = [
  "chmod 600 /tmp/dorks-scan",
  'roots="/home /root /etc /usr/local /opt /var/lib"',
  "set --",
  'while read -r _ _ _ root mnt _; do [ "$root" = "$mnt" ] && continue; for r in $roots; do case "$mnt" in "$r"/*) set -- "$@" -path "$mnt" -prune -o;; esac; done; done < /proc/self/mountinfo',
  'hits=$(sudo find $roots "$@" -type f -print0 2>/dev/null | sudo xargs -0r grep -lsIF -f /tmp/dorks-scan 2>/dev/null | head -5)',
  "rm -f /tmp/dorks-scan",
  "printf '%s' \"$hits\"",
].join("; ");

/** Kills the setup (if it may still run) and deletes the run's sandbox. Boat's 2 h lifetime is the safety net if this fails. */
async function cleanUp(env: RuntimeEnv, r: RunRow, boat?: Boat) {
  if (!r.sandbox_id) return;
  try {
    const b = boat ?? (await buildBoat(env, r.org_id, r.provider as Provider));
    if (r.process_id !== null && r.exit_code === null) await b.driver.killCommand(r.sandbox_id, r.process_id).catch(() => {});
    await b.driver.deleteSandbox(r.sandbox_id);
    await env.DB.prepare("update build_runs set sandbox_id = null where id = ? and sandbox_id = ?").bind(r.id, r.sandbox_id).run();
    console.log(`build run ${r.id.slice(0, 8)}: sandbox ${r.sandbox_id} deleted`);
  } catch (e) {
    console.error(`build run ${r.id.slice(0, 8)}: could not delete sandbox ${r.sandbox_id}; the cron retries`, e instanceof Error ? e.message.slice(0, 200) : e);
  }
}

// ---------------------------------------------------------------- deleted builds' images, and the cron
async function forgetLater(env: RuntimeEnv, orgId: string, image: string, provider: string) {
  await env.DB.prepare("insert or replace into build_forgets (image, org_id, provider, created_at, sent_at) values (?, ?, ?, ?, ?)").bind(image, orgId, provider, Date.now(), Date.now()).run();
  await env.RUNTIME_JOBS.send({ buildForget: image } satisfies BuildMessage);
}

/** Sends the forget jobs of these images now (build deletion); the cron sends any whose send was lost. */
export async function sendForgets(env: RuntimeEnv, images: string[]) {
  if (!images.length) return;
  await env.RUNTIME_JOBS.sendBatch(images.map((image) => ({ body: { buildForget: image } satisfies BuildMessage })));
  await env.DB.batch(images.map((i) => env.DB.prepare("update build_forgets set sent_at = ? where image = ?").bind(Date.now(), i)));
}

/** `{buildForget}`: a deleted build's saved snapshot. A missing one is done (Boat answers 404); a failure is retried by the Queue. */
export async function forgetImage(env: RuntimeEnv, image: string) {
  const row = await env.DB.prepare("select org_id, provider from build_forgets where image = ?").bind(image).first<{ org_id: string; provider: string }>();
  if (!row) return;
  // Built again since (a build re-created under the same name never happens: names carry the build id), so only this row's image.
  const boat = await buildBoat(env, row.org_id, row.provider as Provider);
  await boat.driver.deleteSnapshot(image);
  await env.DB.prepare("delete from build_forgets where image = ?").bind(image).run();
  console.log(`build image ${image} deleted`);
}

/** The minute cron: runs whose messages went quiet (a lost send, a consumer that died) and unsent forgets are sent again. */
export async function resendBuildJobs(env: RuntimeEnv, now = Date.now()) {
  const { results } = await env.DB.prepare("select id from build_runs where (status in ('queued', 'running') or sandbox_id is not null) and coalesce(beat_at, created_at) < ? limit 50")
    .bind(now - QUIET_MS)
    .all<{ id: string }>();
  for (const r of results) {
    await env.DB.prepare("update build_runs set beat_at = ? where id = ?").bind(now, r.id).run();
    await sendRun(env, r.id);
  }
  const forgets = await env.DB.prepare("select image from build_forgets where sent_at is null or sent_at < ? limit 50")
    .bind(now - QUIET_MS)
    .all<{ image: string }>();
  await sendForgets(
    env,
    forgets.results.map((f) => f.image),
  ).catch((e) => console.error("build forgets: send failed", e instanceof Error ? e.message : e));
  return results.length + forgets.results.length;
}

export const isBuildError = (e: unknown): e is BuildError => e instanceof BuildError;
