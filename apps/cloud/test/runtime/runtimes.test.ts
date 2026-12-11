// Mac workers' and simulators' paid minutes (src/runtime/runtimes.ts, simulators.ts, vnc.ts): whose account pays, each member's caps,
// the usage view and a simulator lease end to end against a fake Limrun. Runs on an in-memory SQLite D1 with the real usage migration.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { billedMinutes } from "@dorks/shared";
import { afterEach, beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
vi.mock("cloudflare:sockets", () => ({
  connect: () => {
    throw new Error("no sockets in tests");
  },
}));

const { capsFor, checkCaps, endUsage, macCredentials, RuntimeCapError, simulatorCredentials, startUsage, usageView, LIMRUN_API_KEY, NAMESPACE_TOKEN } = await import("../../src/runtime/runtimes.ts");
const { setSecret } = await import("../../src/runtime/secrets.ts");
const { simulatorOp, SimulatorError, sweepRuntimes } = await import("../../src/runtime/simulators.ts");
const { vncTarget } = await import("../../src/runtime/vnc.ts");

const migration = (name: string) => readFileSync(decodeURIComponent(new URL(`../../migrations/${name}`, import.meta.url).pathname), "utf8");
let db: DatabaseSync;
let env: any;
const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (db.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  env = { DB: { prepare: (sql: string) => stmt(sql), batch: async (ss: ReturnType<typeof stmt>[]) => Promise.all(ss.map((s) => s.run())) }, ORG_SECRETS_KEK: randomBytes(32).toString("base64") };
  db.exec("create table org_secrets (org_id text not null, name text not null, value_enc text not null, updated_by text, updated_at integer not null, primary key (org_id, name))");
  db.exec(
    "create table runtime_sessions (id text primary key, org_id text, account_user_id text, created_by text, title text, location text, state text, archived integer not null default 0, deleting integer not null default 0, box_id text)",
  );
  db.exec(migration("0073_mac_workers_simulators.sql").replace(/^alter table runtime_sessions.*$/m, ""));
  db.prepare("insert into runtime_sessions (id, org_id, account_user_id, created_by, title, location, state) values ('s1', 'o1', 'alice', 'alice', 'Ship the iOS app', 'cloud', 'working')").run();
});
afterEach(() => vi.unstubAllGlobals());

const row = (session: string, start: number, end: number | null = null, kind = "mac", user = "alice") =>
  db
    .prepare(
      "insert into runtime_usage (id, org_id, user_id, session_id, kind, billing, resource_id, usd_per_minute, started_at, ended_at, expires_at) values (?, 'o1', ?, ?, ?, 'byo', ?, 0.06, ?, ?, ?)",
    )
    .run(crypto.randomUUID(), user, session, kind, crypto.randomUUID(), start, end, start + 3 * 3_600_000);

test("a started minute is billed whole past 15 seconds, and never less than one", () => {
  assert.equal(billedMinutes(0), 1);
  assert.equal(billedMinutes(74_000), 1);
  assert.equal(billedMinutes(76_000), 2);
  assert.equal(billedMinutes(30 * 60_000), 30);
});

test("the workspace's own key pays first; Dorks' only with the hosted flag on for that org", async () => {
  assert.equal(await macCredentials(env, "o1"), null);
  assert.equal(await simulatorCredentials(env, "o1"), null);
  const hosted = { ...env, HOSTED_MAC: "o2,o1", NAMESPACE_HOSTED_TOKEN: "ours", HOSTED_SIMULATORS: "o2", LIMRUN_HOSTED_API_KEY: "lim_ours" };
  assert.deepEqual(await macCredentials(hosted, "o1"), { billing: "dorks-hosted", token: "ours", region: undefined });
  assert.equal(await simulatorCredentials(hosted, "o1"), null);
  await setSecret(env, "o1", NAMESPACE_TOKEN, "theirs", "alice");
  await setSecret(env, "o1", LIMRUN_API_KEY, "lim_theirs", "alice");
  assert.deepEqual(await macCredentials(hosted, "o1"), { billing: "byo", token: "theirs", region: undefined });
  assert.equal((await simulatorCredentials(hosted, "o1"))?.billing, "byo");
});

