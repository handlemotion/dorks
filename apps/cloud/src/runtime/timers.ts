// The minute cron's share of the runtime: fires due timers and sends again box jobs whose Queue send failed or got lost.
import type { RuntimeEnv } from "./env";
import { finishOrgDeletions } from "./cleanup";
import { refreshDriftedBuilds, resendBuildJobs } from "./buildRuns";
import { dispatch, getSession, sendCommands, sendJobs, sleepMs } from "./lifecycle";
import { turnDiedMessage } from "@dorks/shared";
import { COMMENTS_TIMER, foldComments } from "./comments";
import { diagnoseStall } from "./stall";
import { macTimeout, startFailed } from "./startFailure";
import { shipTick } from "./ships";
import { prTick } from "./github";
import { runWaitTick } from "./runWaits";
import { fireWaitTimer, WAIT_TIMER_PREFIX, waitTick } from "./waits";
import { expireInput, INPUT_EXPIRY_TIMER } from "./inputs";
import { expireVaultRequest, VAULT_EXPIRY_TIMER } from "./vault";
import { expireLocal, LOCAL_EXPIRY_TIMER } from "./local";
import { checkPushReceipts } from "./push";

const RESEND_AFTER_MS = 15 * 60_000;

/**
 * Fires one timer if it is still due at `dueAt`: claimed by deleting the row at the deadline that was read, so at most once, and a
 * timer re-armed since is left alone. The minute cron calls it for every due row; a Queue message ({timer}) for one under a minute.
 */
export async function fireTimer(env: RuntimeEnv, sessionId: string, name: string, dueAt: number) {
  const { meta } = await env.DB.prepare("delete from runtime_timers where session_id = ? and name = ? and due_at = ?").bind(sessionId, name, dueAt).run();
  if (meta.changes !== 1) return false;
  if (name === "sleep") await dispatch(env, sessionId, { t: "sleep_due" });
  else if (name === "watchdog") {
    const s = await getSession(env, sessionId);
    // A timed-out wake can still have a usable disk. Pause it on failure so a retry can resume the same workspace.
    // The resume job handles replacement when Boat confirms the box is gone.
    // A Mac worker's box is a Namespace VM (macRuntime.ts): Boat cannot be asked about it, its boot stage says where it stopped.
    const mac = (s as { location?: string | null; box_stage?: string | null } | null)?.location === "mac";
    const starting = s?.state === "creating" || s?.state === "waking";
    const why = mac
      ? starting
        ? macTimeout((s as { box_stage?: string | null }).box_stage, !!s?.box_id)
        : null
      : s?.state === "creating"
        ? ((await diagnoseStall(env, s).catch(() => null))?.message ?? null)
        : null;
    const error = why ?? "The sandbox did not come up in time.";
    const failed = await dispatch(env, sessionId, { t: "watchdog" }, { error });
    if (starting && failed?.state === "error") await startFailed(env, sessionId, error, `watchdog|${dueAt}`);
  } else if (name === COMMENTS_TIMER) await foldComments(env, sessionId);
  else if (name.startsWith(INPUT_EXPIRY_TIMER)) await expireInput(env, name.slice(INPUT_EXPIRY_TIMER.length));
  else if (name.startsWith(LOCAL_EXPIRY_TIMER)) await expireLocal(env, name.slice(LOCAL_EXPIRY_TIMER.length));
  else if (name.startsWith(VAULT_EXPIRY_TIMER)) await expireVaultRequest(env, name.slice(VAULT_EXPIRY_TIMER.length));
  else if (name.startsWith(WAIT_TIMER_PREFIX)) await fireWaitTimer(env, name.slice(WAIT_TIMER_PREFIX.length));
  return true;
}

