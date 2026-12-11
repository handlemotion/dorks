// connect (src/runtime/connect.ts through crewOp): a coordinator starts a provider's connect flow on its owner's connected Mac. The Mac
// is a fake behind macRequest; the D1 is in-memory SQLite.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { RELAY_UNAVAILABLE } from "@dorks/shared";
import { beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
type Answer = { ok: boolean; status: number; json: unknown } | "offline";
type Call = { macId: string; method: string; path: string; body?: Record<string, unknown> };
let macOf: Record<string, string>;
let calls: Call[];
let answer: Answer;
vi.mock(import("../../src/runtime/local.ts"), async (orig) => ({
  ...(await orig()),
  connectedMac: async (_env: unknown, userId: string) => macOf[userId] ?? null,
  macRequest: (async (_env: unknown, macId: string, method: string, path: string, body?: Record<string, unknown>) => {
    calls.push({ macId, method, path, body });
    return answer;
  }) as never,
}));
const { crewOp, CrewError } = await import("../../src/runtime/crew.ts");
const { CONNECT_MIN_DESKTOP, DESKTOP_TOO_OLD, NO_DESKTOP_CONNECT } = await import("../../src/runtime/connect.ts");

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
const FLOW = { id: "3f0c1a52-9a51-4c53-8a0e-0d6a6b1f2c11", provider: "namespace", status: "waiting", step: "Waiting for you to approve Namespace in your browser" };
let env: Record<string, unknown>;

beforeEach(() => {
  const db = new DatabaseSync(":memory:");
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
  env = { DB: { prepare: (sql: string) => stmt(sql) } };
  // A coordinator of a team workspace with no repository, started by u1, and one of its workers.
  db.prepare("insert into runtime_sessions (id, org_id, title, mode, state, created_at, last_activity_at, created_by) values ('n1', 'team1', 'Dewey', 'nerd', 'idle', 0, 0, 'u1')").run();
  db.prepare("insert into runtime_sessions (id, org_id, title, mode, state, created_at, last_activity_at, parent_id) values ('w1', 'team1', 'W', 'chat', 'idle', 0, 0, 'n1')").run();
  macOf = { u1: "mac1" };
  calls = [];
  answer = { ok: true, status: 200, json: FLOW };
});

const connect = (args: Record<string, unknown>, from = "n1") => crewOp(env as never, { id: from } as never, { tool: "connect", args }) as Promise<Record<string, unknown>>;
const refused = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (e: unknown) => e,
  );
  assert.ok(e instanceof CrewError, "refused with a CrewError, got " + String(e));
  return e as InstanceType<typeof CrewError> & { status: number; code: string };
};

test("a coordinator in a team workspace starts the flow on its starter's Mac, for that workspace", async () => {
  const r = await connect({ provider: "namespace", region: "eu" });
  assert.deepEqual(calls, [{ macId: "mac1", method: "POST", path: "/api/connect", body: { provider: "namespace", orgId: "team1", region: "eu" } }]);
  assert.equal(r.tool, "connect");
  assert.equal(r.id, FLOW.id);
  assert.equal(r.status, "waiting");
  assert.match(String(r.message), /Waiting on the owner/);
});

test("a Mac whose Dorks app predates connect says which version it needs, never the relay's bare refusal", async () => {
  // What a desktop app from before connect flows answers for a path its relay does not know (apps/server services/phoneLink.ts).
  answer = { ok: false, status: 403, json: { error: { code: "forbidden", message: RELAY_UNAVAILABLE } } };
  for (const args of [{ provider: "namespace", region: "eu" }, { flowId: FLOW.id }]) {
    const e = await refused(connect(args));
    assert.equal(e.status, 412);
    assert.equal(e.code, "refused");
    assert.equal(e.message, DESKTOP_TOO_OLD);
    assert.ok(e.message.includes("Dorks " + CONNECT_MIN_DESKTOP), e.message);
    assert.match(e.message, /update Dorks on their Mac/);
    assert.match(e.message, /not released yet/);
    assert.ok(!e.message.includes(RELAY_UNAVAILABLE), e.message);
  }
});

test("another refusal by the Mac keeps the Mac's own words", async () => {
  answer = { ok: false, status: 403, json: { error: { code: "forbidden", message: "Only this computer's owner can do that" } } };
  const e = await refused(connect({ provider: "namespace" }));
  assert.equal(e.status, 412);
  assert.equal(e.message, "Only this computer's owner can do that");
});

test("no Mac connected, or one that went away, asks for the desktop app to be opened", async () => {
  answer = "offline";
  assert.equal((await refused(connect({ provider: "namespace" }))).message, NO_DESKTOP_CONNECT);
  macOf = {};
  calls = [];
  assert.equal((await refused(connect({ provider: "runcloud" }))).message, NO_DESKTOP_CONNECT);
  assert.deepEqual(calls, []);
});

test("a worker cannot start a connect flow", async () => {
  const e = await refused(connect({ provider: "namespace" }, "w1"));
  assert.equal(e.status, 403);
  assert.deepEqual(calls, []);
});
