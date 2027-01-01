// Box jobs, run by the Queue consumer (docs/org-runtime.md, "Box jobs"): Boat calls through core's driver (lib/boat.ts), which can
// take minutes of polling, so they run here (15 minutes of wall time) rather than in a request (30 s of waitUntil). Every Boat call
// in the driver is idempotent; a job whose session moved on (`gen` behind the session's op_gen) is skipped, and a box created for
// a superseded operation is deleted rather than leaked.
import { deleteSessionFiles } from "./files";
import { releaseSessionSharedFiles } from "./sharedFiles";
import { deleteSessionArtifacts } from "./brainArtifacts";
import { clearOtherPreviews, deleteSessionPreviews } from "./previews";
import { deleteSessionHeldEvents } from "./heldEvents";
import { deleteSessionShips } from "./ships";
import { deleteSessionRunWaits } from "./runWaits";
import { deleteSessionWaits } from "./waits";
import { creditCredentials, CreditError, hasCloudCredit } from "../cloud-credit/accounts";
import { realtimeFromEnv } from "../realtime/index.ts";
import { inEnvironment } from "./boatEnv";
import { boatBox, bridgeSecret, isBoxNotFound, type BoatOptions, type BoxProvider } from "./core";
import { DEFAULT_BASE_URL } from "@dorks/core/boatHttp";
import { boxEnv } from "./boxEnv";
import { workerBridge } from "./bridgeAsset";
import { macBox, MacOffline } from "./macBox";
import { clearMacStage, macBoxFor, MacRefused } from "./macRuntime";
import { isNerdBoxId, isNerdContainerSession, nerdContainerBox } from "./nerdContainerRef";
import { startFailed } from "./startFailure";
import { releaseSessionSimulators } from "./simulators";
import type { RuntimeEnv } from "./env";
import { sessionHasNoBridge } from "./chatCards";
import { dispatch, getSession, publishChange, sendCommands, type BoxJob, type JobKind } from "./lifecycle";
import { brainOf } from "./brainRef";
import { deleteSessionInputs } from "./inputs";
import { deleteSessionLocal } from "./local";
import { deleteSessionSelfChanges } from "./selfConfig";
import { deleteSessionVaultRequests } from "./vault";
import { deleteSessionSubscriptions } from "./github";
import { deleteSessionComments } from "./comments";
import { fireTimer } from "./timers";
import { getSecret } from "./secrets";
import { NO_BASE, teamBase } from "./baseSnapshot";
import { BoatAuthError, teamBoatFetch, teamBoatKey } from "./boatAuth";
import { forgetImage, runBuildMessage, type BuildMessage } from "./buildRuns";
import { dropBranch, ensureBranch } from "../prodlike/store";
import { dropCandidateVerificationBranches } from "../prodlike/candidateVerification";
import { runBuild as runProdlikeBuild, type ProdlikeMessage } from "../prodlike/setup";
import { deleteSessionMessages } from "./messageSearch";
import { abandonResize, machineSpan, noteSize, performResize, shrinkOnWake } from "./resize";

/** What the runtime's Queue carries: a box job, or a build run's next step and a deleted build's image (src/runtime/buildRuns.ts). */
export type RuntimeMessage = BoxJob | BuildMessage | ProdlikeMessage;

type JobRow = { id: string; session_id: string; kind: JobKind; gen: number; box_id: string | null; done_at: number | null };

/** A failure the session should show (no Boat key, no snapshot): it fails the operation now instead of retrying. */
export class JobRefused extends Error {}

/**
 * The org's sandbox provider for a create, replace or resume: the org's own Boat account (Boat's sign-in BOAT_OAUTH,
 * or a pasted BOAT_API_KEY: src/runtime/boatAuth.ts; and BOAT_ORG), from the base snapshot (src/runtime/baseSnapshot.ts: Dorks' published one, or
 * the team's BOAT_SNAPSHOT). (Dorks Cloud ran sandboxes on Dorks' Boat account
 * through src/cloud-credit; it is retired, and that module only cleans up what is left there.)
 */