export async function runtimeTick(env: RuntimeEnv, now = Date.now()) {
  // Repair a lost sleep timer, including sessions left idle before this version.
  await env.DB.prepare(
    `insert or ignore into runtime_timers (session_id, name, due_at)
     select id, 'sleep', ? from runtime_sessions s where state = 'idle' and queued = 0 and deleting = 0 and box_id is not null
       and last_activity_at <= ? and not exists (select 1 from runtime_timers t where t.session_id = s.id and t.name = 'sleep')
       and not exists (select 1 from runtime_jobs j where j.session_id = s.id and j.done_at is null) limit 100`,
  )
    .bind(now, now - sleepMs(env))
    .run();
  const { results } = await env.DB.prepare("select session_id, name, due_at from runtime_timers where due_at <= ? order by due_at limit 200")
    .bind(now)
    .all<{ session_id: string; name: string; due_at: number }>();
  let fired = 0;
  for (const t of results) if (await fireTimer(env, t.session_id, t.name, t.due_at)) fired++;
  const stale = await env.DB.prepare("select id from runtime_jobs where done_at is null and (sent_at is null or sent_at < ?) and created_at < ? limit 100")
    .bind(now - RESEND_AFTER_MS, now - 30_000)
    .all<{ id: string }>();
  if (stale.results.length)
    await sendJobs(
      env,
      stale.results.map((r) => r.id),
    );
  // Accepted commands whose append failed (and any in flight for over 30 s): appended again.
  const unsent = await env.DB.prepare("select cid from runtime_command_outbox where sent_at is null and created_at < ? limit 100")
    .bind(now - 30_000)
    .all<{ cid: string }>();
  if (unsent.results.length)
    await sendCommands(
      env,
      unsent.results.map((r) => r.cid),
    );
  // Build runs whose messages went quiet, and deleted builds' images still at Boat (src/runtime/buildRuns.ts).
  const builds = await resendBuildJobs(env, now);
  // Builds whose repositories' setup files changed since their image (src/runtime/buildDrift.ts): rebuilt once merges settle.
  const refreshed = await refreshDriftedBuilds(env, now).catch((e) => (console.error("runtime: build refresh", e instanceof Error ? e.message : e), 0));
  const kicked = await kickLostBridges(env, now).catch((e) => (console.error("runtime: lost-bridge check failed", e instanceof Error ? e.message.slice(0, 200) : e), 0));
  const lost = await failLostTurns(env, now).catch((e) => (console.error("runtime: lost-turn check failed", e instanceof Error ? e.message.slice(0, 200) : e), 0));
  const orgsDone = await finishOrgDeletions(env);
  // Open ships (src/runtime/ships.ts): what only time decides (settle, quiet, stalled, the verify deadline) and what a webhook missed.
  const ships = await shipTick(env, now).catch((e) => (console.error("runtime: ships", e instanceof Error ? e.message : e), 0));
  // Followed PRs (src/runtime/github.ts): a conflict or CI result no webhook announced.
  const prs = await prTick(env, now).catch((e) => (console.error("runtime: prs", e instanceof Error ? e.message : e), 0));
  // Workers asleep until a run ends (src/runtime/runWaits.ts): one whose webhook never came.
  const runs = await runWaitTick(env, now).catch((e) => (console.error("runtime: run waits", e instanceof Error ? e.message : e), 0));
  // Workers asleep on durable waits (src/runtime/waits.ts): timers, Run Cloud builds, peer workers.
  const waits = await waitTick(env, now).catch((e) => (console.error("runtime: waits", e instanceof Error ? e.message : e), 0));
  // Expo push delivery receipts (src/runtime/push.ts): surface APNs errors and prune dead device tokens.
  const pushReceipts = await checkPushReceipts(env, now).catch((e) => (console.error("runtime: push receipts", e instanceof Error ? e.message : e), { ok: 0, errors: 0, expired: 0 }));
  return { fired, resent: stale.results.length, commands: unsent.results.length, builds, refreshed, orgsDone, ships, kicked, lost, prs, runs, waits, pushReceipts };
}

/** A working session whose bridge stayed silent this long, through the kicks below: its machine is gone or hung, and the turn with it. */
export const TURN_LOST_MS = 15 * 60_000;

