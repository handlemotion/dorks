// One chat leads each PR (src/runtime/prStore.ts, LEADS; github.ts, subscribePr): a worker owns the PRs it opens, and its coordinator
// following one only watches it. Runs subscribePr, notifySession and sessionSubscriptions on an in-memory SQLite D1 built from the
// real migrations; GitHub, the lifecycle's dispatch and the PR read are fakes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
vi.mock(import("../../src/github/app.ts"), async (orig) => ({ ...(await orig()), mintInstallationToken: async () => "token" as never }));
vi.mock(import("../../src/runtime/pullRequest.ts"), async (orig) => ({ ...(await orig()), refreshPr: async () => undefined as never }));
const woken: string[] = [];
/** The box cannot be reached: dispatch throws, as when its Durable Object errors. */
let down = false;
vi.mock(import("../../src/runtime/lifecycle.ts"), async (orig) => ({
  ...(await orig()),
  // Like the real one, a dispatched command is kept in the outbox under its id.
  dispatch: async (_env: unknown, id: string, _cmd: unknown, opts?: { command?: { cid: string } }) => {
    if (down) throw new Error("box unreachable");
    woken.push(id);
    if (opts?.command) db.prepare("insert or ignore into runtime_command_outbox (cid) values (?)").run(opts.command.cid);
    return { state: "working", archived: false, effects: [] } as never;
  },
}));

const { subscribePr } = await import("../../src/runtime/github.ts");
const { applyPrPatch, notifySession, sessionSubscriptions } = await import("../../src/runtime/prStore.ts");
const { subscriptionView } = await import("../../src/runtime/prState.ts");

const migration = (name: string) => readFileSync(decodeURIComponent(new URL(`../../migrations/${name}`, import.meta.url).pathname), "utf8");
let db: DatabaseSync;
let env: never;
const ORG = "org1";
const REPO = "acme/app";

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (db.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  env = { DB: { prepare: (sql: string) => stmt(sql) } } as never;
  db.exec("create table runtime_sessions (id text primary key, org_id text not null, title text not null, parent_id text, archived integer not null default 0, deleting integer not null default 0)");
  for (const m of [
    "0009_runtime_inputs_github.sql",
    "0027_runtime_pr_panel_state.sql",
    "0037_runtime_pr_checked_at.sql",
    "0057_runtime_pr_stack.sql",
    "0077_pr_merged_by.sql",
    "0083_runtime_held_events.sql",
  ])
    db.exec(migration(m));
  db.exec("create table runtime_command_outbox (cid text primary key)");
  const add = db.prepare("insert into runtime_sessions (id, org_id, title, parent_id) values (?, ?, ?, ?)");
  add.run("nerd", ORG, "Dewey", null);
  add.run("worker", ORG, "Solid surfaces", "nerd");
  add.run("other", ORG, "Another chat", null);
  woken.length = 0;
  down = false;
});
const lead = () => db.exec(migration("0061_runtime_pr_lead.sql"));
const s = (id: string) => ({ id, org_id: ORG }) as never;
const sub = (id: string, number: number, source: string, extra: Record<string, unknown> = {}) => subscribePr(env, s(id), { repo: REPO, number, source, ...extra });
const notify = async (id: string, number: number) => {
  const row = db.prepare("select * from runtime_pr_subscriptions where session_id = ? and number = ?").get(id, number);
  return notifySession(env, row as never, [{ kind: "ci_failed", summary: "CI failed." }], "k" + Math.random());
};
const view = async (id: string) => (await sessionSubscriptions(env, id)).map(subscriptionView);

test("the worker that opened a PR is woken about it; its coordinator following it only watches", async () => {
  lead();
  await sub("worker", 7, "auto");
  await sub("nerd", 7, "agent");
  assert.equal(await notify("worker", 7), true);
  assert.equal(await notify("nerd", 7), false);
  assert.deepEqual(woken, ["worker"]);
  const [w] = await view("nerd");
  assert.equal(w?.lead, false);
  assert.deepEqual(w?.leadChat, { id: "worker", title: "Solid surfaces" });
  assert.equal((await view("worker"))[0]?.lead, true);
});

test("asking to lead takes the PR over; the old lead then watches", async () => {
  lead();
  await sub("worker", 7, "auto");
  await sub("nerd", 7, "agent", { lead: true });
  assert.equal(await notify("nerd", 7), true);
  assert.equal(await notify("worker", 7), false);
  // Subscribing again without lead keeps what it has.
  await sub("nerd", 7, "agent");
  assert.equal((await view("nerd"))[0]?.lead, true);
});

test("a PR nobody else follows is led by whoever subscribes; opening it takes it over", async () => {
  lead();
  await sub("other", 9, "user");
  assert.equal((await view("other"))[0]?.lead, true);
  await sub("worker", 9, "auto");
  assert.equal((await view("other"))[0]?.lead, false);
  assert.equal((await view("worker"))[0]?.lead, true);
});

test("when the lead is archived, the watchers hear about the PR again", async () => {
  lead();
  await sub("worker", 7, "auto");
  await sub("nerd", 7, "agent");
  db.exec("update runtime_sessions set archived = 1 where id = 'worker'");
  assert.equal(await notify("nerd", 7), true);
  assert.equal((await view("nerd"))[0]?.lead, true);
});

test("a conflict is told until the chat that leads the PR has heard it, and then not again", async () => {
  lead();
  await sub("worker", 7, "auto");
  const conflicting = { headSha: "a".repeat(40), state: "open" as const, mergeable: false };
  const read = () => applyPrPatch(env, REPO, 7, conflicting, { orgId: ORG });
  // The read that finds the conflict cannot reach the box: nobody was told, though the conflict is recorded.
  down = true;
  await read();
  assert.deepEqual(woken, []);
  assert.equal((await view("worker"))[0]?.mergeable, false);
  // The next read (the minute cron, the panel) says nothing new about the PR, and still tells it.
  down = false;
  await read();
  assert.deepEqual(woken, ["worker"]);
  // Heard once per head: more reads of the same conflict stay quiet.
  await read();
  await read();
  assert.deepEqual(woken, ["worker"]);
  // A chat that takes the PR over hears of the conflict it inherits; the old lead does not hear it twice.
  await sub("nerd", 7, "agent", { lead: true });
  await read();
  assert.deepEqual(woken, ["worker", "nerd"]);
});

test("the migration makes a coordinator a watcher of PRs its workers follow, and leaves other chats leading", async () => {
  const at = Date.now();
  const ins = db.prepare("insert into runtime_pr_subscriptions (session_id, org_id, repo, number, source, created_at) values (?, ?, ?, ?, ?, ?)");
  ins.run("worker", ORG, REPO, 7, "auto", at);
  ins.run("nerd", ORG, REPO, 7, "agent", at);
  ins.run("nerd", ORG, REPO, 8, "agent", at);
  ins.run("other", ORG, REPO, 7, "agent", at);
  lead();
  const leads = Object.fromEntries((db.prepare("select session_id || '#' || number as k, lead from runtime_pr_subscriptions").all() as { k: string; lead: number }[]).map((r) => [r.k, r.lead]));
  assert.deepEqual(leads, { "worker#7": 1, "nerd#7": 0, "nerd#8": 1, "other#7": 1 });
});
