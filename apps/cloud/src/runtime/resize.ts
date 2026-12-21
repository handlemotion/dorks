// Grow on demand (handlemotion/dorks docs/resize.md): a worker's Boat box starts on its build's size, moves to a bigger one when it
// runs short of memory and goes back when it sleeps. Boat has no live resize: the box is stopped and resumed on the other size,
// which is a new machine (about 10 s; only the disk survives). theseus (@dorks/core/theseus) plans and carries out the resize; this
// file is its host: the state on D1, the session's `resizing` mark, the bridge's checkpoint before the stop and its start after.
//
// A resize is a box job (`resize`, src/runtime/jobs.ts) on a generation of its own, so the Queue retries it, the cron sends it again,
// and a pause or delete that comes meanwhile supersedes it. The session keeps its state (working or idle) throughout: messages sent
// meanwhile wait in the command outbox and reach the agent once the bridge is ready again, after the turn it carries on with.
import { BOX_ID, SESSION_LIFETIME_SECONDS } from "@dorks/core/boatHttp";
import { growPolicy, sizeWithMemory, theseusPolicy, usageBySize, type GrowPolicy, type GrowSetting } from "@dorks/core/resize";
import {
  BoatError,
  Controller,
  createBoatClient,
  isSize,
  limitsView,
  sizeIndex,
  type BoatApi,
  type ControllerHooks,
  type HistoryEntry,
  type LimitsView,
  type ResizeOp,
  type StateStore,
} from "@dorks/core/theseus";
import { MACHINE_MEMORY_GB, resizeRequest, type MachineType, type ResizeConfig, type ResizeReply, type Resizing } from "@dorks/shared";
import { realtimeFromEnv } from "../realtime/index.ts";
import type { BoxProvider } from "./core";
import type { RuntimeEnv } from "./env";
import { boatForExisting, boatOptionsFor, providerOfBox, type Provider } from "./jobs";
import { dispatch, getSession, publishChange, sendCommands, sendJobs, WATCHDOG_MS, type SessionRow } from "./lifecycle";

/** What the session row keeps while its box changes size (`resizing`, migration 0076). */
type Mark = Resizing & { reason: string; urgent?: boolean; started?: boolean; checkpointed?: boolean; turn?: boolean; resumed?: boolean };
type Session = SessionRow & { box_provider?: Provider | null; build_id?: string | null };

const markOf = (s: { resizing?: string | null }): Mark | null => {
  try {
    return s.resizing ? (JSON.parse(s.resizing) as Mark) : null;
  } catch {
    return null;
  }
};

/** The session's resize for its clients (`Dork.resizing`): only while it is awake; a failed or sleeping session shows its own state. */
export const resizingOf = (s: { resizing?: string | null; state: string }): Resizing | null => {
  const m = s.state === "working" || s.state === "idle" ? markOf(s) : null;
  return m ? { direction: m.direction, from: m.from, to: m.to, since: m.since } : null;
};

/** How long the Worker waits for the bridge's `checkpointed` before it stops the box anyway; shorter when memory is about to run out. */
const CHECKPOINT_WAIT_MS = 8000;
const URGENT_CHECKPOINT_WAIT_MS = 3000;
/** One run of the job carries the resize this far; what is left is the Queue's next attempt (theseus keeps the phase on D1). */
const JOB_BUDGET_MS = 150_000;
const LEASE_MS = 20_000;

/** Tests swap these (test/runtime/resize.test.ts): the Boat API theseus talks to, the box provider that starts the bridge, and time. */
export const resizeDeps = {
  boat: async (env: RuntimeEnv, orgId: string, provider?: Provider): Promise<BoatApi> => {
    const o = await boatOptionsFor(env, orgId, provider);
    return createBoatClient({ apiKey: o.apiKey, org: o.org, fetch: o.fetch });
  },
  box: (env: RuntimeEnv, orgId: string, provider?: Provider): Promise<BoxProvider> => boatForExisting(env, orgId, provider),
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  jobs: sendJobs,
  /** A command for the bridge about its box's resize, through the outbox (the cron appends it again if the stream was down). */
  tell: async (env: RuntimeEnv, s: { id: string; org_id: string }, cid: string, frame: Record<string, unknown>): Promise<void> => {
    if (!realtimeFromEnv(env)) return;
    await env.DB.prepare("insert or ignore into runtime_command_outbox (cid, session_id, org_id, body, by, created_at) values (?, ?, ?, ?, 'worker', ?)")
      .bind(cid, s.id, s.org_id, JSON.stringify(frame), Date.now())
      .run();
    await sendCommands(env, [cid]);
  },
};