/**
 * Working sessions whose box gave no sign of life for TURN_LOST_MS although its bridge was started again (kickLostBridges): the turn
 * is not running anywhere, and nothing would ever end it. The session fails with the reason (its coordinator is told, lifecycle.ts
 * dispatch) and the box is paused; the next message wakes it. Not during a resize, whose own watchdog covers a box that stays away.
 */
export async function failLostTurns(env: RuntimeEnv, now = Date.now()) {
  const { results } = await env.DB.prepare(
    `select id, op_gen from runtime_sessions
       where state = 'working' and deleting = 0 and archived = 0 and box_id is not null and resizing is null
         and bridge_seen_at is not null and bridge_seen_at < ? and bridge_kicked_at is not null and bridge_kicked_at > bridge_seen_at
         and not exists (select 1 from runtime_jobs j where j.session_id = runtime_sessions.id and j.done_at is null)
       limit 50`,
  )
    .bind(now - TURN_LOST_MS)
    .all<{ id: string; op_gen: number }>();
  let failed = 0;
  for (const s of results) {
    const error = `${turnDiedMessage({ cause: "machine_lost", attempts: 0 })} Nothing was heard from it for ${TURN_LOST_MS / 60_000} minutes, and starting its bridge again did not bring it back.`;
    console.log(`runtime ${s.id.slice(0, 8)}: no sign of the box for ${TURN_LOST_MS / 60_000} min under a running turn; failing the turn`);
    if (await dispatch(env, s.id, { t: "op_failed" }, { error }, s.op_gen)) failed++;
  }
  return failed;
}

/** A bridge that has not called in this long (its heartbeat is every 30 s) is taken for dead or hung. */
const BRIDGE_SILENT_MS = 2 * 60_000;
/** A silent box is asked to start its bridge again at most this often. */
const KICK_EVERY_MS = 5 * 60_000;

/**
 * Awake sessions whose bridge went silent (it crashed, hung, or lost the network): nothing else notices, so the session would stay
 * `working` with nothing streaming. Each gets a resume job on its current generation: Boat's wake on a running box only starts the
 * bridge again (`flock -n` keeps a live one from doubling), and a box Boat lost fails the job into the session's error, so the
 * user sees why. A job that is superseded meanwhile (a pause, a message) is skipped by runJob.
 */
export async function kickLostBridges(env: RuntimeEnv, now = Date.now()) {
  const { results } = await env.DB.prepare(
    `select id, op_gen, box_id from runtime_sessions
       where state in ('working', 'idle') and deleting = 0 and archived = 0 and box_id is not null
         and bridge_seen_at is not null and bridge_seen_at < ?
         and (bridge_kicked_at is null or bridge_kicked_at < ?)
         and not exists (select 1 from runtime_jobs j where j.session_id = runtime_sessions.id and j.done_at is null)
       limit 50`,
  )
    .bind(now - BRIDGE_SILENT_MS, now - KICK_EVERY_MS)
    .all<{ id: string; op_gen: number; box_id: string }>();
  const jobIds: string[] = [];
  for (const s of results) {
    const jobId = crypto.randomUUID();
    const [claim] = await env.DB.batch([
      env.DB.prepare("update runtime_sessions set bridge_kicked_at = ? where id = ? and op_gen = ? and (bridge_kicked_at is null or bridge_kicked_at < ?)").bind(
        now,
        s.id,
        s.op_gen,
        now - KICK_EVERY_MS,
      ),
      env.DB.prepare(
        "insert into runtime_jobs (id, session_id, kind, gen, box_id, created_at) select ?, ?, 'resume', ?, ?, ? where (select bridge_kicked_at from runtime_sessions where id = ?) = ?",
      ).bind(jobId, s.id, s.op_gen, s.box_id, now, s.id, now),
    ]);
    if (claim.meta.changes !== 1) continue;
    console.log(`runtime ${s.id.slice(0, 8)}: bridge silent for over ${BRIDGE_SILENT_MS / 1000} s; starting it again on ${s.box_id}`);
    jobIds.push(jobId);
  }
  if (jobIds.length) await sendJobs(env, jobIds);
  return jobIds.length;
}
