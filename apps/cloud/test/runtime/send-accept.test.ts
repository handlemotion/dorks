// A sent message is accepted once its transition has landed (src/runtime/lifecycle.ts dispatch, Patch.defer): the command is in the
// outbox when the request answers, and its append to the session's command stream goes on after. Commands still reach the stream
// in the order they were accepted. On an in-memory SQLite D1 with every migration applied, and an in-memory s2.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test, vi } from "vite-plus/test";
import { ACCOUNT_URL, BASIN_URL, FakeS2, ROOT } from "../realtime/fake-s2.ts";

/** What the transitions left to run after the response. */
const afterResponse: Promise<unknown>[] = [];
vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: (p: Promise<unknown>) => void afterResponse.push(p) }));
const { dispatch, getSession, messageCommand, sendCommands } = await import("../../src/runtime/lifecycle.ts");
const { realtimeFromEnv } = await import("../../src/realtime/index.ts");
const { sessionStreams } = await import("../../src/realtime/names.ts");
const { laps } = await import("../../src/runtime/serverTiming.ts");

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
const BASIN = "b";
let db: DatabaseSync;
let env: Record<string, unknown>;
let fake: FakeS2;
/** Appends to the command stream wait on these, in the order they were asked for; none: they go through. */
let held: (() => void)[] | null;
const realFetch = globalThis.fetch;

beforeEach(async () => {
  db = new DatabaseSync(":memory:");
  for (const f of readdirSync(dir)
    .filter((n) => n.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(dir + f, "utf8"));
  const reads = (sql: string) => /^\s*select/i.test(sql);
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (db.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
    // As D1's batch answers: a statement's rows, or what it changed.
    inBatch: async () =>
      reads(sql) ? { results: db.prepare(sql).all(...(binds as never[])), meta: { changes: 0 } } : { meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } },
  });
  fake = new FakeS2();
  held = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const commands = init?.method === "POST" && decodeURIComponent(String(input)).endsWith("commands/records");
    if (commands && held) await new Promise<void>((go) => held!.push(go));
    return fake.fetch(input, init);
  }) as typeof fetch;
  env = {
    DB: {
      prepare: (sql: string) => stmt(sql),
      batch: async (ss: ReturnType<typeof stmt>[]) => {
        const out = [];
        for (const s of ss) out.push(await s.inBatch());
        return out;
      },
    },
    RUNTIME_JOBS: { sendBatch: async () => {} },
    S2_ACCESS_TOKEN: ROOT,
    S2_BASIN: BASIN,
    S2_ACCOUNT_URL: ACCOUNT_URL,
    S2_BASIN_URL: BASIN_URL,
  };
  db.prepare("insert into runtime_sessions (id, org_id, title, state, box_id, created_at, last_activity_at) values ('d1', 'org1', 'Dork', 'idle', 'box1', 0, 0)").run();
  await realtimeFromEnv(env as never)!.openSession("org1", "d1");
  afterResponse.length = 0;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** The cids on the session's command stream, in stream order. */
const onStream = () => (fake.streams.get(`${BASIN}/${sessionStreams("org1", "d1").commands}`)?.records ?? []).map((r) => r.headers.find(([k]) => k === "id")?.[1]);
const outbox = () =>
  (db.prepare("select cid, sent_at is not null as sent from runtime_command_outbox order by created_at, rowid").all() as { cid: string; sent: number }[]).map((r) => ({ cid: r.cid, sent: r.sent }));
const send = (cid: string, patch: Record<string, unknown> = {}) =>
  dispatch(env as never, "d1", { t: "user_message" }, { queued: true, read: true, command: messageCommand("hello " + cid, { id: "u1", name: "Riley" }, { cid }), ...patch });
const settle = async () => {
  while (afterResponse.length) await afterResponse.shift();
};

test("a deferred message is accepted before it is appended; the append follows", async () => {
  held = [];
  const r = await send("message-0000000001", { defer: true });
  assert.equal(r?.state, "working");
  // The request can answer: the message is durable, and nothing has reached the stream yet.
  assert.deepEqual(outbox(), [{ cid: "message-0000000001", sent: 0 }]);
  assert.deepEqual(onStream(), []);
  await vi.waitFor(() => assert.equal(held!.length, 1));
  held.shift()!();
  await settle();
  assert.deepEqual(onStream(), ["message-0000000001"]);
  assert.deepEqual(outbox(), [{ cid: "message-0000000001", sent: 1 }]);
});

