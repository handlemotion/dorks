// A turn that dies is never silent (docs/turn-recovery.md): when the bridge gives a dead turn up, or the box is lost under a running
// turn, the session goes to error with the reason in plain words and stays there after its box is paused, and its coordinator is told
// once. On an in-memory SQLite D1 with every migration applied.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
const { dispatch, getSession } = await import("../../src/runtime/lifecycle.ts");
const { applyFrames } = await import("../../src/runtime/bridge.ts");
const { reportDeath } = await import("../../src/runtime/crew.ts");
const { failLostTurns, TURN_LOST_MS } = await import("../../src/runtime/timers.ts");

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
let db: DatabaseSync;
let env: never;
const MIN = 60_000;
const OOM = "The turn died: it ran out of memory during a typecheck. It was restarted twice and died again.";
const died = { t: "agent_exited", code: null, stderrTail: "", signal: "SIGKILL", death: { cause: "out_of_memory", signal: "SIGKILL", kind: "typecheck", oomKills: 1, attempts: 2 } };

const session = async (id = "w1") => (await getSession(env, id))!;
const fail = async (frame: Record<string, unknown> = died) => applyFrames(env, (await session()) as never, [frame as never]);
/** What the coordinator was sent: the notifies in its outbox. */
const told = () => (db.prepare("select body from runtime_command_outbox where session_id = 'n1' order by rowid").all() as { body: string }[]).map((r) => (JSON.parse(r.body) as { text: string }).text);
/** The death report is sent after the transition (waitUntil in production): let it land. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
};

afterEach(settle); // a report still on its way belongs to the test that caused it

beforeEach(() => {
  const mine = (db = new DatabaseSync(":memory:"));
  for (const f of readdirSync(dir)
    .filter((n) => n.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(dir + f, "utf8"));
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (mine.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: mine.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(mine.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  env = {
    DB: { prepare: (sql: string) => stmt(sql), batch: async (ss: ReturnType<typeof stmt>[]) => Promise.all(ss.map((s) => s.run())) },
    RUNTIME_JOBS: { sendBatch: async () => {}, send: async () => {} },
  } as never;
  db.prepare("insert into builds (id, org_id, name, machine_type, spec_hash, created_at, updated_at) values ('b1', 'org1', 'api', 'small', 'h', 0, 0)").run();
  const add = db.prepare(
    "insert into runtime_sessions (id, org_id, title, state, box_id, box_provider, build_id, machine_size, mode, parent_id, started_by_session, repo, branch, created_at, last_activity_at, bridge_connected_at) values (?, 'org1', ?, ?, ?, 'teams', 'b1', 'small', ?, ?, ?, ?, ?, 0, 0, 1)", // a bridge has connected: these boxes started
  );
  add.run("n1", "Dove", "sleeping", "bx_nerd", "nerd", null, null, null, null);
  add.run("w1", "Fix the login test", "working", "bx_worker", "connect", "n1", "n1", "acme/app", "agent/fix");
});

test("a turn the bridge gave up fails the session with the reason, and the reason stays after the box is paused", async () => {
  await fail();
  assert.equal((await session()).state, "error");
  assert.equal((await session()).last_error, OOM);
  // The failure pauses the box. That used to turn the error into "sleeping" and hide why.
  const paused = await dispatch(env, "w1", { t: "paused" });
  assert.equal(paused?.state, "error");
  assert.equal((await session()).state, "error");
  assert.equal((await session()).last_error, OOM);
  // The next message still wakes it.
  const woken = await dispatch(env, "w1", { t: "user_message" }, { queued: true });
  assert.equal(woken?.state, "waking");
});

test("its coordinator is told once, with the reason and how to carry on", async () => {
  await fail();
  await settle();
  const [text, ...more] = told();
  assert.deepEqual(more, []);
  assert.match(text!, /Your worker "Fix the login test" \(id w1\) stopped with an error: its turn did not finish · acme\/app @ agent\/fix/);
  assert.ok(text!.includes(OOM));
  assert.match(text!, /not asleep/);
  assert.match(text!, /dork_send/);
  // A second look at the same failure (a retried frame, the tick) says nothing new.
  await reportDeath(env, "w1", OOM);
  assert.equal(told().length, 1);
  assert.notEqual((await session("n1")).state, "sleeping"); // the coordinator is woken for it
});

test("an exit with no diagnosis still names its signal or code", async () => {
  await fail({ t: "agent_exited", code: null, stderrTail: "", signal: "SIGTERM" });
  assert.equal((await session()).last_error, "The agent stopped unexpectedly (SIGTERM).");
  db.prepare("update runtime_sessions set state = 'working', last_error = null where id = 'w1'").run();
  await fail({ t: "agent_exited", code: 3, stderrTail: "" });
  assert.equal((await session()).last_error, "The agent stopped unexpectedly (exit code 3).");
});

test("a worker with no coordinator, or one that failed with nothing in hand, tells nobody", async () => {
  db.prepare("update runtime_sessions set parent_id = null where id = 'w1'").run();
  await fail();
  await settle();
  assert.deepEqual(told(), []);
  db.prepare("update runtime_sessions set parent_id = 'n1', state = 'idle', last_error = null where id = 'w1'").run();
  await fail(); // the agent died between turns: no turn was lost
  await settle();
  assert.equal((await session()).state, "error");
  assert.deepEqual(told(), []);
});

test("a restarted turn is no failure", async () => {
  await applyFrames(env, (await session()) as never, [{ t: "turn_recovered", death: died.death, attempt: 1, max: 2 } as never]);
  assert.equal((await session()).state, "working");
  assert.equal((await session()).last_error, null);
  await settle();
  assert.deepEqual(told(), []);
});

test("a box that stays silent under a running turn, through a restart of its bridge, fails the turn", async () => {
  const now = 100 * MIN;
  const seen = (seenAgo: number, kickedAgo: number | null) =>
    db
      .prepare("update runtime_sessions set state = 'working', last_error = null, bridge_seen_at = ?, bridge_kicked_at = ? where id = 'w1'")
      .run(now - seenAgo, kickedAgo === null ? null : now - kickedAgo);
  assert.equal(TURN_LOST_MS, 15 * MIN);
  seen(10 * MIN, 5 * MIN); // silent, kicked, but not for long enough
  assert.equal(await failLostTurns(env, now), 0);
  seen(20 * MIN, null); // silent, never kicked: the kick comes first
  assert.equal(await failLostTurns(env, now), 0);
  seen(20 * MIN, 5 * MIN);
  db.prepare("update runtime_sessions set resizing = '{}' where id = 'w1'").run(); // a resize has its own watchdog
  assert.equal(await failLostTurns(env, now), 0);
  db.prepare("update runtime_sessions set resizing = null where id = 'w1'").run();
  assert.equal(await failLostTurns(env, now), 1);
  assert.equal((await session()).state, "error");
  assert.equal((await session()).last_error, "The turn died: the machine stopped responding. Nothing was heard from it for 15 minutes, and starting its bridge again did not bring it back.");
  await settle();
  assert.equal(told().length, 1);
  assert.equal(await failLostTurns(env, now), 0);
});

test("a worker that dies on a direct owner prompt holds its report instead of waking its coordinator", async () => {
  db.prepare("insert into runtime_command_outbox (cid, session_id, org_id, body, by, created_at) values ('u1-msg', 'w1', 'org1', ?, 'u1', 10)").run(
    JSON.stringify({ t: "user_message", id: "u1-msg", text: "She takes a bit to end call too", by: { id: "u1", name: "Owner" } }),
  );
  await fail();
  await settle();
  assert.deepEqual(told(), []);
  assert.equal((await session("n1")).state, "sleeping");
  const held = db.prepare("select text from crew_held_reports where nerd_id = 'n1'").all() as { text: string }[];
  assert.equal(held.length, 1);
  assert.match(held[0]!.text, /Stopped with an error:/);
});