export async function boxFor(env: RuntimeEnv, orgId: string, sessionId?: string): Promise<{ box: BoxProvider; snapshot: string; provider: Provider }> {
  const where = sessionId
    ? await env.DB.prepare("select mode, provider, location, mac_id from runtime_sessions where id = ?")
        .bind(sessionId)
        .first<{ mode: string | null; provider: string | null; location: string | null; mac_id: string | null }>()
    : null;
  // A local session runs on its starter's Mac (src/runtime/macBox.ts), whatever the org's Boat.
  if (where?.location === "local") return { box: macBox(env, where.mac_id ?? undefined), snapshot: "", provider: "mac" };
  // A Mac worker runs on a Namespace macOS VM (src/runtime/macRuntime.ts): no Boat, no snapshot.
  if (where?.location === "mac") return { box: await macBoxFor(env, orgId, sessionId), snapshot: "", provider: "namespace" };
  // A cloud coordinator dork (`mode: "nerd"`) runs on Cloudflare Containers (src/runtime/nerdContainer.ts): no Boat, no snapshot.
  if (where && isNerdContainerSession(where)) return { box: nerdContainerBox(env, orgId), snapshot: "", provider: "container" };
  const base = await teamBase(env, orgId);
  if (!base) throw new JobRefused(NO_BASE);
  return { box: await boatFor(env, orgId), snapshot: base.from, provider: "teams" };
}

/**
 * Stored provider ids. "teams" identifies BYOB on either plan. "cloud" identifies retired Dorks Boat credit. "mac": a local session's box
 * on its starter's Mac. "namespace": a Mac worker's macOS VM on Namespace (src/runtime/macRuntime.ts). "container": a coordinator dork on
 * Cloudflare Containers (src/runtime/nerdContainer.ts).
 */
export type Provider = "teams" | "cloud" | "mac" | "namespace" | "container";

/** The provider a box id names, for a box recorded before box_provider was (or a job that only knows the id). */
export const providerOfBox = (boxId: string | null | undefined): Provider | undefined =>
  boxId?.startsWith("mac:") ? "mac" : boxId?.startsWith("ns:") ? "namespace" : isNerdBoxId(boxId) ? "container" : undefined;

/**
 * The Boat for an existing box (pause, delete), on the account that made it. A box made under Dorks Cloud lives on Dorks' account:
 * the org's scoped key while it still has cloud credit; once it left Cloud the sweep revoked that key (src/cloud-credit/sweep.ts),
 * so Dorks' account key (BOAT_API_KEY) does it. The org's own key for a Teams box; the same BYOB account for a box from before
 * box_provider was recorded.
 */
export async function boatForExisting(env: RuntimeEnv, orgId: string, made: Provider | undefined): Promise<BoxProvider> {
  if (made === "mac") return macBox(env);
  if (made === "namespace") return macBoxFor(env, orgId);
  if (made === "container") return nerdContainerBox(env, orgId);
  if (made !== "cloud" || (await hasCloudCredit(env, orgId))) return boatFor(env, orgId, made);
  if (!env.BOAT_API_KEY) throw new JobRefused("Cloud sandboxes are not configured on this relay");
  return boatBox({ apiKey: env.BOAT_API_KEY, scope: `dorks-cloud:${orgId}`, org: env.BOAT_ORG || undefined, bridge: workerBridge });
}

/**
 * The org's Boat with only what talking to it needs (the key), for pausing and deleting what exists: a team that removed its
 * snapshot or left Teams must still be able to have its sandboxes deleted. On Dorks Cloud: the org's cloud credit key.
 */
export async function boatFor(env: RuntimeEnv, orgId: string, provider?: Provider): Promise<BoxProvider> {
  return boatBox(await boatOptionsFor(env, orgId, provider));
}

/** The Boat options boatFor uses (the key, the org, the environment's fetch), for a raw call such as the stall probe (stall.ts). */
export async function boatOptionsFor(env: RuntimeEnv, orgId: string, provider?: Provider): Promise<BoatOptions> {
  // scope: labels a session's sandboxes so a retried create adopts its own box, never another org's
  const scope = `dorks-cloud:${orgId}`;
  if (provider === "cloud") {
    let creds: { apiKey: string; environment: string };
    try {
      creds = await creditCredentials(env, orgId);
    } catch (e) {
      if (e instanceof CreditError) throw new JobRefused(e.message);
      throw e;
    }
    return { apiKey: creds.apiKey, scope, org: env.BOAT_ORG || undefined, fetch: inEnvironment(creds.environment), bridge: workerBridge };
  }
  const apiKey = await teamBoatKey(env, orgId).catch((e) => Promise.reject(e instanceof BoatAuthError ? new JobRefused(e.message) : e));
  if (!apiKey) throw new JobRefused("The team has not connected Boat: an owner or admin connects it in Settings.");
  const org = (await getSecret(env, orgId, "BOAT_ORG")) || undefined;
  return { apiKey, scope, org, fetch: devSessionBoat(env, await teamBoatFetch(env, orgId)), bridge: workerBridge };
}

