// Sleeping until a GitHub Actions run ends (src/runtime/runWaits.ts), on an in-memory SQLite D1 with the real migration; GitHub's reads and
// the lifecycle's dispatch are fakes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
let run: { status: number; json: unknown };
vi.mock(import("../../src/github/gate.ts"), async (orig) => ({ ...(await orig()), githubReader: async () => async () => run as never }));
const woken: { id: string; text: string }[] = [];
let down = false;
vi.mock(import("../../src/runtime/lifecycle.ts"), async (orig) => ({
  ...(await orig()),
  dispatch: async (_env: unknown, id: string, _input: unknown, opts?: { command?: { body: string } }) => {
    if (down) throw new Error("box unreachable");
    woken.push({ id, text: JSON.parse(opts!.command!.body).text });
    return { state: "waking", archived: false, effects: [] } as never;
  },
}));
const { runWaitOp, runWaitTick, runWaitWebhook } = await import("../../src/runtime/runWaits.ts");

let db: DatabaseSync;
let env: never;
const s = { id: "w1", org_id: "org1" } as never;
const T0 = 1_700_000_000_000;
const at = (status: string, conclusion: string | null = null) => ({ status: 200, json: { id: 5, name: "iPhone: native compile", status, conclusion } });
const done = (id = 5, installation = 9) => ({
  action: "completed",
  installation: { id: installation },
  repository: { full_name: "Acme/App" },
  workflow_run: { id, name: "Build", conclusion: "success" },
});
const rows = () => db.prepare("select * from runtime_run_waits").all().length;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => db.prepare(sql).get(...(binds as never[])) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  env = { DB: { prepare: (sql: string) => stmt(sql) } } as never;
  db.exec(readFileSync(decodeURIComponent(new URL("../../migrations/0082_run_waits.sql", import.meta.url).pathname), "utf8"));
  db.exec("create table github_installations (installation_id integer, org_id text, suspended_at integer); insert into github_installations values (9, 'org1', null), (8, 'org2', null)");
  woken.length = 0;
  down = false;
  run = at("in_progress");
});

test("the run's end wakes the worker once, with what it meant to do next", async () => {
  assert.deepEqual(await runWaitOp(env, s, { repo: "Acme/App", runId: 5, note: "Install the app" }), { waiting: true });
  assert.equal(await runWaitWebhook(env, "workflow_run", { ...done(), action: "in_progress" }), 0);
  assert.equal(await runWaitWebhook(env, "workflow_run", done(6)), 0, "another run");
  assert.equal(await runWaitWebhook(env, "workflow_run", done(5, 8)), 0, "another org's installation");
  assert.equal(await runWaitWebhook(env, "workflow_run", done()), 1);
  assert.equal(await runWaitWebhook(env, "workflow_run", done()), 0, "a redelivery");
  run = at("completed", "success");
  assert.equal(await runWaitTick(env), 0, "the cron after the webhook");
  assert.equal(woken.length, 1);
  assert.match(woken[0]!.text, /Workflow run 5 \("Build"\) in acme\/app ended: success/);
  assert.match(woken[0]!.text, /Install the app/);
});

test("a run that already ended is answered at once and leaves nothing waiting", async () => {
  run = at("completed", "failure");
  assert.deepEqual(await runWaitOp(env, s, { repo: "acme/app", runId: 5 }), { waiting: false, conclusion: "failure" });
  run = { status: 404, json: null };
  await assert.rejects(runWaitOp(env, s, { repo: "acme/app", runId: 5 }), /no workflow run 5/);
  await assert.rejects(runWaitOp(env, s, { repo: "acme", runId: 5 }), /by its URL/);
  assert.equal(rows(), 0);
});

test("the cron catches a missed webhook, and gives up after 6 hours", async () => {
  await runWaitOp(env, s, { repo: "acme/app", runId: 5 }, T0);
  assert.equal(await runWaitTick(env, T0 + 60_000), 0);
  run = { status: 502, json: null };
  assert.equal(await runWaitTick(env, T0 + 120_000), 0, "GitHub is down: it keeps waiting");
  run = at("completed", "failure");
  assert.equal(await runWaitTick(env, T0 + 180_000), 1);
  assert.match(woken[0]!.text, /ended: failure/);
  run = at("in_progress");
  await runWaitOp(env, s, { repo: "acme/app", runId: 5 }, T0);
  assert.equal(await runWaitTick(env, T0 + 6 * 3_600_000), 1);
  assert.match(woken[1]!.text, /has not ended after 6 hours/);
});

test("a wake that fails is tried again", async () => {
  await runWaitOp(env, s, { repo: "acme/app", runId: 5 });
  down = true;
  assert.equal(await runWaitWebhook(env, "workflow_run", done()), 0);
  assert.equal(rows(), 1);
  down = false;
  run = at("completed", "success");
  assert.equal(await runWaitTick(env), 1);
  assert.equal(rows(), 0);
});
