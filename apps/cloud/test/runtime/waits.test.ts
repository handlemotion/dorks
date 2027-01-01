// Durable Worker-side waits (src/runtime/waits.ts) on an in-memory SQLite D1 with real migrations.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));

let ghRun: { status: number; json: unknown } = { status: 200, json: { id: 5, name: "CI", status: "in_progress", conclusion: null } };
vi.mock(import("../../src/github/gate.ts"), async (orig) => ({ ...(await orig()), githubReader: async () => async () => ghRun as never }));

let xcodeBuild: unknown = { build: { id: "xcb_1", status: "running", artifact: { available: false, assetId: null } }, logTail: null };
vi.mock(import("../../src/runtime/simulators.ts"), async (orig) => ({
  ...(await orig()),
  readXcodeBuild: async () => xcodeBuild as never,
}));

const woken: { id: string; text: string; by: string }[] = [];
const published: string[] = [];
let dispatchDown = false;
vi.mock(import("../../src/runtime/lifecycle.ts"), async (orig) => ({
  ...(await orig()),
  dispatch: async (_env: unknown, id: string, _input: unknown, opts?: { command?: { body: string; by: string } }) => {
    if (dispatchDown) throw new Error("box unreachable");
    woken.push({ id, text: JSON.parse(opts!.command!.body).text, by: opts!.command!.by });
    return { state: "waking", archived: false, effects: [] } as never;
  },
  publishChange: async (_env: unknown, _orgId: string, dorkId: string) => {
    published.push(dorkId);
  },
}));

const { fireWaitTimer, notifyDorkWaits, sessionWaits, waitOp, waitTick } = await import("../../src/runtime/waits.ts");

let db: DatabaseSync;
let queueSends: { body: unknown; opts: unknown }[];
let env: never;
const s = { id: "w1", org_id: "org1", archived: 0, deleting: 0 } as never;
const T0 = 1_700_000_000_000;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  queueSends = [];
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => db.prepare(sql).get(...(binds as never[])) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
    _sql: sql,
    _binds: binds,
  });
  env = {
    DB: {
      prepare: (sql: string) => stmt(sql),
      batch: async (stmts: ReturnType<typeof stmt>[]) => stmts.map((st) => ({ meta: { changes: Number(db.prepare(st._sql).run(...(st._binds as never[])).changes) } })),
    },
    RUNTIME_JOBS: {
      send: async (body: unknown, opts: unknown) => {
        queueSends.push({ body, opts });
      },
    },
  } as never;
  db.exec(readFileSync(decodeURIComponent(new URL("../../migrations/0082_run_waits.sql", import.meta.url).pathname), "utf8"));
  db.exec(readFileSync(decodeURIComponent(new URL("../../migrations/0086_runtime_waits.sql", import.meta.url).pathname), "utf8"));
  db.exec("create table runtime_timers (session_id text not null, name text not null, due_at integer not null, primary key (session_id, name))");
  db.exec(
    "create table runtime_sessions (id text primary key, org_id text not null, title text not null, state text not null, queued integer not null default 0, preview text, last_error text, deleting integer not null default 0)",
  );
  db.exec("create table runtime_queued_messages (id text primary key, session_id text not null)");
  db.exec("insert into runtime_sessions (id, org_id, title, state, queued, preview) values ('w2', 'org1', 'Fix auth', 'working', 0, null)");
  woken.length = 0;
  published.length = 0;
  dispatchDown = false;
  ghRun = { status: 200, json: { id: 5, name: "CI", status: "in_progress", conclusion: null } };
  xcodeBuild = { build: { id: "xcb_1", status: "running", artifact: { available: false, assetId: null } }, logTail: null };
});

test("timer wait wakes once via minute cron with continuation note, and sub-minute timers enqueue a delayed timer", async () => {
  const short = await waitOp(env, s, { kind: "timer", seconds: 45, label: "deploy check", next: "Verify live URL" }, T0);
  assert.equal(short.waiting, true);
  assert.equal(queueSends.length, 1);
  assert.equal(await fireWaitTimer(env, String(short.id)), true);
  assert.equal(await fireWaitTimer(env, String(short.id)), false, "already claimed");
  assert.equal(woken.length, 1);
  assert.match(woken[0]!.text, /deploy check/);
  assert.match(woken[0]!.text, /Verify live URL/);

  const longer = await waitOp(env, s, { kind: "timer", seconds: 300, label: "DNS propagation", next: "Check TXT record" }, T0);
  assert.equal(longer.waiting, true);
  assert.equal(queueSends.length, 1, "timers over 60s use the minute cron");
  assert.equal(await waitTick(env, T0 + 120_000), 0);
  assert.equal(await waitTick(env, T0 + 300_000), 1);
  assert.equal(woken.length, 2);
  assert.match(woken[1]!.text, /DNS propagation/);
  assert.match(woken[1]!.text, /Check TXT record/);
});