/** DEV=1 with DEV_SESSION_BOAT_URL: a team's session boxes go to that fake Boat instead (as debugging.ts reads one with BOAT_API_URL). */
function devSessionBoat(env: RuntimeEnv, base: typeof fetch | undefined): typeof fetch | undefined {
  const to = env.DEV === "1" ? env.DEV_SESSION_BOAT_URL?.replace(/\/$/, "") : undefined;
  if (!to) return base;
  const send = base ?? fetch;
  return (input, init) => send((typeof input === "string" ? input : input instanceof URL ? input.href : input.url).replace(DEFAULT_BASE_URL, to), init);
}

/** The jobs that bring a box up: one that fails leaves a worker that could not start (startFailure.ts). */
const STARTS = new Set<JobKind>(["create", "replace", "resume"]);

const finish = (env: RuntimeEnv, id: string, error: string | null = null) => env.DB.prepare("update runtime_jobs set done_at = ?, error = ? where id = ?").bind(Date.now(), error, id).run();

/** Runs one job. Throws to have the Queue retry it (a transient Boat failure); a refusal fails the session's operation instead. */
export async function runJob(env: RuntimeEnv, { jobId }: BoxJob, lastAttempt: boolean) {
  const job = await env.DB.prepare("select id, session_id, kind, gen, box_id, done_at from runtime_jobs where id = ?").bind(jobId).first<JobRow>();
  if (!job || job.done_at) return;
  const s = await getSession(env, job.session_id);
  if (!s) return finish(env, job.id, "session gone");
  if (env.DEV === "1" && job.kind === "replace" && devJobFaults.holdReplace) throw new Error("DEV fault: replace held");
  if (env.DEV === "1" && job.kind === "destroy" && devJobFaults.holdDestroy) throw new Error("DEV fault: destroy held");
  if (job.kind !== "destroy" && (s.deleting || s.op_gen !== job.gen)) {
    // A replacement held the only reference to the old box (the session's box_id was cleared when it was asked for), so a superseded
    // one deletes that box itself, whatever superseded it. A destroy that runs first deletes it too (destroy below); twice is harmless.
    if (job.kind === "replace" && job.box_id) {
      await (await boatForExisting(env, s.org_id, providerOfBox(job.box_id))).delete(job.box_id);
      console.log(`runtime ${job.session_id.slice(0, 8)}: replacement superseded; old box ${job.box_id} deleted`);
    }
    // A resize the session moved on from (a Stop, an archive, a delete): what superseded it decides about the box.
    if (job.kind === "resize") await abandonResize(env, job.session_id, job.box_id);
    return finish(env, job.id, "superseded");
  }
  try {
    await perform(env, job, s.org_id);
    await finish(env, job.id);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (job.kind === "destroy" || job.kind === "pause") {
      // Keep cleanup pending until the provider confirms it or a newer operation supersedes it.
      await env.DB.prepare("update runtime_jobs set error = ? where id = ?").bind(message.slice(0, 500), job.id).run();
      if (!lastAttempt) throw e;
      console.error(`runtime ${job.kind} ${job.session_id.slice(0, 8)} failed, the cron retries: ${message.slice(0, 200)}`);
      return;
    }
    // A Mac that is not connected is a refusal: the session says to open Dorks rather than retrying for minutes.
    // A Mac worker with no Namespace account or past its member's caps (MacRefused) is one too.
    if (!(e instanceof JobRefused) && !(e instanceof MacOffline) && !(e instanceof MacRefused) && !lastAttempt) throw e;
    console.error(`runtime job ${job.kind} ${job.session_id.slice(0, 8)} failed: ${message.slice(0, 200)}`);
    await finish(env, job.id, message.slice(0, 500));
    if (job.kind === "resize") await abandonResize(env, job.session_id, job.box_id);
    const failed = await dispatch(env, job.session_id, { t: "op_failed" }, { error: message.slice(0, 500) }, job.gen);
    // The box did not come up: a coordinator waiting on this worker's first turn is told why (startFailure.ts).
    if (failed?.state === "error" && STARTS.has(job.kind)) await startFailed(env, job.session_id, message.slice(0, 500), job.id);
  }
}