const d1Store = (env: RuntimeEnv): StateStore => ({
  get: async (key) => (await env.DB.prepare("select value from runtime_resize_state where key = ?").bind(key).first<{ value: string }>())?.value ?? null,
  put: async (key, value) => {
    await env.DB.prepare("insert into runtime_resize_state (key, value, updated_at) values (?, ?, ?) on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at")
      .bind(key, value, Date.now())
      .run();
  },
  delete: async (key) => {
    await env.DB.prepare("delete from runtime_resize_state where key = ?").bind(key).run();
  },
});

/** The grow settings of the session's build, or null: a session on the base machine (no build) never resizes. */
export async function growSettingOf(env: RuntimeEnv, s: { id: string; org_id: string }): Promise<GrowSetting | null> {
  const b = await env.DB.prepare(
    "select b.machine_type, b.grow_on_demand, b.max_machine_type from runtime_sessions s join builds b on b.id = s.build_id and b.org_id = s.org_id where s.id = ? and s.org_id = ?",
  )
    .bind(s.id, s.org_id)
    .first<{ machine_type: string; grow_on_demand: number; max_machine_type: string | null }>();
  if (!b || !isSize(b.machine_type)) return null;
  return { machineType: b.machine_type, growOnDemand: b.grow_on_demand !== 0, maxMachineType: isSize(b.max_machine_type) ? b.max_machine_type : null };
}

/** A session whose box is a Boat sandbox on the team's own account: the only kind that resizes (not a Mac, a brain, or a local box). */
const onBoat = (s: Session): s is Session & { box_id: string } => !!s.box_id && BOX_ID.test(s.box_id) && (s.box_provider ?? providerOfBox(s.box_id) ?? "teams") === "teams";

/** Boat's GET /limits (what the plan includes, the starts left), or null when it cannot be read: Boat then decides at resume time. */
const readLimits = (api: BoatApi): Promise<LimitsView | null> =>
  api
    .limits()
    .then(limitsView)
    .catch(() => null);

async function contextOf(env: RuntimeEnv, s: Session): Promise<{ api: BoatApi; policy: GrowPolicy; limits: LimitsView | null } | null> {
  if (!onBoat(s)) return null;
  const setting = await growSettingOf(env, s);
  if (!setting) return null;
  const api = await resizeDeps.boat(env, s.org_id, s.box_provider ?? undefined);
  const limits = await readLimits(api);
  return { api, policy: growPolicy(setting, limits), limits };
}

const sizeNow = (s: { machine_size?: string | null }, policy: GrowPolicy): MachineType => (isSize(s.machine_size) ? s.machine_size : policy.min);

/** The bridge's configure (`resize`): whether this box may ask to grow, and between which sizes. Absent when it never resizes. */
export async function resizeConfigOf(env: RuntimeEnv, s: Session): Promise<ResizeConfig | undefined> {
  const ctx = await contextOf(env, s).catch(() => null);
  if (!ctx) return undefined;
  const size = sizeNow(s, ctx.policy);
  // Off, or already above the ceiling (the build's settings changed under a grown box): there is nothing above `size` to ask for.
  const max = !ctx.policy.enabled || sizeIndex(size) > sizeIndex(ctx.policy.max) ? size : ctx.policy.max;
  // The box came back on a new machine under a running turn: the bridge that starts there carries the turn on, also when the old
  // bridge could not save a checkpoint (it was the one out of memory).
  const mark = markOf(s);
  const carryOn = mark?.resumed && s.state === "working" ? { direction: mark.direction, to: mark.to } : undefined;
  return { enabled: ctx.policy.enabled, size, min: ctx.policy.min, max, ...(carryOn ? { carryOn } : {}) };
}