test("a message to a sleeping session is accepted the same way: the box's wake does not hold the answer", async () => {
  db.prepare("update runtime_sessions set state = 'sleeping' where id = 'd1'").run();
  held = [];
  const r = await send("message-0000000001", { defer: true });
  assert.equal(r?.state, "waking");
  assert.deepEqual(r?.effects.includes("resume_box"), true);
  assert.deepEqual(outbox(), [{ cid: "message-0000000001", sent: 0 }]);
  assert.equal((db.prepare("select count(*) n from runtime_jobs where kind = 'resume'").get() as { n: number }).n, 1);
  held.shift()?.();
  held = null;
});

test("without defer the transition still waits for the append", async () => {
  await send("message-0000000001");
  assert.deepEqual(onStream(), ["message-0000000001"]);
  assert.deepEqual(outbox(), [{ cid: "message-0000000001", sent: 1 }]);
});

test("messages accepted back to back reach the stream in that order, even when the first one's append is slow", async () => {
  held = [];
  await send("message-0000000001", { defer: true });
  await vi.waitFor(() => assert.equal(held!.length, 1)); // the first append is in flight
  const first = held.shift()!;
  held = null; // the second's goes straight through
  await send("message-0000000002", { defer: true });
  await vi.waitFor(() => assert.deepEqual(onStream(), ["message-0000000001", "message-0000000002"])); // the second brought the first ahead of it
  first();
  await settle();
  // The first's own append landed too: a duplicate, which the bridge consumes once (packages/shared s2Writer).
  assert.deepEqual(onStream(), ["message-0000000001", "message-0000000002", "message-0000000001"]);
  assert.deepEqual(outbox(), [
    { cid: "message-0000000001", sent: 1 },
    { cid: "message-0000000002", sent: 1 },
  ]);
});

test("a message sent while a turn runs goes to the agent at once, ahead of what waits in the queue", async () => {
  // Enter in the composer while the agent works: the message steers the running turn (the bridge writes it in mid-turn), it is not queued.
  db.prepare("update runtime_sessions set state = 'working', queued = 0 where id = 'd1'").run();
  db.prepare("insert into runtime_queued_messages (id, session_id, org_id, text, created_at, position) values ('q1', 'd1', 'org1', 'later', 0, 1)").run();
  const r = await send("message-0000000001");
  assert.equal(r?.state, "working");
  assert.equal(r?.effects.includes("release_queue"), false);
  assert.deepEqual(onStream(), ["message-0000000001"]);
  assert.deepEqual(outbox(), [{ cid: "message-0000000001", sent: 1 }]);
  // The queued message still waits for the turn to end.
  assert.deepEqual(
    db
      .prepare("select id from runtime_queued_messages where session_id = 'd1'")
      .all()
      .map((q) => (q as { id: string }).id),
    ["q1"],
  );
});

test("the cron's resend appends a session's unsent commands oldest first", async () => {
  for (const [i, cid] of ["message-0000000001", "message-0000000002", "message-0000000003"].entries())
    db.prepare("insert into runtime_command_outbox (cid, session_id, org_id, body, by, created_at) values (?, 'd1', 'org1', '{}', 'u1', ?)").run(cid, i);
  await sendCommands(env as never, ["message-0000000003"]);
  assert.deepEqual(onStream(), ["message-0000000001", "message-0000000002", "message-0000000003"]);
  assert.deepEqual(
    outbox().map((o) => o.sent),
    [1, 1, 1],
  );
  await sendCommands(env as never, ["message-0000000003"]); // all sent: nothing more
  assert.equal(onStream().length, 3);
});

test("a row the caller read a moment ago saves the read; a stale one is read again", async () => {
  const row = (await getSession(env as never, "d1"))!;
  const prepared: string[] = [];
  const real = env.DB as { prepare: (sql: string) => unknown };
  env.DB = { ...real, prepare: (sql: string) => (prepared.push(sql), real.prepare(sql)) };
  await send("message-0000000001", { seen: { row, next: null } });
  assert.equal(prepared.filter((sql) => sql.startsWith("select * from runtime_sessions")).length, 0);
  // The same row again is now a version behind: the write misses, and the transition reads for itself.
  prepared.length = 0;
  const r = await send("message-0000000002", { seen: { row, next: null } });
  assert.equal(r?.state, "working");
  assert.equal(prepared.filter((sql) => sql.startsWith("select * from runtime_sessions")).length, 1);
  assert.deepEqual(
    outbox().map((o) => o.cid),
    ["message-0000000001", "message-0000000002"],
  );
});

test("laps add up by name, in the order they first ended", () => {
  let now = 1000;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    const t = laps(now);
    now += 5;
    t.lap("read");
    now += 7;
    t.lap("write");
    now += 3;
    t.lap("read");
    assert.equal(t.header(), "read;dur=8, write;dur=7");
  } finally {
    clock.mockRestore();
  }
});