async function perform(env: RuntimeEnv, job: JobRow, orgId: string) {
  const id = job.session_id;
  // The provider of the session's existing box (the one that made it), whatever the org's plan is now.
  const session = await getSession(env, id);
  const made = (session as { box_provider?: Provider | null } | null)?.box_provider ?? undefined;
  if (job.kind === "destroy") return destroy(env, job, orgId, made);
  if (session?.provider === "pi") return piJob(env, job);
  if (job.kind === "pause") return pause(env, job, orgId, made);
  if (job.kind === "resize") return performResize(env, job);
  if (job.kind === "resume") return resume(env, job, orgId, made, session?.state !== "waking");
  const target = await boxFor(env, orgId, id);
  if (job.kind === "replace" && job.box_id) {
    const oldBox = made && made !== target.provider ? await boatForExisting(env, orgId, made) : target.box;
    await oldBox.delete(job.box_id);
  }
  return createBox(env, job, orgId, target);
}

/**
 * A pi dork's box jobs (src/runtime/brain.ts): there is no sandbox. Create and resume start its brain, which says `ready`; its box id
 * is `pi:<session>` so the machine treats it as a dork with a box to resume. Pause is immediate: a sleeping brain costs nothing.
 */
async function piJob(env: RuntimeEnv, job: JobRow) {
  const id = job.session_id;
  if (job.kind === "pause") {
    await dispatch(env, id, { t: "paused" }, {}, job.gen);
    return;
  }
  if (job.kind === "create" || job.kind === "replace")
    await env.DB.prepare("update runtime_sessions set box_id = ?, version = version + 1 where id = ? and op_gen = ? and deleting = 0 and box_id is null")
      .bind("pi:" + id, id, job.gen)
      .run();
  await brainOf(env, id).start(id);
}

async function createBox(env: RuntimeEnv, job: JobRow, orgId: string, { box, snapshot, provider }: Awaited<ReturnType<typeof boxFor>>) {
  const id = job.session_id;
  const onMac = provider === "mac";
  const onContainer = provider === "container";
  if (!env.BRIDGE_SECRET_KEY) throw new JobRefused("BRIDGE_SECRET_KEY is not set");
  // The bridge reaches s2 and this Worker itself (DORKS_TRANSPORT=s2): nothing dials a cloud org's box.
  let env_: Record<string, string>;
  try {
    env_ = boxEnv({ sessionId: id, bridgeSecret: await bridgeSecret(env.BRIDGE_SECRET_KEY, id), workerUrl: env.BETTER_AUTH_URL });
  } catch (e) {
    throw new JobRefused(e instanceof Error ? e.message : String(e));
  }
  // A Mac box has no image, build or database branch: it is the owner's own machine. A Namespace Mac and a coordinator
  // container have no Boat build image either; a coordinator has no repository so it needs no database branch.
  const image = onMac || provider === "namespace" || onContainer ? null : await buildImage(env, id, orgId, provider);
  // Prod-like testing (src/prodlike): the session's database branch is made while Boat makes the box, so it is ready by the
  // bridge's configure. No data source: nothing. A replacement keeps the session's branch (same name: adopted, not made again).
  const branching = onMac || onContainer ? Promise.resolve() : ensureBranch(env, orgId, id).catch((e) => console.error(`prodlike ${id.slice(0, 8)}: ${e instanceof Error ? e.message : e}`));
  const onAllocated = (boxId: string) => attachBox(env, job, orgId, box, provider, boxId);
  try {
    if (onMac) {
      await env.DB.prepare("update runtime_sessions set bridge_connected_at = null where id = ? and op_gen = ? and box_id is null").bind(id, job.gen).run();
    }
    const { id: boxId } = await box.createFromSnapshot(image?.snapshot ?? snapshot, {
      name: id,
      initCommand: "dorks-bridge",
      env: env_,
      generation: job.gen,
      ...(image?.machineType ? { machineType: image.machineType } : {}),
      ...(onMac ? {} : { onAllocated }),
    });
    if (onMac) await onAllocated(boxId);
    // The size the box came up on (the build's, or Boat's default), for the worker's header and its machine usage.
    else if (provider === "teams") await noteSize(env, { id, org_id: orgId, box_provider: provider } as never, boxId);
  } finally {
    // On failure the database branch still finishes and is recorded, so destroy can drop it.
    await branching;
  }
}

