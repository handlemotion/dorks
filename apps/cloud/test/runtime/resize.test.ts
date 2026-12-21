// Grow on demand (src/runtime/resize.ts): the resize of a worker's box as the Worker carries it out, on an in-memory SQLite D1 with
// every migration applied and a fake Boat that behaves as the real API did on 2026-12-12 (a stop archives the sandbox; a resume on
// another size is a new machine; a resume on the same size hands the same machine back; a size outside the plan is a 403).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test, vi } from "vite-plus/test";
import { RESIZES_PER_DAY } from "@dorks/core/resize";
import { BoatError, type BoatApi, type Size } from "@dorks/core/theseus";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
const { dispatch, getSession } = await import("../../src/runtime/lifecycle.ts");
const { machineView, performResize, requestResize, resizeConfigOf, resizeDeps, resizeFrame, resizingOf, shrinkOnWake } = await import("../../src/runtime/resize.ts");

const BOX = "bx_23456789";
const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
let db: DatabaseSync;
let env: never;
let boat: ReturnType<typeof fakeBoat>;
let told: Record<string, unknown>[];
let started: string[];
let jobs: string[];
/** What the bridge answers a checkpoint with; null: a bridge that never answers. */
let bridge: { turn: boolean } | null;

function fakeBoat(type: Size) {
  const b = {
    type,
    state: "ready" as string,
    plan: ["small", "default", "large"] as Size[],
    limitsReadable: true,
    startsLeft: 60,
    calls: [] as string[],
    api: {
      getSandbox: async () => {
        if (b.state === "archiving") b.state = "archived";
        else if (b.state === "provisioned") b.state = "ready";
        return { id: BOX, state: b.state, type: b.type, memoryGB: { small: 4, default: 8, large: 16, xlarge: 32 }[b.type], vcpu: 2, stop: null };
      },
      stop: async () => {
        b.calls.push("stop");
        b.state = "archiving";
        return { operation: { id: "stop_1", status: "pending" } };
      },
      resume: async (_id: string, opts?: { type?: Size }) => {
        b.calls.push(`resume ${opts?.type ?? "same"}`);
        if (opts?.type && !b.plan.includes(opts.type)) throw new BoatError({ status: 403, code: "machine_class_plan_required", message: `Your plan does not include ${opts.type} machines.` });
        if (opts?.type && opts.type !== b.type) {
          b.type = opts.type;
          b.state = "provisioned";
          return { sandbox: null, sameMachine: false };
        }
        const warm = b.state === "archived";
        b.state = "ready";
        return { sandbox: null, sameMachine: warm };
      },
      limits: async () => {
        if (!b.limitsReadable) throw new BoatError({ status: 403, code: "forbidden", message: "this key cannot read limits" });
        return {
          canStart: true,
          starts: { minute: { remaining: 12 }, hour: { remaining: b.startsLeft }, day: { remaining: 200 } },
          nextStartDollars: 0,
          machineTypes: (["small", "default", "large", "xlarge"] as Size[]).map((t) => ({
            type: t,
            available: b.plan.includes(t),
            reason: b.plan.includes(t) ? null : "Needs the $100/month plan or higher.",
          })),
        };
      },
    } as unknown as BoatApi,
  };
  return b;
}

const session = async () => (await getSession(env, "d1"))!;
const mark = async () => JSON.parse(((await session()) as { resizing?: string | null }).resizing ?? "null") as Record<string, unknown> | null;
const job = () =>
  db.prepare("select id, session_id, gen, box_id, kind, done_at from runtime_jobs where kind = 'resize' order by created_at desc limit 1").get() as {
    id: string;
    session_id: string;
    gen: number;
    box_id: string;
  };