test("caps: the defaults, or MAC_CAPS overrides with garbage ignored", () => {
  assert.deepEqual(capsFor(env, "mac"), { concurrent: 2, monthlyMinutes: 1200, maxMinutes: 180 });
  assert.deepEqual(capsFor({ ...env, MAC_CAPS: "1, 600, x" }, "mac"), { concurrent: 1, monthlyMinutes: 600, maxMinutes: 180 });
  assert.deepEqual(capsFor({ ...env, SIMULATOR_CAPS: "3,0,0" }, "simulator"), { concurrent: 3, monthlyMinutes: 0, maxMinutes: 1 });
});

test("a member is refused a third Mac at once and past the month's minutes; their own session's replacement is not a second", async () => {
  row("a", NOW - 60_000);
  row("b", NOW - 60_000);
  await assert.rejects(checkCaps(env, "mac", "alice", "c", NOW), (e) => e instanceof RuntimeCapError && /2 Mac workers running/.test(e.message));
  await checkCaps(env, "mac", "alice", "b", NOW);
  await checkCaps(env, "mac", "bob", "c", NOW);
  await checkCaps(env, "mac", null, "c", NOW);
  db.exec("delete from runtime_usage");
  row("old", NOW - 30 * 86_400_000, NOW - 29 * 86_400_000); // last month: not counted
  row("a", NOW - 5 * 3_600_000, NOW - 2 * 3_600_000);
  await checkCaps({ ...env, MAC_CAPS: "2,180,180" }, "mac", "alice", "c", NOW).then(
    () => assert.fail("over the month's minutes"),
    (e) => assert.match(e.message, /180 minutes of Mac workers this month/),
  );
  await checkCaps({ ...env, MAC_CAPS: "2,181,180" }, "mac", "alice", "c", NOW);
});

test("usage rows open once per resource, close at most at the provider's own end, and add up in the member's view", async () => {
  const id = await startUsage(env, { orgId: "o1", userId: "alice", sessionId: "s1", kind: "mac", billing: "byo", resourceId: "ns:i1", expiresAt: NOW + 3 * 3_600_000 }, NOW - 10 * 60_000);
  assert.equal(await startUsage(env, { orgId: "o1", userId: "alice", sessionId: "s1", kind: "mac", billing: "byo", resourceId: "ns:i1", expiresAt: NOW }, NOW), id);
  const v = await usageView(env, "o1", "alice", NOW);
  const mac = v.kinds.find((k) => k.kind === "mac")!;
  assert.equal(mac.minutes, 10);
  assert.equal(mac.usd, 0.6);
  assert.deepEqual(
    mac.active.map((a) => [a.sessionId, a.title, a.minutes]),
    [["s1", "Ship the iOS app", 10]],
  );
  await endUsage(env, "ns:i1", NOW + 99 * 3_600_000);
  const ended = db.prepare("select ended_at from runtime_usage where id = ?").get(id) as { ended_at: number };
  assert.equal(ended.ended_at, NOW + 3 * 3_600_000);
  assert.equal((await usageView(env, "o1", "alice", NOW + 4 * 3_600_000)).kinds[0]!.active.length, 0);
});

test("VNC endpoints read as host and port, whatever form Namespace gives them in", () => {
  assert.deepEqual(vncTarget("abc.vnc.namespace.so:5900"), { hostname: "abc.vnc.namespace.so", port: 5900, tls: false });
  assert.deepEqual(vncTarget("tcp://10.0.0.4:5901"), { hostname: "10.0.0.4", port: 5901, tls: false });
  assert.equal(vncTarget("tls://abc.vnc.namespace.so:443")?.tls, true);
  assert.equal(vncTarget("not a host"), null);
});

