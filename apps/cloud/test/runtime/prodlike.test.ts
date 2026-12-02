// Prod-like testing, v0 (src/prodlike/providers.ts): the two branch providers against a fake Neon API and a fake SQL endpoint. The
// live run against a real Neon database is scripts/prodlike-e2e.mjs.
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { branchName, checkCredential, neonProvider, parseConfig, password, SqlError, templateProvider, type Sql } from "../../src/prodlike/providers.ts";

type Call = { method: string; path: string; body: unknown };
function fakeNeon(handler: (c: Call) => { status: number; body?: unknown }) {
  const calls: Call[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const c = { method: init?.method ?? "GET", path: url.pathname.replace(/^\/api\/v2/, "") + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer neon_test_key_0123456789");
    const r = handler(c);
    return new Response(r.body === undefined ? "" : JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
  return { f, calls };
}
const neonCfg = { projectId: "noisy-rice-123", parentBranchId: "br-scrubbed-1", database: "app", role: "dorks_box" };
const opts = (f: typeof fetch) => ({ fetch: f, api: "https://neon.test/api/v2", sleep: async () => {} });

test("neon: a branch from the scrubbed parent with its own compute, a TTL, and the box role's password reset on that branch only", async () => {
  let locked = 1;
  let polls = 0;
  const { f, calls } = fakeNeon((c) => {
    if (c.method === "GET" && c.path.startsWith("/projects/noisy-rice-123/branches?search=")) return { status: 200, body: { branches: [] } };
    if (c.method === "POST" && c.path === "/projects/noisy-rice-123/branches") {
      if (locked-- > 0) return { status: 423, body: { message: "project already has running conflicting operations" } };
      return {
        status: 201,
        body: { branch: { id: "br-box-1" }, endpoints: [{ id: "ep-1", host: "ep-box-1.c-8.us-east-2.aws.neon.tech", type: "read_write" }], operations: [{ id: "op-1", status: "running" }] },
      };
    }
    if (c.path === "/projects/noisy-rice-123/operations/op-1") return { status: 200, body: { operation: { id: "op-1", status: polls++ < 2 ? "running" : "finished" } } };
    if (c.method === "POST" && c.path === "/projects/noisy-rice-123/branches/br-box-1/roles/dorks_box/reset_password")
      return { status: 200, body: { role: { password: "s3cretBranchOnly" }, operations: [] } };
    return { status: 500 };
  });
  const p = neonProvider("neon_test_key_0123456789", neonCfg, opts(f));
  const b = await p.create(branchName("0b6f5c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e"));
  assert.equal(b.ref, "br-box-1");
  assert.equal(b.url, "postgresql://dorks_box:s3cretBranchOnly@ep-box-1.c-8.us-east-2.aws.neon.tech/app?sslmode=require");
  const create = calls.filter((c) => c.method === "POST" && c.path.endsWith("/branches"));
  assert.equal(create.length, 2, "the 423 was retried");
  const body = create[1].body as { branch: { name: string; parent_id: string; expires_at: string }; endpoints: { type: string; autoscaling_limit_max_cu: number; suspend_timeout_seconds?: number }[] };
  assert.equal(body.branch.name, "dorks_0b6f5c1e2d3a4b5c8d9e0f1a2b3c4d5e");
  assert.equal(body.branch.parent_id, "br-scrubbed-1");
  assert.match(body.branch.expires_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.ok(Date.parse(body.branch.expires_at) > Date.now() + 6 * 86400_000, "a week by default");
  // No suspend_timeout_seconds unless configured: Neon's Free plan refuses the field outright (412, found live).
  assert.deepEqual(
    body.endpoints.map((e) => [e.type, e.autoscaling_limit_max_cu, e.suspend_timeout_seconds]),
    [["read_write", 1, undefined]],
  );
  assert.equal(polls, 3, "waited for the create operation before resetting the password");
});

test("neon: a retried create adopts the branch it made (found by name), and a delete of a gone branch is fine", async () => {
  const { f, calls } = fakeNeon((c) => {
    if (c.path.includes("/branches?search="))
      return {
        status: 200,
        body: {
          branches: [
            { id: "br-box-1", name: "dorks_abc" },
            { id: "br-other", name: "dorks_abcd" },
          ],
        },
      };
    if (c.path === "/projects/noisy-rice-123/branches/br-box-1/endpoints") return { status: 200, body: { endpoints: [{ id: "ep-1", host: "ep-box-1.neon.tech", type: "read_write" }] } };
    if (c.path.endsWith("/reset_password")) return { status: 200, body: { role: { password: "again" }, operations: [] } };
    if (c.method === "DELETE") return { status: 404, body: { message: "not found" } };
    return { status: 500 };
  });
  const p = neonProvider("neon_test_key_0123456789", neonCfg, opts(f));
  assert.equal((await p.create("dorks_abc")).ref, "br-box-1");
  assert.equal(
    calls.some((c) => c.method === "POST" && c.path.endsWith("/branches")),
    false,
  );
  await p.remove("br-box-1");
  await assert.rejects(p.remove("main; drop"), /not a Neon branch id/);
});

test("neon: check warns when boxes would branch from the default (production) branch", async () => {
  const { f } = fakeNeon((c) => {
    if (c.path === "/projects/noisy-rice-123") return { status: 200, body: { project: { name: "shop" } } };
    if (c.path === "/projects/noisy-rice-123/branches")
      return {
        status: 200,
        body: {
          branches: [
            { id: "br-main", name: "main", default: true },
            { id: "br-scrubbed-1", name: "scrubbed" },
          ],
        },
      };
    return { status: 500 };
  });
  assert.match(await neonProvider("neon_test_key_0123456789", neonCfg, opts(f)).check(), /branch from scrubbed \(br-scrubbed-1\)/);
  const { parentBranchId: _, ...noParent } = neonCfg;
  assert.match(await neonProvider("neon_test_key_0123456789", noParent, opts(f)).check(), /DEFAULT branch main, which is production data/);
});

function fakeSql(fail: Record<string, string> = {}) {
  const log: { db: string; query: string; params?: unknown[] }[] = [];
  const sql: Sql = async (conn, query, params) => {
    log.push({ db: new URL(conn).pathname.slice(1), query, params });
    for (const [needle, code] of Object.entries(fail)) if (query.startsWith(needle)) throw new SqlError("fake", code);
    return { rows: query.startsWith("select datallowconn") ? [{ datallowconn: false }] : [] };
  };
  return { sql, log };
}
const admin = "postgresql://neondb_owner:ownerpw@ep-x-pooler.c-8.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require";

test("pg_template: copies the locked golden from the postgres database, a login role of its own owns it, nobody else may connect", async () => {
  const { sql, log } = fakeSql({ 'create database "dorks_s1"': "42P04", 'create role "dorks_s1"': "42710" });
  const b = await templateProvider(admin, { golden: "dorks_golden" }, { sql }).create("dorks_s1");
  assert.equal(b.ref, "dorks_s1");
  const u = new URL(b.url);
  assert.deepEqual([u.username, u.pathname, u.hostname, u.search], ["dorks_s1", "/dorks_s1", "ep-x-pooler.c-8.us-east-2.aws.neon.tech", "?sslmode=require"]);
  assert.match(u.password, /^[A-Za-z0-9]{32}$/);
  assert.notEqual(u.password, "ownerpw");
  const q = log.map((l) => `${l.db}: ${l.query.split("\n")[0]}`);
  assert.deepEqual(q.slice(0, 8), [
    "postgres: select count(*) filter (where pg_terminate_backend(pid)) as n from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()",
    'postgres: create database "dorks_s1" template "dorks_golden"',
    `postgres: create role "dorks_s1" login password '${u.password}'`,
    `postgres: alter role "dorks_s1" login password '${u.password}'`, // a retry: the role existed, its password is the new one
    'postgres: grant "dorks_s1" to current_user',
    'postgres: alter database "dorks_s1" owner to "dorks_s1"',
    'postgres: revoke connect, temporary on database "dorks_s1" from public',
    "dorks_s1: do $dorks$",
  ]);
  assert.deepEqual(log[0].params, ["dorks_golden"]);
});

test("pg_template: remove drops the database (forced) and its role, never the golden; check wants the golden locked", async () => {
  const { sql, log } = fakeSql();
  const p = templateProvider(admin, { golden: "dorks_golden" }, { sql });
  await p.remove("dorks_s1");
  assert.deepEqual(
    log.map((l) => l.query),
    ['drop database if exists "dorks_s1" with (force)', 'drop role if exists "dorks_s1"'],
  );
  await assert.rejects(p.remove("dorks_golden"), /not a box database/);
  await assert.rejects(p.create('x"; drop database neondb; --'), /not a database name/);
  assert.equal(await p.check(), "boxes copy dorks_golden (locked)");
});

test("setup input: configs and credentials are checked before anything is sealed", () => {
  assert.deepEqual(parseConfig("pg_template", { golden: "dorks_golden" }), { provider: "pg_template", config: { golden: "dorks_golden" } });
  assert.throws(() => parseConfig("pg_template", { golden: "Robert'); drop" }), /golden/);
  assert.throws(() => parseConfig("mysql", {}), /provider must be one of/);
  assert.throws(() => parseConfig("neon", { ...neonCfg, maxCu: 64 }), /maxCu/);
  assert.deepEqual(parseConfig("neon", { ...neonCfg, suspendSeconds: 300 }).config, { ...neonCfg, suspendSeconds: 300 });
  assert.throws(() => parseConfig("neon", { ...neonCfg, suspendSeconds: 5 }), /suspendSeconds/);
  assert.equal(checkCredential("neon", " neon_test_key_0123456789 "), "neon_test_key_0123456789");
  assert.throws(() => checkCredential("pg_template", "postgresql://u:p@db.internal.corp:5432/prod"), /must be a Neon one/);
  assert.throws(() => checkCredential("pg_template", "postgresql://ep-x.neon.tech/db"), /user and password/);
  assert.equal(branchName("0B6F5C1E-2D3A-4B5C-8D9E-0F1A2B3C4D5E"), "dorks_0b6f5c1e2d3a4b5c8d9e0f1a2b3c4d5e");
  for (let i = 0; i < 50; i++) assert.match(password(), /^(?=.*[A-Z])(?=.*[a-z])(?=.*[0-9])[A-Za-z0-9]{32}$/);
});