const controllerOf = (env: RuntimeEnv, s: { id: string }, api: BoatApi, policy: GrowPolicy, hooks?: ControllerHooks) =>
  new Controller({
    boat: api,
    store: d1Store(env),
    policy: theseusPolicy(policy),
    hooks,
    // The bridge is the in-box agent (infra/bridge/src/resize): its checkpoint comes over the command stream, not a command Boat runs.
    inBoxHooks: false,
    sleep: resizeDeps.sleep,
    onEvent: (e) => console.log(`runtime ${s.id.slice(0, 8)}: resize ${e.type}: ${e.message}`),
  });

const refused = (reason: string, message: string, retryAfterSec = 600): ResizeReply => ({ action: "refused", reason, message, retryAfterSec });

/**
 * The bridge asks for a bigger machine (the `resize` rpc): its watcher saw memory run short, or a heavy step is about to start.
 * theseus plans it (the build's sizes, the Boat plan, the per-day budget, the starts left); an accepted one marks the session and
 * queues the job that carries it out. A refusal changes nothing and says when to ask again.
 */
export async function requestResize(env: RuntimeEnv, s: Session, args: unknown): Promise<ResizeReply> {
  const parsed = resizeRequest.safeParse(args);
  if (!parsed.success) return refused("invalid", "not a resize request");
  const ask = parsed.data;
  const mark = markOf(s);
  if (mark) return { action: "resizing", to: mark.to };
  if (s.deleting || s.archived || s.state !== "working") {
    return s.state === "idle" && !s.deleting && !s.archived ? refused("idle", "the worker is idle", 60) : refused("not_running", "the worker is not awake", 60);
  }
  // A worker goes back to its build's size when it sleeps (shrinkOnWake): that costs no start of its own, and never cuts into a turn.
  if (ask.direction === "shrink") return refused("hold", "a worker shrinks when it sleeps");
  const ctx = await contextOf(env, s);
  if (!ctx || !onBoat(s)) return refused("off", "this machine does not resize");
  const { api, policy } = ctx;
  if (!policy.enabled) {
    const skipped = policy.unavailable[0];
    return skipped ? refused("size_unavailable", `${skipped.size}: ${skipped.reason}`) : refused("off", "Grow on Demand is off for this build");
  }
  const size = sizeNow(s, policy);
  let want: MachineType | undefined;
  if (ask.minMemoryGB !== undefined) {
    if (MACHINE_MEMORY_GB[size] >= ask.minMemoryGB) return refused("already", `this machine has ${MACHINE_MEMORY_GB[size]} GB`);
    want = sizeWithMemory(ask.minMemoryGB, policy.rungs) ?? policy.max;
  }
  const request = { sandboxId: s.box_id, direction: "grow" as const, reason: ask.reason, detail: ask.detail, urgent: ask.urgent, want };
  // Planned first without starting it: the session must carry the mark and the job before theseus holds a resize to carry out.
  const plan = await controllerOf(env, s, api, policy).request({ ...request, dryRun: true });
  if (plan.action !== "dry_run" || !isSize(plan.to) || !isSize(plan.from)) return refused(String(plan.reason ?? "refused"), plan.message ?? "", plan.retryAfterSec ?? 600);
  const next: Mark = { direction: "grow", from: plan.from, to: plan.to, since: Date.now(), reason: ask.reason, ...(ask.urgent ? { urgent: true } : {}) };
  if (!(await claim(env, s, next))) return refused("in_progress", "the worker changed meanwhile", 10);
  console.log(`runtime ${s.id.slice(0, 8)}: growing ${plan.from} -> ${plan.to} (${ask.reason}${ask.detail ? `: ${ask.detail.slice(0, 120)}` : ""})`);
  return { action: "resizing", to: plan.to };
}

/**
 * Marks the session as resizing and queues the job, in one batch on the version that was read (as lifecycle.ts dispatch does). The
 * new generation supersedes a pause still queued; the sleep timer is dropped (the bridge's ready arms it again through the cron's
 * repair), and the watchdog fails the session if the box never comes back.
 */
