// A box wakes with its bridge still running, so the message that woke it can start a turn before the bridge says ready. The session
// must read working for that whole turn: read as idle, its sleep timer paused the box in the middle of it. On an in-memory SQLite D1
// with every migration applied.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
const { getSession } = await import("../../src/runtime/lifecycle.ts");
const { applyFrames } = await import("../../src/runtime/bridge.ts");

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
let db: DatabaseSync;
let env: never;

const session = async () => (await getSession(env, "w1"))!;
const frames = async (...f: Record<string, unknown>[]) => applyFrames(env, (await session()) as never, f as never);
const timers = () => (db.prepare("select name from runtime_timers where session_id = 'w1'").all() as { name: string }[]).map((t) => t.name);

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
  db.prepare("insert into runtime_sessions (id, org_id, title, state, box_id, queued, created_at, last_activity_at) values ('w1', 'org1', 'Worker', 'waking', 'bx_1', 1, 0, 0)").run(); // as a message leaves a sleeping one
});

test("a message taken before ready keeps the session working, with no sleep timer, until its turn ends", async () => {
  await frames({ t: "ack", id: "message-0000000001" });
  await frames({ t: "turn_started" });
  await frames({ t: "ack", id: "cfg-1" }, { t: "ready" });
  assert.equal((await session()).state, "working");
  assert.deepEqual(timers(), []);
  await frames({ t: "turn_idle" });
  assert.equal((await session()).state, "idle");
  assert.deepEqual(timers(), ["sleep"]);
});

test("the same when every frame arrives in one batch", async () => {
  await frames({ t: "ack", id: "message-0000000001" }, { t: "turn_started" }, { t: "ack", id: "cfg-1" }, { t: "ready" });
  assert.equal((await session()).state, "working");
  assert.deepEqual(timers(), []);
});

test("the same when the ack and ready arrive before the agent says its turn started", async () => {
  await frames({ t: "ack", id: "message-0000000001" }, { t: "ack", id: "cfg-1" }, { t: "ready" });
  await frames({ t: "turn_started" });
  assert.equal((await session()).state, "working");
  assert.deepEqual(timers(), []);
});