const build = (machineType: Size, max: Size | null = null, on = 1) =>
  db.prepare("update builds set machine_type = ?, max_machine_type = ?, grow_on_demand = ? where id = 'b1'").run(machineType, max, on);

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const f of readdirSync(dir)
    .filter((n) => n.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(dir + f, "utf8"));
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (db.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  env = { DB: { prepare: (sql: string) => stmt(sql), batch: async (ss: ReturnType<typeof stmt>[]) => Promise.all(ss.map((s) => s.run())) } } as never;
  db.prepare("insert into builds (id, org_id, name, machine_type, spec_hash, created_at, updated_at) values ('b1', 'org1', 'api', 'small', 'h', 0, 0)").run();
  db.prepare(
    "insert into runtime_sessions (id, org_id, title, state, box_id, box_provider, build_id, machine_size, created_at, last_activity_at) values ('d1', 'org1', 'Worker', 'working', ?, 'teams', 'b1', 'small', 0, 0)",
  ).run(BOX);
  boat = fakeBoat("small");
  told = [];
  started = [];
  jobs = [];
  bridge = { turn: true };
  resizeDeps.boat = async () => boat.api;
  resizeDeps.box = async () => ({ resume: async (id: string) => void started.push(id) }) as never;
  resizeDeps.sleep = async () => {};
  resizeDeps.jobs = async (_env, ids) => void jobs.push(...ids);
  resizeDeps.tell = async (_env, s, _cid, frame) => {
    told.push(frame);
    // The bridge answers a checkpoint through its state route (src/runtime/bridge.ts applyFrames).
    if (frame.t === "checkpoint" && bridge) await resizeFrame(env, await session(), { t: "checkpointed", turn: bridge.turn });
    void s;
  };
});

test("a grow: the session is marked, the bridge checkpoints, the box stops and comes back bigger, and the mark stays until the bridge is ready", async () => {
  const reply = await requestResize(env, await session(), { direction: "grow", reason: "low_memory", detail: "13.3% of RAM available", urgent: true });
  assert.deepEqual(reply, { action: "resizing", to: "default" });
  // Planned only: nothing has touched the box yet. The session carries the mark, the chat its one line, and the job is queued.
  assert.deepEqual(boat.calls, []);
  assert.deepEqual(resizingOf(await session()), { direction: "grow", from: "small", to: "default", since: (await mark())!.since });
  assert.equal((await session()).state, "working");
  assert.equal(jobs.length, 1);
  assert.ok(db.prepare("select 1 from runtime_timers where session_id = 'd1' and name = 'watchdog'").get());

  await performResize(env, job());
  assert.deepEqual(told[0], { t: "checkpoint", direction: "grow", to: "default" });
  assert.deepEqual(boat.calls, ["stop", "resume default"]);
  // A new machine: the bridge is started on it and asked to say ready. Until it does, the chat keeps its line.
  assert.deepEqual(started, [BOX]);
  assert.equal(told.at(-1)!.t, "fetch_configure");
  assert.equal((await session()).machine_size, "default");
  assert.equal((await mark())!.resumed, true);
  assert.equal((await mark())!.turn, true);
  assert.ok(resizingOf(await session()));

  await resizeFrame(env, await session(), { t: "ready" });
  assert.equal(await mark(), null);
  assert.equal((await dispatch(env, "d1", { t: "agent_ready" }))?.state, "working"); // the turn was never ended
  const spans = db.prepare("select size, ended_at is null as open from runtime_machine_spans where session_id = 'd1' order by started_at, rowid").all();
  assert.deepEqual(
    spans.map((s) => ({ ...s })),
    [{ size: "default", open: 1 }],
  );
});

test("a ready from the old bridge, before the box has come back, does not end the resize", async () => {
  await requestResize(env, await session(), { direction: "grow", reason: "low_memory" });
  await resizeFrame(env, await session(), { t: "ready" });
  assert.ok(await mark());
});

test("a message sent during the resize waits in the outbox and does not supersede it", async () => {
  await requestResize(env, await session(), { direction: "grow", reason: "oom_kill", urgent: true });
  db.prepare("update runtime_sessions set state = 'idle' where id = 'd1'").run();
  const gen = (await session()).op_gen;
  // Idle + a message normally bumps the generation (cancel_pause), which would skip the resize job with the box stopped.
  const r = await dispatch(env, "d1", { t: "user_message" }, { queued: true, command: { cid: "m1", body: JSON.stringify({ t: "user_message", id: "m1", text: "also run the linter" }), by: "u1" } });
  assert.equal(r?.state, "working");
  assert.equal((await session()).op_gen, gen);
  assert.equal(job().gen, gen);
  await performResize(env, job());
  assert.deepEqual(boat.calls, ["stop", "resume default"]);
  // Still queued and unacked: the bridge takes it once it is ready on the new machine, after the turn it carries on with.
  assert.equal((await session()).queued, 1);
  assert.ok(db.prepare("select 1 from runtime_command_outbox where cid = 'm1'").get());
  await resizeFrame(env, await session(), { t: "ready" });
  const ready = await dispatch(env, "d1", { t: "agent_ready" });
  assert.ok(ready?.effects.includes("deliver_outbox"));
});