/** Record Boat's allocation before startup. A concurrent delivery of the same job can reuse the recorded box. */
async function attachBox(env: RuntimeEnv, job: JobRow, orgId: string, box: BoxProvider, provider: Provider, boxId: string) {
  const id = job.session_id;
  const onBoat = provider !== "mac";
  const { meta } = await env.DB.prepare(
    `update runtime_sessions set box_id = ?, box_provider = ?,
     bridge_connected_at = case when ? then null else bridge_connected_at end,
     bridge_seen_at = case when ? then null else bridge_seen_at end, version = version + 1
     where id = ? and op_gen = ? and deleting = 0 and box_id is null and (? = 0 or state = 'creating')`,
  )
    .bind(boxId, provider, onBoat ? 1 : 0, onBoat ? 1 : 0, id, job.gen, onBoat ? 1 : 0)
    .run();
  if (meta.changes === 1) {
    await clearOtherPreviews(env, id, boxId).run();
    await publishChange(env, orgId, id);
    console.log(`runtime ${id.slice(0, 8)}: box ${boxId} allocated`);
    return true;
  }
  const current = await getSession(env, id);
  if (current?.box_id === boxId) return !current.deleting && current.op_gen === job.gen;
  await box.delete(boxId);
  console.log(`runtime ${id.slice(0, 8)}: box ${boxId} allocated for a superseded operation; deleted`);
  return false;
}

async function resume(env: RuntimeEnv, job: JobRow, orgId: string, made: Provider | undefined, onlyIfRunning: boolean) {
  const id = job.session_id;
  const boxId = job.box_id;
  if (!boxId) throw new JobRefused("no box to resume");
  const box = await boatForExisting(env, orgId, made ?? providerOfBox(boxId));
  if (made === "cloud") {
    // Migrate a box on Dorks’ retired Boat credit to the org’s own account.
    await box.delete(boxId);
    await dispatch(env, id, { t: "wake_failed" }, {}, job.gen);
    return;
  }
  const session = await getSession(env, id);
  try {
    // A box that grew goes back to its build's size as it wakes (src/runtime/resize.ts): the same start, on the smaller machine.
    if (!onlyIfRunning && session) await shrinkOnWake(env, session, boxId);
    await box.resume(boxId, { onlyIfRunning });
    console.log(`runtime ${id.slice(0, 8)}: box ${boxId} resumed`);
    if (session) await noteSize(env, session, boxId);
    await askReady(env, id, orgId);
  } catch (e) {
    if (!isBoxNotFound(e)) throw e;
    await dispatch(env, id, { t: "wake_failed" }, {}, job.gen);
  }
}

/**
 * After a resume, asks the bridge to fetch its configuration again, which it answers with `ready`. A box that kept its memory through
 * the pause wakes with its old bridge still running: Boat's `flock -n dorks-bridge` exits at once, and the old bridge may never see
 * its connection drop, so it never connects again (connect is what queues a fetch_configure). Without this the session stays
 * `waking` with the agent working, messages sent meanwhile wait for a ready that never comes, and the 10-minute watchdog fails
 * it and pauses the box. A fresh bridge gets one from its connect too; a second configure with the same settings only says ready.
 */
async function askReady(env: RuntimeEnv, sessionId: string, orgId: string) {
  if (!realtimeFromEnv(env)) return;
  // A "cfg-" cid: the bridge's state route treats the ack of any other cid as a consumed user message.
  const cid = `cfg-${crypto.randomUUID().replaceAll("-", "")}`;
  await env.DB.prepare("insert into runtime_command_outbox (cid, session_id, org_id, body, by, created_at) values (?, ?, ?, ?, 'worker', ?)")
    .bind(cid, sessionId, orgId, JSON.stringify({ t: "fetch_configure" }), Date.now())
    .run();
  await sendCommands(env, [cid]); // a failed append is sent again by the cron
}

