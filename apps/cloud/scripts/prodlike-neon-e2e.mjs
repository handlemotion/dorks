// Prod-like testing with the real `neon` provider (docs/prod-like-testing.md): copy-on-write branches from Neon's API, end to end
// through a REAL cloud session (scripts/lib/cloud-e2e.mjs: real s2, Boat, Claude and bridge). It creates a throwaway Neon project as
// the production stand-in, seeds it, makes the scrubbed parent branch (PII rewritten, VACUUM FULL so no dead tuple keeps it, a box
// role that exists on that branch only), sets it as the org's data source, then runs RUNS sessions: each one's create job branches
// from the scrubbed parent, configure hands the box only its branch's URL, the first connect is timed, and deleting the session
// deletes the branch at Neon. Run 1 also has the real agent run spike/prodlike/app.mjs against its branch. The project is deleted at
// the end, pass or fail; nothing else in the account is touched. Never prints the key or a connection string.
//
//   NEON_API_KEY=... NEON_ORG_ID=org-... doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BOAT_SNAPSHOT=my-dorks-base BRIDGE_CLI=/tmp/bridge/cli.mjs node scripts/prodlike-neon-e2e.mjs'
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { runE2E, sleep } from "./lib/cloud-e2e.mjs";
import { neonHttpSql } from "../src/prodlike/providers.ts";

const { NEON_API_KEY, NEON_ORG_ID } = process.env;
assert.ok(NEON_API_KEY && NEON_ORG_ID, "NEON_API_KEY and NEON_ORG_ID are required");
const RUNS = Number(process.env.RUNS ?? 3);
const APP = fileURLToPath(new URL("../spike/prodlike/app.mjs", import.meta.url));
const API = "https://console.neon.tech/api/v2";
const sql = neonHttpSql();
const ms = (t) => Date.now() - t;