async function claim(env: RuntimeEnv, s: Session, mark: Mark): Promise<boolean> {
  const op = crypto.randomUUID();
  const jobId = crypto.randomUUID();
  const now = Date.now();
  const db = env.DB;
  const mine = "(select last_op from runtime_sessions where id = ?) = ?";
  const [res] = await db.batch([
    db
      .prepare(
        `update runtime_sessions set resizing = ?, op_gen = op_gen + 1, version = version + 1, last_op = ?
         where id = ? and version = ? and resizing is null and deleting = 0 and archived = 0 and state = 'working' and box_id = ?`,
      )
      .bind(JSON.stringify(mark), op, s.id, s.version, s.box_id),
    db.prepare(`delete from runtime_timers where session_id = ? and name = 'sleep' and ${mine}`).bind(s.id, s.id, op),
    db
      .prepare(`insert into runtime_timers (session_id, name, due_at) select ?, 'watchdog', ? where ${mine} on conflict do update set due_at = excluded.due_at`)
      .bind(s.id, now + WATCHDOG_MS, s.id, op),
    db.prepare(`update runtime_jobs set done_at = ?, error = 'cancelled' where session_id = ? and kind = 'pause' and done_at is null and ${mine}`).bind(now, s.id, s.id, op),
    db.prepare(`insert into runtime_jobs (id, session_id, kind, gen, box_id, created_at) select ?, ?, 'resize', ?, ?, ? where ${mine}`).bind(jobId, s.id, s.op_gen + 1, s.box_id, now, s.id, op),
  ]);
  if (res.meta.changes !== 1) return false;
  await resizeDeps.jobs(env, [jobId]);
  await publishChange(env, s.org_id, s.id);
  return true;
}

const patchMark = (env: RuntimeEnv, id: string, field: "started" | "checkpointed" | "turn" | "resumed", value: boolean) =>
  env.DB.prepare(`update runtime_sessions set resizing = json_set(resizing, '$.${field}', json(?)), version = version + 1 where id = ? and resizing is not null`)
    .bind(value ? "true" : "false", id)
    .run();

/** The resize is over for the session's clients: the line goes away. */
async function clearMark(env: RuntimeEnv, s: { id: string; org_id: string }) {
  const { meta } = await env.DB.prepare("update runtime_sessions set resizing = null, version = version + 1 where id = ? and resizing is not null").bind(s.id).run();
  if (meta.changes) await publishChange(env, s.org_id, s.id);
  return meta.changes === 1;
}

const tellBridge = (env: RuntimeEnv, s: { id: string; org_id: string }, cid: string, frame: Record<string, unknown>) => resizeDeps.tell(env, s, cid, frame);

/** Worker commands the bridge acks: never a consumed user message (src/runtime/bridge.ts isWorkerCommand). */
export const RESIZE_CID = "cfg-rsz-";

/** The bridge's frames that concern a resize (src/runtime/bridge.ts applyFrames): its checkpoint is saved; it is ready on the new machine. */
export async function resizeFrame(env: RuntimeEnv, s: SessionRow & { resizing?: string | null }, f: { t?: unknown; turn?: unknown }) {
  const mark = markOf(s);
  if (!mark) return;
  if (f.t === "checkpointed") {
    await patchMark(env, s.id, "checkpointed", true);
    if (f.turn === true) await patchMark(env, s.id, "turn", true);
  } else if (f.t === "ready" && mark.resumed) await clearMark(env, s);
}