test("simulator_build wait returns immediately when already succeeded, else wakes on tick with assetId or failure log", async () => {
  xcodeBuild = { build: { id: "xcb_done", status: "succeeded", zone: "us-west", artifact: { available: true, installable: true, assetId: "ast_1" } }, logTail: null };
  const immediate = await waitOp(env, s, { kind: "simulator_build", buildId: "xcb_done" }, T0);
  assert.equal(immediate.waiting, false);
  assert.equal(immediate.assetId, "ast_1");

  xcodeBuild = { build: { id: "xcb_2", status: "running", artifact: { available: false, assetId: null } }, logTail: null };
  const waiting = await waitOp(env, s, { kind: "simulator_build", buildId: "xcb_2", next: "Lease simulator and install" }, T0);
  assert.equal(waiting.waiting, true);
  assert.equal(await waitTick(env, T0 + 60_000), 0);

  xcodeBuild = { build: { id: "xcb_2", status: "succeeded", zone: "us-east", artifact: { available: true, installable: true, assetId: "ast_2" } }, logTail: null };
  assert.equal(await waitTick(env, T0 + 120_000), 1);
  assert.equal(woken.length, 1);
  assert.match(woken[0]!.text, /xcb_2 ended: succeeded/);
  assert.match(woken[0]!.text, /ast_2/);
  assert.match(woken[0]!.text, /Lease simulator and install/);
});

test("dork wait wakes immediately when peer finishes turn via notifyDorkWaits, or on tick", async () => {
  const waiting = await waitOp(env, s, { kind: "dork", dorkId: "w2", next: "Review Fix auth PR" }, T0);
  assert.equal(waiting.waiting, true);
  assert.equal(await notifyDorkWaits(env, "w2"), 0, "still working");

  db.prepare("update runtime_sessions set state = 'idle', preview = 'Opened PR #42' where id = 'w2'").run();
  assert.equal(await notifyDorkWaits(env, "w2"), 1);
  assert.equal(woken.length, 1);
  assert.match(woken[0]!.text, /Fix auth/);
  assert.match(woken[0]!.text, /Opened PR #42/);
  assert.match(woken[0]!.text, /Review Fix auth PR/);

  // Waiting on an already idle worker returns immediately.
  const settled = await waitOp(env, s, { kind: "dork", dorkId: "w2" }, T0);
  assert.equal(settled.waiting, false);
  assert.equal(settled.state, "idle");
});

test("list and cancel unify runtime_waits and runtime_run_waits, and retry on failed wake", async () => {
  const t = await waitOp(env, s, { kind: "timer", seconds: 120, label: "check back" }, T0);
  const g = await waitOp(env, s, { kind: "github_run", run: "https://github.com/Acme/App/actions/runs/5", next: "Check logs" }, T0 + 1000);
  assert.equal(t.waiting, true);
  assert.equal(g.waiting, true);

  const list = await sessionWaits(env, "w1");
  assert.equal(list.length, 2);
  assert.equal(list[0]!.kind, "timer");
  assert.equal(list[1]!.kind, "github_run");

  // Failed wake puts the timer wait back so a later tick retries.
  dispatchDown = true;
  assert.equal(await waitTick(env, T0 + 120_000), 0);
  assert.equal((await sessionWaits(env, "w1")).length, 2);
  dispatchDown = false;

  // Cancel one by id (github_run), then cancel all.
  assert.deepEqual(await waitOp(env, s, { action: "cancel", id: g.id }), { cancelled: 1 });
  assert.equal((await sessionWaits(env, "w1")).length, 1);
  assert.deepEqual(await waitOp(env, s, { action: "cancel", all: true }), { cancelled: 1 });
  assert.equal((await sessionWaits(env, "w1")).length, 0);
});

test("rejects archived sessions and invalid timer bounds", async () => {
  await assert.rejects(waitOp(env, { id: "w1", org_id: "org1", archived: 1, deleting: 0 } as never, { kind: "timer", seconds: 60 }, T0), /archived/);
  await assert.rejects(waitOp(env, s, { kind: "timer", seconds: 5 }, T0), /at least 30 seconds/);
  await assert.rejects(waitOp(env, s, { kind: "timer", seconds: 100_000 }, T0), /at most 24 hours/);
});
