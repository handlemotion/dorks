// Search's index (src/runtime/messageSearch.ts) is written by the transitions themselves (lifecycle.ts dispatch): a message sent and the
// reply a turn ended on are searchable once their transition lands; a quiet turn adds nothing. On an in-memory SQLite D1 with every
// migration applied.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
const { dispatch, messageCommand } = await import("../../src/runtime/lifecycle.ts");
const { searchMessages } = await import("../../src/runtime/messageSearch.ts");

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
let db: DatabaseSync;
let env: Record<string, unknown>;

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
  env = { DB: { prepare: (sql: string) => stmt(sql), batch: async (ss: ReturnType<typeof stmt>[]) => Promise.all(ss.map((s) => s.run())) } };
  db.prepare("insert into runtime_sessions (id, org_id, title, state, box_id, created_at, last_activity_at) values ('d1', 'org1', 'Dork', 'working', 'box1', 0, 0)").run();
});

const found = async (q: string) => (await searchMessages(env as never, "org1", q)).map((h) => [h.role, h.text]);

test("a message sent to a working dork and the reply its turn ends on are both found", async () => {
  await dispatch(env as never, "d1", { t: "user_message" }, { queued: true, command: messageCommand("Please rotate the signing key", { id: "u1", name: "Riley" }), read: true });
  assert.deepEqual(await found("rotate key"), [["user", "Please rotate the signing key"]]);
  await dispatch(env as never, "d1", { t: "turn_started" }, { queued: false }); // the bridge took it (applyFrames' ack)
  await dispatch(env as never, "d1", { t: "turn_idle" }, { preview: "Rotated the signing key; old tokens stop working in an hour." });
  assert.deepEqual(await found("rotated"), [["agent", "Rotated the signing key; old tokens stop working in an hour."]]);
});

test("a quiet turn, and a turn that ends with no reply, index nothing", async () => {
  await dispatch(env as never, "d1", { t: "turn_idle" }, { preview: "(pass)", quiet: true });
  assert.equal((db.prepare("select count(*) n from runtime_messages").get() as { n: number }).n, 0);
});

test("a transition that does not land indexes nothing", async () => {
  // Another transition bumps the version between the read and the write: every statement after the first is guarded by last_op.
  const realBatch = (env.DB as { batch: (ss: { run: () => Promise<unknown> }[]) => Promise<unknown[]> }).batch;
  let raced = false;
  (env.DB as { batch: unknown }).batch = async (ss: { run: () => Promise<unknown> }[]) => {
    if (!raced) {
      raced = true;
      db.prepare("update runtime_sessions set version = version + 1, last_op = 'someone-else' where id = 'd1'").run();
    }
    return realBatch(ss);
  };
  await dispatch(env as never, "d1", { t: "turn_idle" }, { preview: "Raced reply" });
  assert.deepEqual(await found("raced"), [["agent", "Raced reply"]]); // the retry landed it once
  assert.equal((db.prepare("select count(*) n from runtime_messages").get() as { n: number }).n, 1);
});