test("the Boat plan: a size it lacks is skipped before anything stops, and the top of the plan is the end", async () => {
  build("small", "xlarge");
  const cfg = await resizeConfigOf(env, await session());
  assert.deepEqual(cfg, { enabled: true, size: "small", min: "small", max: "large" });
  // A heavy step that wants more than the plan has gets the largest size the plan includes.
  const reply = await requestResize(env, await session(), { direction: "grow", reason: "heavy_step", minMemoryGB: 32, step: { tool: "Bash", command: "pnpm -r test" } });
  assert.deepEqual(reply, { action: "resizing", to: "large" });
  await performResize(env, job());
  await resizeFrame(env, await session(), { t: "ready" });
  assert.deepEqual(boat.calls, ["stop", "resume large"]);
  boat.calls.length = 0;
  const top = await requestResize(env, await session(), { direction: "grow", reason: "low_memory", urgent: true });
  assert.equal(top.action, "refused");
  assert.equal(top.reason, "at_max");
  assert.deepEqual(boat.calls, []);
  assert.equal(await mark(), null);
});

test("refused without touching the box: off for the build, a build already at the plan's top, enough memory, a shrink, a sleeping worker", async () => {
  const ask = { direction: "grow" as const, reason: "low_memory" };
  build("small", null, 0);
  assert.equal((await requestResize(env, await session(), ask)).reason, "off");
  assert.deepEqual(await resizeConfigOf(env, await session()), { enabled: false, size: "small", min: "small", max: "small" });
  build("large");
  db.prepare("update runtime_sessions set machine_size = 'large' where id = 'd1'").run();
  const top = await requestResize(env, await session(), ask);
  assert.equal(top.reason, "size_unavailable");
  assert.match(top.message!, /xlarge: Needs the \$100\/month plan/);
  build("small");
  db.prepare("update runtime_sessions set machine_size = 'default' where id = 'd1'").run();
  assert.equal((await requestResize(env, await session(), { ...ask, reason: "heavy_step", minMemoryGB: 8 })).reason, "already");
  assert.equal((await requestResize(env, await session(), { direction: "shrink", reason: "idle" })).reason, "hold");
  db.prepare("update runtime_sessions set state = 'idle' where id = 'd1'").run();
  assert.equal((await requestResize(env, await session(), ask)).reason, "idle");
  db.prepare("update runtime_sessions set state = 'sleeping' where id = 'd1'").run();
  assert.equal((await requestResize(env, await session(), ask)).reason, "not_running");
  assert.deepEqual(boat.calls, []);
  assert.equal(jobs.length, 0);
});

test("Boat refuses the size at resume time: the same machine comes back, the bridge is told to carry on, nothing is started twice", async () => {
  build("small", "xlarge");
  boat.limitsReadable = false; // the plan could not be read, so the refusal only comes from the resume itself
  boat.plan = ["small"];
  const reply = await requestResize(env, await session(), { direction: "grow", reason: "low_memory", urgent: true });
  assert.deepEqual(reply, { action: "resizing", to: "default" });
  await performResize(env, job());
  assert.deepEqual(boat.calls, ["stop", "resume default", "resume same"]);
  assert.deepEqual(told.at(-1), { t: "restore", resized: false, size: "small" });
  assert.deepEqual(started, []);
  assert.equal(await mark(), null); // no ready will come: the bridge never stopped
  assert.equal((await session()).machine_size, "small");
  const view = await machineView(env, await session());
  assert.equal(view.resizes[0]?.ok, false);
});