/**
 * Pauses the box, then reports it only if the session is still on this operation. If a message came meanwhile (cancel_pause
 * moved the generation on), the session needs the box awake: resume it instead of leaving a working session on a stopped box.
 */
async function pause(env: RuntimeEnv, job: JobRow, orgId: string, made?: Provider) {
  const id = job.session_id;
  const box = await boatForExisting(env, orgId, made ?? providerOfBox(job.box_id));
  if (job.box_id) {
    await box.pause(job.box_id, async () => {
      const current = await env.DB.prepare("select id from runtime_sessions where id = ? and op_gen = ? and deleting = 0").bind(id, job.gen).first();
      return current !== null;
    });
  }
  // A sleeping worker's paid extras stop with it: its leased simulator (src/runtime/simulators.ts) and a Mac's boot stage.
  await releaseSessionSimulators(env, orgId, id);
  await clearMacStage(env, id);
  // The box no longer runs on any size (its machine usage, src/runtime/resize.ts).
  await machineSpan(env, { id, org_id: orgId }, null, null);
  if (await dispatch(env, id, { t: "paused" }, {}, job.gen)) {
    console.log(`runtime ${id.slice(0, 8)}: box ${job.box_id} paused`);
    // Flush any cards queued while the box was pausing so they show immediately without waiting for the next wake.
    const rt = realtimeFromEnv(env);
    if (rt) {
      await rt
        .drainPendingNotes(orgId, id, {
          canWrite: async () => {
            const cur = await getSession(env, id);
            return !!cur && !cur.deleting && sessionHasNoBridge(cur);
          },
        })
        .catch((e) => console.error("runtime: drain paused notes failed", e instanceof Error ? e.message : e));
    }
    return;
  }
  const now = await getSession(env, id);
  if (now && !now.deleting && !now.archived && (now.state === "working" || now.state === "idle") && job.box_id && now.box_id === job.box_id) {
    await box.resume(job.box_id);
    console.log(`runtime ${id.slice(0, 8)}: box ${job.box_id} paused, but the session moved on: resumed`);
  }
}

/**
 * Deletes the session's boxes, its s2 streams and tokens, then its rows. Its boxes: the current one, and the old one of a replacement
 * still pending (the session's box_id was cleared when the replacement was asked for, so only that job knew it). Each is deleted on
 * the account that made it (box_provider); no key: throws, and the job waits (the cron, or another delete).
 */