function fakeLimrun() {
  const calls: string[] = [];
  const inst = (id: string) => ({
    metadata: { id, labels: {} },
    spec: { model: "iphone" },
    status: { state: "ready", apiUrl: "https://i.limrun.test", token: "inst-token", mcpUrl: "https://i.limrun.test/mcp", signedStreamUrl: "https://console.limrun.test/s" },
  });
  const live = new Set<string>();
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url instanceof Request ? url.url : url));
    const method = init?.method ?? "GET";
    calls.push(`${method} ${u.pathname}`);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer lim_key");
    if (method === "POST" && u.pathname === "/v1/ios_instances") {
      const id = `ios_${live.size + 1}`;
      live.add(id);
      return Response.json(inst(id));
    }
    const id = u.pathname.split("/").pop()!;
    if (method === "DELETE") return (live.delete(id), new Response(null, { status: 204 }));
    if (method === "GET" && u.pathname.startsWith("/v1/ios_instances/")) return live.has(id) ? Response.json(inst(id)) : new Response("not found", { status: 404 });
    return new Response("unexpected", { status: 500 });
  });
  return { calls, live };
}

test("a Linux worker leases one simulator, gets it back on asking again, and releasing it ends the minutes", async () => {
  await setSecret(env, "o1", LIMRUN_API_KEY, "lim_key", "alice");
  const lim = fakeLimrun();
  const s = { id: "s1", org_id: "o1" } as never;
  const first = (await simulatorOp(env, s, { action: "lease" })) as { lease: { instanceId: string; token: string; mcpUrl: string }; reused: boolean };
  assert.equal(first.reused, false);
  assert.equal(first.lease.instanceId, "ios_1");
  assert.equal(first.lease.token, "inst-token");
  const again = (await simulatorOp(env, s, { action: "lease" })) as { lease: { instanceId: string }; reused: boolean };
  assert.deepEqual([again.lease.instanceId, again.reused], ["ios_1", true]);
  assert.equal((db.prepare("select count(*) n from runtime_usage where kind = 'simulator' and ended_at is null").get() as { n: number }).n, 1);
  await simulatorOp(env, s, { action: "release" });
  assert.equal(lim.live.size, 0);
  assert.equal((db.prepare("select count(*) n from runtime_usage where ended_at is null").get() as { n: number }).n, 0);
});

test("no simulators for a Mac or local worker, nor without a Limrun account", async () => {
  const s = { id: "s1", org_id: "o1" } as never;
  const refused = (args: Record<string, unknown>) =>
    simulatorOp(env, s, args).then(
      () => null,
      (e: InstanceType<typeof SimulatorError>) => [e.status, e.code],
    );
  assert.deepEqual(await refused({ action: "lease" }), [412, "onboarding_incomplete"]);
  db.exec("update runtime_sessions set location = 'mac'");
  assert.deepEqual(await refused({ action: "lease" }), [409, "not_available"]);
  db.exec("update runtime_sessions set location = 'local'");
  assert.deepEqual(await refused({ action: "lease" }), [409, "not_available"]);
});

test("the sweep releases a lease whose worker went to sleep", async () => {
  await setSecret(env, "o1", LIMRUN_API_KEY, "lim_key", "alice");
  const lim = fakeLimrun();
  await simulatorOp(env, { id: "s1", org_id: "o1" } as never, { action: "lease" });
  db.exec("update runtime_sessions set state = 'sleeping'");
  await sweepRuntimes(env, Date.now() + 60_000);
  assert.equal(lim.live.size, 1, "a lease younger than two minutes is left to its job");
  await sweepRuntimes(env, Date.now() + 3 * 60_000);
  assert.equal(lim.live.size, 0);
  assert.equal((db.prepare("select count(*) n from runtime_usage where ended_at is null").get() as { n: number }).n, 0);
});