/** Closes the session's open span and, with a size, opens the next: the time its box ran on each size (runtime_machine_spans). */
export async function machineSpan(env: RuntimeEnv, s: { id: string; org_id: string }, boxId: string | null, size: MachineType | null, now = Date.now()) {
  const open = await env.DB.prepare("select id, size, box_id from runtime_machine_spans where session_id = ? and ended_at is null").bind(s.id).first<{ id: string; size: string; box_id: string }>();
  if (open && size && boxId && open.size === size && open.box_id === boxId) return; // still running on it
  const stmts = [env.DB.prepare("update runtime_machine_spans set ended_at = ? where session_id = ? and ended_at is null").bind(now, s.id)];
  if (size && boxId)
    stmts.push(
      env.DB.prepare("insert into runtime_machine_spans (id, org_id, session_id, box_id, size, started_at) values (?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), s.org_id, s.id, boxId, size, now),
    );
  await env.DB.batch(stmts);
}

/** Records the size a box runs on: the session's `machine_size` and its span. Called when a box is created, woken or resized. */
export async function recordSize(env: RuntimeEnv, s: { id: string; org_id: string }, boxId: string, size: MachineType) {
  await env.DB.prepare("update runtime_sessions set machine_size = ?, version = version + 1 where id = ? and box_id = ? and (machine_size is null or machine_size != ?)")
    .bind(size, s.id, boxId, size)
    .run();
  await machineSpan(env, s, boxId, size);
}

/** theseus' hooks for one session's resize: the bridge's checkpoint before the stop, and what brings the worker back after. */
function hooksFor(env: RuntimeEnv, s: Session & { box_id: string }): ControllerHooks {
  return {
    async beforeStop(ctx) {
      const cid = `${RESIZE_CID}${ctx.opId}`;
      await tellBridge(env, s, cid, { t: "checkpoint", direction: ctx.direction, to: ctx.to });
      // The bridge answers within a second. One that is too old to know the command, or already out of memory, never does: the box
      // is stopped anyway, and the agent's session is resumed from what it last wrote to disk.
      const until = Date.now() + (ctx.urgent ? URGENT_CHECKPOINT_WAIT_MS : CHECKPOINT_WAIT_MS);
      while (Date.now() < until) {
        const now = await getSession(env, s.id);
        if (!now || markOf(now as Session)?.checkpointed) return;
        await resizeDeps.sleep(250);
      }
      console.log(`runtime ${s.id.slice(0, 8)}: no checkpoint from the bridge; stopping the box without it`);
    },
    async afterResume(ctx) {
      const size = ctx.resized ? ctx.to : ctx.from;
      await recordSize(env, s, s.box_id, size);
      if (ctx.sameMachine) {
        // Boat handed the same machine back: the bridge and the agent never stopped. It lets go of what it held and carries on.
        await tellBridge(env, s, `${RESIZE_CID}r-${ctx.opId}`, { t: "restore", resized: false, size });
        await clearMark(env, s);
        return;
      }
      // A new machine: nothing runs on it yet. Start the bridge (it finds its checkpoint on the disk) and ask it to say ready; the
      // mark stays until it does, so the chat keeps its one line instead of a silent gap.
      await patchMark(env, s.id, "resumed", true);
      await startBridge(env, s);
      await tellBridge(env, s, `cfg-${crypto.randomUUID().replaceAll("-", "")}`, { t: "fetch_configure" });
    },
    async onAbort(ctx) {
      // Called off before the stop (Boat refused it): the box never went away.
      await tellBridge(env, s, `${RESIZE_CID}r-${ctx.opId}`, { t: "restore", resized: false, size: ctx.from });
      await clearMark(env, s);
    },
  };
}

/**
 * Starts the bridge on the new machine (the provider's resume of a running box does only that). A failure here must not undo a
 * resize that worked, so it is tried a few times; a bridge that still did not start is started by the cron's lost-bridge check.
 */
async function startBridge(env: RuntimeEnv, s: Session & { box_id: string }) {
  for (let attempt = 1; ; attempt++) {
    try {
      const box = await resizeDeps.box(env, s.org_id, s.box_provider ?? providerOfBox(s.box_id));
      return await box.resume(s.box_id);
    } catch (e) {
      console.error(`runtime ${s.id.slice(0, 8)}: could not start the bridge after a resize (attempt ${attempt})`, e instanceof Error ? e.message.slice(0, 200) : e);
      if (attempt >= 3) return;
      await resizeDeps.sleep(2000);
    }
  }
}

/** One runner at a time per box: the job runs inline and again from the Queue (lifecycle.ts sendJobs), and both would step theseus. */
async function lease(env: RuntimeEnv, boxId: string, holder: string, now = Date.now()): Promise<boolean> {
  const { meta } = await env.DB.prepare(
    `insert into runtime_resize_state (key, value, updated_at) values (?, ?, ?)
     on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at where runtime_resize_state.value = excluded.value or runtime_resize_state.updated_at < ?`,
  )
    .bind(`lease:${boxId}`, holder, now, now - LEASE_MS)
    .run();
  return meta.changes === 1;
}
const release = (env: RuntimeEnv, boxId: string, holder: string) => env.DB.prepare("delete from runtime_resize_state where key = ? and value = ?").bind(`lease:${boxId}`, holder).run();

const ended = (op: ResizeOp | null) => !op || op.phase === "done" || op.phase === "failed";

/**
 * The `resize` job: carries the session's resize to its end, a step of theseus at a time, checking between steps that the session
 * is still on this operation. Throws to be retried when it runs out of time (theseus keeps the phase on D1, so the next attempt
 * goes on from there, also with the box stopped); a box Boat will not resume on any size fails the session with Boat's reason.
 */
export async function performResize(env: RuntimeEnv, job: { id: string; session_id: string; gen: number; box_id: string | null }) {
  const s = (await getSession(env, job.session_id)) as Session | null;
  const mark = s ? markOf(s) : null;
  if (!s || !mark || !job.box_id || s.box_id !== job.box_id || !onBoat(s)) return;
  if (s.deleting || s.op_gen !== job.gen) return void (await abandonResize(env, s.id, s.box_id));
  const ctx = await contextOf(env, s);
  if (!ctx) return void (await clearMark(env, s));
  const holder = crypto.randomUUID();
  const deadline = Date.now() + JOB_BUDGET_MS;
  while (!(await lease(env, s.box_id, holder))) {
    // Another run of this job holds it. When that one ends the resize, there is nothing left to do here.
    const now = (await getSession(env, s.id)) as Session | null;
    if (!now || !markOf(now) || now.op_gen !== job.gen) return;
    if (Date.now() > deadline) throw new Error("the resize is still under way");
    await resizeDeps.sleep(1000);
  }
  try {
    const controller = controllerOf(env, s, ctx.api, ctx.policy, hooksFor(env, s));
    // Started once: a later attempt of this job only carries on with what theseus holds, and never asks for a second resize.
    const reply = mark.started ? null : await controller.request({ sandboxId: s.box_id, direction: mark.direction, reason: mark.reason, urgent: !!mark.urgent, want: mark.to });
    if (reply) await patchMark(env, s.id, "started", true);
    if (reply && reply.action !== "resizing") {
      // Planned a moment ago, refused now (the last start of the hour went to another worker): nothing was stopped.
      console.log(`runtime ${s.id.slice(0, 8)}: resize refused after all: ${reply.reason ?? ""} ${reply.message ?? ""}`);
      await tellBridge(env, s, `${RESIZE_CID}r-${job.id}`, { t: "restore", resized: false, size: mark.from });
      return void (await clearMark(env, s));
    }
    for (;;) {
      const now = (await getSession(env, s.id)) as Session | null;
      if (!now || now.deleting || now.op_gen !== job.gen) return void (await abandonResize(env, s.id, s.box_id));
      const { op, waitMs } = await controller.advance(s.box_id);
      if (ended(op)) return await finished(env, s, op, job.gen);
      if (Date.now() > deadline) throw new Error("the resize is still under way");
      await lease(env, s.box_id, holder);
      await resizeDeps.sleep(Math.min(Math.max(waitMs, 200), 1000));
    }
  } finally {
    await release(env, s.box_id, holder);
  }
}

async function finished(env: RuntimeEnv, s: Session & { box_id: string }, op: ResizeOp | null, gen: number) {
  if (!op) return void (await clearMark(env, s));
  console.log(`runtime ${s.id.slice(0, 8)}: resize ${op.outcome ?? op.phase} ${op.from} -> ${op.to}${op.timings.totalMs ? ` in ${Math.round(op.timings.totalMs / 100) / 10} s` : ""}`);
  if (op.outcome !== "stranded") return; // resized, fell back or called off: the hooks brought the worker back
  // Boat will not resume the box on any size (billing, an expired snapshot): only its owner can fix that, so the session says why.
  await clearMark(env, s);
  await dispatch(env, s.id, { t: "op_failed" }, { error: `The machine could not be resumed after a resize: ${op.error ?? "Boat refused"}`.slice(0, 500) }, gen);
}

/**
 * The session moved on under its resize (a Stop, an archive, a delete): drop the mark, and take the resize out of theseus' state so
 * a later one starts clean. The box is left to what superseded it: a pause stops it wherever the resize had got to.
 */
export async function abandonResize(env: RuntimeEnv, sessionId: string, boxId: string | null) {
  const s = await getSession(env, sessionId);
  if (s) await clearMark(env, s);
  if (!boxId) return;
  const store = d1Store(env);
  const raw = await store.get(`sandbox:${boxId}`);
  if (!raw) return;
  try {
    const rec = JSON.parse(raw) as { op: ResizeOp | null; lastOp: ResizeOp | null };
    if (!rec.op) return;
    rec.lastOp = { ...rec.op, phase: "failed", outcome: "aborted", error: "superseded" };
    rec.op = null;
    await store.put(`sandbox:${boxId}`, JSON.stringify(rec));
  } catch {
    await store.delete(`sandbox:${boxId}`);
  }
}

/**
 * Back to the build's size when a sleeping worker wakes (the `resume` job calls this before its own resume): a stopped box on
 * another size is resumed on the build's, which is the same start a plain wake would use. Boat refusing it (the disk no longer fits
 * the smaller size) is not an error: the plain resume that follows brings the box back on the size it had.
 */
export async function shrinkOnWake(env: RuntimeEnv, s: Session, boxId: string): Promise<void> {
  if (!onBoat(s)) return;
  const setting = await growSettingOf(env, s);
  if (!setting) return;
  try {
    const api = await resizeDeps.boat(env, s.org_id, s.box_provider ?? undefined);
    const sandbox = await api.getSandbox(boxId);
    if (!["archived", "stopped"].includes(String(sandbox.state)) || !isSize(sandbox.type) || sandbox.type === setting.machineType) return;
    await api.resume(boxId, { type: setting.machineType, ttlSeconds: SESSION_LIFETIME_SECONDS });
    console.log(`runtime ${s.id.slice(0, 8)}: waking on ${setting.machineType} (was ${sandbox.type})`);
  } catch (e) {
    console.log(`runtime ${s.id.slice(0, 8)}: could not wake on ${setting.machineType}: ${e instanceof BoatError ? e.code : e instanceof Error ? e.message.slice(0, 120) : e}`);
  }
}

/** After a create or a wake: the size Boat says the box is on, kept on the session and in its spans. Best effort. */
export async function noteSize(env: RuntimeEnv, s: Session, boxId: string): Promise<void> {
  if (!onBoat({ ...s, box_id: boxId })) return;
  try {
    const sandbox = await (await resizeDeps.boat(env, s.org_id, s.box_provider ?? undefined)).getSandbox(boxId);
    if (isSize(sandbox.type)) await recordSize(env, s, boxId, sandbox.type);
  } catch (e) {
    console.error(`runtime ${s.id.slice(0, 8)}: could not read the machine size`, e instanceof Error ? e.message.slice(0, 120) : e);
  }
}

/** GET /dorks/:id/machine: the size the box is on, how far it may grow, the time and Boat cost on each size, and its resizes. */
export async function machineView(env: RuntimeEnv, s: Session) {
  const setting = await growSettingOf(env, s);
  const policy = setting ? growPolicy(setting, null) : null;
  const { results: spans } = await env.DB.prepare("select size, started_at, ended_at from runtime_machine_spans where session_id = ? order by started_at")
    .bind(s.id)
    .all<{ size: string; started_at: number; ended_at: number | null }>();
  const raw = s.box_id ? await d1Store(env).get(`sandbox:${s.box_id}`) : null;
  let history: HistoryEntry[] = [];
  try {
    history = raw ? ((JSON.parse(raw) as { history?: HistoryEntry[] }).history ?? []) : [];
  } catch {
    history = [];
  }
  return {
    size: isSize(s.machine_size) ? s.machine_size : null,
    max: policy?.enabled ? policy.max : null,
    usage: usageBySize(
      spans.flatMap((p) => (isSize(p.size) ? [{ size: p.size, startedAt: p.started_at, endedAt: p.ended_at }] : [])),
      Date.now(),
    ),
    resizes: history
      .slice(-20)
      .reverse()
      .map((h) => ({ at: h.at, from: h.from, to: h.to, direction: h.direction, reason: h.reason, ok: h.ok, ...(h.ms !== undefined ? { ms: h.ms } : {}) })),
  };
}