async function destroy(env: RuntimeEnv, job: JobRow, orgId: string, made?: Provider) {
  const id = job.session_id;
  const { results: replaced } = await env.DB.prepare("select id, box_id from runtime_jobs where session_id = ? and kind = 'replace' and box_id is not null and done_at is null")
    .bind(id)
    .all<{ id: string; box_id: string }>();
  // A pi dork's "box" is its brain (src/runtime/brain.ts): forgotten here, never sent to Boat.
  if (job.box_id?.startsWith("pi:")) await brainOf(env, id).destroy();
  const boxes = [...new Set([job.box_id, ...replaced.map((r) => r.box_id)].filter((b): b is string => !!b && !b.startsWith("pi:")))];
  if (boxes.length) {
    const box = await boatForExisting(env, orgId, made ?? providerOfBox(job.box_id));
    for (const b of boxes) await box.delete(b);
  }
  await releaseSessionSimulators(env, orgId, id);
  if (replaced.length) await env.DB.batch(replaced.map((r) => env.DB.prepare("update runtime_jobs set done_at = ?, error = 'superseded by destroy' where id = ?").bind(Date.now(), r.id)));
  await dropCandidateVerificationBranches(env, id);
  await dropBranch(env, orgId, id); // its database branch (src/prodlike); throws to retry, like a box Boat could not delete
  const rt = realtimeFromEnv(env);
  if (rt) await rt.deleteSession(orgId, id);
  await Promise.all([
    deleteSessionInputs(env, id),
    deleteSessionLocal(env, id),
    // Rows the old merge card left.
    env.DB.prepare("delete from runtime_merge_requests where session_id = ?").bind(id).run(),
    deleteSessionSelfChanges(env, id),
    deleteSessionVaultRequests(env, id),
    deleteSessionSubscriptions(env, id),
    releaseSessionSharedFiles(env, orgId, id),
  ]);
  await env.DB.batch([
    env.DB.prepare("delete from runtime_timers where session_id = ?").bind(id),
    deleteSessionComments(env, id),
    env.DB.prepare("delete from build_drafts where dork_id = ?").bind(id),
    env.DB.prepare("delete from org_images where org_id = ? and dork_id = ?").bind(orgId, id),
    deleteSessionFiles(env, id),
    deleteSessionArtifacts(env, id),
    deleteSessionPreviews(env, id),
    deleteSessionShips(env, id),
    deleteSessionHeldEvents(env, id),
    deleteSessionRunWaits(env, id),
    deleteSessionWaits(env, id),
    env.DB.prepare("delete from runtime_queued_messages where session_id = ?").bind(id),
    env.DB.prepare("delete from runtime_machine_spans where session_id = ?").bind(id),
    ...boxes.flatMap((b) => [`sandbox:${b}`, `lease:${b}`]).map((key) => env.DB.prepare("delete from runtime_resize_state where key = ?").bind(key)),
    deleteSessionMessages(env, id),
    env.DB.prepare("delete from runtime_debug_ids where session_id = ?").bind(id),
    env.DB.prepare("delete from runtime_sessions where id = ?").bind(id),
  ]);
  await publishChange(env, orgId, id);
  console.log(`runtime ${id.slice(0, 8)}: deleted${boxes.length ? ` (boxes ${boxes.join(", ")})` : ""}`);
}

/**
 * A session on a build starts from the build's image (handlemotion/dorks docs/builds.md), at the build's machine size, when the image
 * is on the account this box is made on. Before its first image (a setup session), after the build was deleted, or with an image made
 * under the other plan: the base snapshot.
 */
async function buildImage(env: RuntimeEnv, sessionId: string, orgId: string, provider: Provider) {
  const row = await env.DB.prepare(
    "select b.image, b.machine_type, b.image_provider from runtime_sessions s join builds b on b.id = s.build_id and b.org_id = s.org_id where s.id = ? and s.org_id = ?",
  )
    .bind(sessionId, orgId)
    .first<{ image: string | null; machine_type: string; image_provider: string | null }>();
  if (!row) return null;
  return { snapshot: row.image && (row.image_provider ?? provider) === provider ? row.image : null, machineType: row.machine_type };
}

/** The Queue consumer: one job per message, retried by the Queue up to its max_retries, then failed into the session. */
export async function consumeJobs(batch: MessageBatch<RuntimeMessage>, env: RuntimeEnv) {
  for (const m of batch.messages) {
    try {
      const body = m.body;
      // A timer under a minute (src/runtime/comments.ts): fired at its deadline, unless the cron or a re-arm got there first.
      const timer = (body as { timer?: { sessionId: string; name: string; dueAt: number } }).timer;
      if (timer) await fireTimer(env, timer.sessionId, timer.name, timer.dueAt);
      else if ("buildRun" in body) await runBuildMessage(env, body.buildRun, m.attempts >= MAX_ATTEMPTS);
      else if ("buildForget" in body) await forgetImage(env, body.buildForget);
      // Prod-like testing: a build of the org's scrubbed parent (src/prodlike/setup.ts).
      else if ("prodlikeBuild" in body) await runProdlikeBuild(env, body.prodlikeBuild);
      else await runJob(env, body, m.attempts >= MAX_ATTEMPTS);
      m.ack();
    } catch (e) {
      console.error("runtime job will retry", e instanceof Error ? e.message.slice(0, 200) : e);
      m.retry({ delaySeconds: Math.min(60, 5 * m.attempts) });
    }
  }
}
/** DEV=1 only (scripts/runtime-cleanup-e2e.mjs): hold replace jobs (they fail and retry) to make a pending replacement. */
export const devJobFaults = { holdReplace: false, holdDestroy: false };

/** max_retries in wrangler.jsonc + 1. */
const MAX_ATTEMPTS = 4;