test("the per-day budget and Boat's start limits stop a resize before it begins", async () => {
  const ask = { direction: "grow" as const, reason: "oom_kill", urgent: true };
  boat.startsLeft = 4;
  const short = await requestResize(env, await session(), ask);
  assert.equal(short.reason, "start_limit");
  boat.startsLeft = 60;
  const now = Date.now();
  const history = Array.from({ length: RESIZES_PER_DAY }, (_, i) => ({ at: now - (i + 1) * 900_000, from: "small", to: "default", direction: "grow", reason: "low_memory", ok: true, ms: 9600 }));
  db.prepare("insert or replace into runtime_resize_state (key, value, updated_at) values (?, ?, 0)").run(
    `sandbox:${BOX}`,
    JSON.stringify({ v: 1, sandboxId: BOX, op: null, lastOp: null, history, holdUntil: null, handled: [] }),
  );
  const spent = await requestResize(env, await session(), ask);
  assert.equal(spent.action, "refused");
  assert.equal(spent.reason, "daily_budget");
  assert.ok(spent.retryAfterSec! > 0);
  assert.deepEqual(boat.calls, []);
});

test("a Stop during the resize supersedes it: the mark goes, and a later resize starts clean", async () => {
  await requestResize(env, await session(), { direction: "grow", reason: "low_memory" });
  const resize = job();
  await dispatch(env, "d1", { t: "sleep" }); // Stop session: a pause job on a new generation
  assert.notEqual((await session()).op_gen, resize.gen);
  await performResize(env, resize);
  assert.deepEqual(boat.calls, []);
  assert.equal(await mark(), null);
});

test("a second attempt of the job carries on with the same resize and never asks for another", async () => {
  await requestResize(env, await session(), { direction: "grow", reason: "low_memory", urgent: true });
  // The first attempt dies after the stop was asked for (the Worker was evicted): theseus kept the phase on D1.
  const stop = boat.api.stop;
  boat.api.getSandbox = ((get) => async (id: string) => {
    if (boat.state === "archiving" && boat.calls.length === 1 && !died) throw ((died = true), new Error("evicted"));
    return get(id);
  })(boat.api.getSandbox);
  let died = false;
  await assert.rejects(performResize(env, job()), /evicted/);
  assert.deepEqual(boat.calls, ["stop"]);
  assert.ok(await mark());
  await performResize(env, job());
  assert.deepEqual(boat.calls, ["stop", "resume default"]);
  assert.equal(told.filter((f) => f.t === "checkpoint").length, 1);
  void stop;
});

test("a worker that grew wakes on its build's size; Boat refusing the smaller size is not an error", async () => {
  boat.type = "default";
  boat.state = "archived";
  await shrinkOnWake(env, await session(), BOX);
  assert.deepEqual(boat.calls, ["resume small"]);
  assert.equal(boat.type, "small");
  // On the build's size already: a plain wake, which may get the same machine back.
  boat.state = "archived";
  boat.calls.length = 0;
  await shrinkOnWake(env, await session(), BOX);
  assert.deepEqual(boat.calls, []);
  boat.type = "large";
  boat.api.resume = async () => {
    throw new BoatError({ status: 409, code: "type_too_small", message: "The disk does not fit a small machine." });
  };
  await shrinkOnWake(env, await session(), BOX);
});

test("machine usage: the time and cost on each size, and the resizes", async () => {
  const h = 3600_000;
  const now = Date.now();
  const span = db.prepare("insert into runtime_machine_spans (id, org_id, session_id, box_id, size, started_at, ended_at) values (?, 'org1', 'd1', ?, ?, ?, ?)");
  span.run("s1", BOX, "small", now - 3 * h, now - h);
  span.run("s2", BOX, "default", now - h, null);
  db.prepare("update runtime_sessions set machine_size = 'default' where id = 'd1'").run();
  db.prepare("insert or replace into runtime_resize_state (key, value, updated_at) values (?, ?, 0)").run(
    `sandbox:${BOX}`,
    JSON.stringify({ history: [{ at: now - h, from: "small", to: "default", direction: "grow", reason: "low_memory", ok: true, ms: 9600 }] }),
  );
  const view = await machineView(env, await session());
  assert.equal(view.size, "default");
  assert.equal(view.max, "default");
  assert.deepEqual(
    view.usage.map((u) => [u.size, Math.round(u.seconds / 60), Number(u.dollars.toFixed(3))]),
    [
      ["small", 120, 0.036],
      ["default", 60, 0.036],
    ],
  );
  assert.deepEqual(view.resizes, [{ at: now - h, from: "small", to: "default", direction: "grow", reason: "low_memory", ok: true, ms: 9600 }]);
});