async function neon(method, path, body) {
  for (let i = 0; ; i++) {
    const res = await fetch(API + path, {
      method,
      headers: { authorization: `Bearer ${NEON_API_KEY}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if ((res.status === 423 || res.status === 429) && i < 30) {
      await sleep(500);
      continue;
    }
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    return { status: res.status, body: json };
  }
}
const okNeon = async (method, path, body) => {
  const r = await neon(method, path, body);
  assert.ok(r.status >= 200 && r.status < 300, `Neon ${method} ${path}: ${r.status} ${r.body?.message ?? ""}`);
  return r.body;
};
async function settle(projectId, ops = []) {
  for (const op of ops)
    for (;;) {
      const { operation } = await okNeon("GET", `/projects/${projectId}/operations/${op.id}`);
      if (operation.status === "finished" || operation.status === "skipped") break;
      assert.ok(!["failed", "error", "cancelled"].includes(operation.status), `operation ${op.action} ${operation.status}`);
      await sleep(200);
    }
}
const withDb = (conn, db) => Object.assign(new URL(conn), { pathname: `/${db}` }).toString();
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

await runE2E("prodlike-neon", async (h) => {
  const { call, ok, check, alice, bob, api, log } = h;
  let projectId = null;
  try {
    // 1. The production stand-in: a fresh project, recorded first so the finally below deletes it whatever happens.
    let t = Date.now();
    const created = await okNeon("POST", "/projects", { project: { name: `dorks-prodlike-e2e-${randomBytes(3).toString("hex")}`, org_id: NEON_ORG_ID, region_id: "aws-us-east-2", pg_version: 17 } });
    projectId = created.project.id;
    await settle(projectId, created.operations);
    const mainId = created.branch.id;
    const prodUrl = created.connection_uris[0].connection_uri;
    const prodHost = new URL(prodUrl).hostname;
    check("throwaway Neon project created (the production stand-in)", { project: projectId, name: created.project.name, main: mainId, ms: ms(t) });

    for (const q of [
      "create table customers (id serial primary key, email text not null unique, name text not null, plan text not null)",
      "create table orders (id serial primary key, customer_id int not null references customers(id), cents int not null, at timestamptz not null default now())",
      "insert into customers (email, name, plan) select 'person' || g || '@realmail.example.com', 'Real Person ' || g, (array['free','pro','team'])[1 + g % 3] from generate_series(1, 5000) g",
      "insert into orders (customer_id, cents) select 1 + (g % 5000), 100 * (1 + g % 90) from generate_series(1, 50000) g",
    ])
      await sql(prodUrl, q);
    check(
      "production seeded",
      (await sql(prodUrl, "select (select count(*) from customers)::int as customers, (select count(*) from orders)::int as orders, pg_size_pretty(pg_database_size('neondb')) as size")).rows[0],
    );

    // 2. The scrubbed parent: a branch of production, PII rewritten, rewritten tables vacuumed (a copy-on-write child shares pages, so a
    // dead tuple would still hold the old email), and the box role created on this branch only.
    t = Date.now();
    const sb = await okNeon("POST", `/projects/${projectId}/branches`, { branch: { name: "scrubbed", parent_id: mainId }, endpoints: [{ type: "read_write" }] });
    await settle(projectId, sb.operations);
    const scrubbedId = sb.branch.id;
    const scrubUrl = (await okNeon("GET", `/projects/${projectId}/connection_uri?branch_id=${scrubbedId}&database_name=neondb&role_name=neondb_owner`)).uri;
    for (const q of ["update customers set email = 'user' || id || '@example.test', name = 'Customer ' || id", "vacuum full customers", "vacuum full orders"]) await sql(scrubUrl, q);
    const role = await okNeon("POST", `/projects/${projectId}/branches/${scrubbedId}/roles`, { role: { name: "dorks_box" } });
    await settle(projectId, role.operations);
    for (const q of ["grant usage, create on schema public to dorks_box", "grant all on all tables in schema public to dorks_box", "grant all on all sequences in schema public to dorks_box"])
      await sql(scrubUrl, q);
    const scrub = (await sql(scrubUrl, "select count(*) filter (where email not like '%@example.test' or name like 'Real Person%')::int as unscrubbed, count(*)::int as customers from customers"))
      .rows[0];
    assert.equal(scrub.unscrubbed, 0);
    const mainRoles = (await okNeon("GET", `/projects/${projectId}/branches/${mainId}/roles`)).roles.map((r) => r.name);
    assert.equal(mainRoles.includes("dorks_box"), false, "the box role does not exist on production");
    check("scrubbed parent branch: PII rewritten and vacuumed, box role on it only", { scrubbed: scrubbedId, ...scrub, productionRoles: mainRoles, ms: ms(t) });

    // 3. The data source: provider neon, the API key as its credential.
    const source = { provider: "neon", config: { projectId, parentBranchId: scrubbedId, database: "neondb", role: "dorks_box", maxCu: 0.25, ttlHours: 2 }, credential: NEON_API_KEY };
    await ok(call("PUT", api("/data-source"), { token: alice.token, body: source }), "set data source");
    const view = await ok(call("GET", api("/data-source"), { token: bob.token }), "view");
    assert.equal(JSON.stringify(view).includes(NEON_API_KEY), false);
    const checked = await ok(call("POST", api("/data-source/check"), { token: alice.token }), "check");
    assert.equal(checked.ok, true, checked.detail);
    assert.match(checked.detail, /branch from scrubbed/);
    check("data source set: neon, the members' view without the key", { view: view.dataSource.config, check: checked.detail });

    const proof = (secret, method, path, body) => {
      const ts = String(Date.now());
      const digest = `${method} ${path} ${createHash("sha256").update(body).digest("hex")}`;
      return `DorksBridge ${ts}.${createHmac("sha256", secret).update(`bridge|${ts}|${digest}`).digest("hex")}`;
    };
    const timings = [];
    for (let run = 1; run <= RUNS; run++) {
      // 4. A session: its branch, made beside its box.
      const t0 = Date.now();
      const s = await h.startSession(run === 1 ? `Run this exact shell command and reply with only the single JSON line it prints, nothing else: node ${APP} check` : "Say ok.");
      const branch = await h.waitFor(
        "the branch",
        async () => {
          const b = (await ok(call("GET", api(`/dorks/${s.id}/data-branch`), { token: bob.token }), "branch")).branch;
          return b && b.state !== "creating" ? b : null;
        },
        90_000,
      );
      assert.equal(branch.state, "ready", branch.error ?? "");
      const sinceStart = ms(t0);
      const nb = (await okNeon("GET", `/projects/${projectId}/branches/${branch.ref}`)).branch;
      assert.equal(nb.parent_id, scrubbedId);

      // 5. configure: this branch's URL, as the box role, and nothing of the key.
      const cpath = `/v1/bridge/${s.id}/rpc`;
      const cbody = JSON.stringify({ op: "configure" });
      const cfg = await ok(call("POST", cpath, { body: cbody, headers: { authorization: proof(h.secretOf(s.id), "POST", cpath, cbody) } }), "configure");
      assert.equal(JSON.stringify(cfg.result).includes(NEON_API_KEY), false);
      const boxUrl = cfg.result.env.DATABASE_URL;
      const bu = new URL(boxUrl);
      assert.equal(bu.username, "dorks_box");
      assert.equal(cfg.result.env.PREVIEW_ENV_DB_BRANCH, branch.ref);

      // 6. First connect over the wire (pg, TLS): the branch's compute starts on it.
      const tc = Date.now();
      const client = new pg.Client({ connectionString: boxUrl, ssl: { rejectUnauthorized: true } });
      await client.connect();
      const firstConnect = ms(tc);
      const r = (
        await client.query("select current_user as role, (select count(*) from customers)::int as customers, (select count(*) from customers where email not like '%@example.test')::int as unscrubbed")
      ).rows[0];
      const firstQuery = ms(tc);
      await client.end();
      assert.deepEqual(r, { role: "dorks_box", customers: 5000, unscrubbed: 0 });

      // 7. The box's credential works nowhere else: production (no such role there) and the scrubbed parent (another password).
      const tryConn = async (host) => {
        const u = new URL(boxUrl);
        u.hostname = host;
        const c = new pg.Client({ connectionString: u.toString(), ssl: { rejectUnauthorized: true } });
        try {
          await c.connect();
          await c.end();
          return "connected";
        } catch (e) {
          return e.message;
        }
      };
      const isolation = { production: await tryConn(prodHost), scrubbedParent: await tryConn(new URL(scrubUrl).hostname) };
      assert.match(isolation.production, /password authentication failed|role .* does not exist/);
      assert.match(isolation.scrubbedParent, /password authentication failed/);

      let app = null;
      if (run === 1) {
        h.startBridge(s.id, { BRIDGE_PORT: process.env.E2E_BRIDGE_PORT ?? "4758" });
        const line = await h.waitFor("the app's JSON", () => s.assistantText().find((x) => x.includes("prodlikeCheck")), 240_000);
        app = JSON.parse(line.slice(line.indexOf("{"), line.lastIndexOf("}") + 1)).prodlikeCheck;
        assert.equal(app.role, "dorks_box");
        assert.equal(app.customers, 5000);
        assert.equal(app.unscrubbed, 0);
        assert.equal((await sql(prodUrl, "select to_regclass('public.agent_notes') as t")).rows[0].t, null, "the agent's write stayed on its branch");
      }

      // 8. The session ends: the branch is deleted at Neon.
      const td = Date.now();
      await ok(call("DELETE", api(`/dorks/${s.id}`), { token: alice.token }), "delete");
      await h.waitFor("the branch deleted at Neon", async () => (await neon("GET", `/projects/${projectId}/branches/${branch.ref}`)).status === 404, 90_000);
      const deleteMs = ms(td);
      const tm = { run, branch: branch.ref, createMs: branch.createMs, readySinceSessionStart: sinceStart, firstConnectMs: firstConnect, firstQueryMs: firstQuery, deleteMs };
      timings.push(tm);
      check(`run ${run}: copy-on-write branch from the scrubbed parent, URL in configure, first connect timed, isolated, deleted at Neon`, { ...tm, isolation, ...(app ? { app } : {}) });
    }
    check("timings over the runs (ms)", {
      createMs: timings.map((x) => x.createMs),
      firstConnectMs: timings.map((x) => x.firstConnectMs),
      firstQueryMs: timings.map((x) => x.firstQueryMs),
      deleteMs: timings.map((x) => x.deleteMs),
      median: { createMs: median(timings.map((x) => x.createMs)), firstConnectMs: median(timings.map((x) => x.firstConnectMs)) },
    });
    const left = (await okNeon("GET", `/projects/${projectId}/branches`)).branches.map((b) => b.name);
    assert.deepEqual(left.sort(), ["main", "scrubbed"]);
    check("no box branch left in the project", { branches: left });
  } finally {
    if (projectId) {
      const del = await neon("DELETE", `/projects/${projectId}`);
      let gone = false;
      for (let i = 0; i < 30 && !gone; i++) {
        gone = (await neon("GET", `/projects/${projectId}`)).status === 404;
        if (!gone) await sleep(1000);
      }
      log(`cleanup: DELETE project ${projectId} -> ${del.status}; GET -> ${gone ? "404 (gone)" : "still there"}`);
      if (gone) check("throwaway project deleted", { project: projectId });
    }
  }
});
