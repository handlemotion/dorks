// Prod-like testing, v0 (docs/prod-like-testing.md), end to end through a REAL cloud session (scripts/lib/cloud-e2e.mjs: real
// s2, Boat, Claude and bridge): a throwaway Neon database stands in for production, gets a scrubbed and locked golden copy, and
// becomes the org's data source (pg_template). The session's create job makes the box's own database beside its Boat sandbox,
// configure hands the agent only that database's URL as DATABASE_URL, the agent runs the app (spike/prodlike/app.mjs, plain pg over
// TLS) against it, and deleting the session drops the database and its role. Never prints a connection string.
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BOAT_SNAPSHOT=my-dorks-base BRIDGE_CLI=/tmp/bridge/cli.mjs node scripts/prodlike-e2e.mjs'
//
// PRODLIKE_ADMIN_URL: an owner connection string to a Neon database to use as "production" (it is reseeded!). Unset: a fresh
// Claimable Postgres database from neon.new (no account; it expires after 72 hours). Build BRIDGE_CLI from a dorks checkout with
// DORKS_BUILD_OUT=/tmp/bridge/cli.mjs node infra/bridge/scripts/build.mjs.
import assert from "node:assert/strict";
import { createHmac, createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { runE2E, sleep } from "./lib/cloud-e2e.mjs";
import { neonHttpSql } from "../src/prodlike/providers.ts";

const sql = neonHttpSql();
const withDb = (conn, db) => Object.assign(new URL(conn), { pathname: `/${db}` }).toString();
const GOLDEN = "dorks_golden";
const APP = fileURLToPath(new URL("../spike/prodlike/app.mjs", import.meta.url));

let adminUrl = process.env.PRODLIKE_ADMIN_URL;
let claim = null;
if (!adminUrl) {
  const res = await fetch("https://neon.new/api/v1/database", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ref: "agent-skills" }) });
  const d = await res.json();
  assert.ok(d.connection_string, `neon.new: ${res.status}`);
  adminUrl = d.connection_string;
  claim = { project: d.neon_project_id, expiresAt: d.expires_at };
}
const prod = withDb(adminUrl, "neondb");
const pgdb = withDb(adminUrl, "postgres");
const ownerPassword = decodeURIComponent(new URL(adminUrl).password);

await runE2E("prodlike", async (h) => {
  const { call, ok, check, alice, bob, mallory, api, log } = h;
  if (claim) log(`"production": a fresh neon.new database, project ${claim.project}, expires ${claim.expiresAt}`);

  // 1. "Production": customers with real-looking emails and names, and their orders.
  for (const q of [
    "drop table if exists orders",
    "drop table if exists customers",
    "drop table if exists agent_notes",
    "create table customers (id serial primary key, email text not null unique, name text not null, plan text not null)",
    "create table orders (id serial primary key, customer_id int not null references customers(id), cents int not null, at timestamptz not null default now())",
    "insert into customers (email, name, plan) select 'person' || g || '@realmail.example.com', 'Real Person ' || g, (array['free','pro','team'])[1 + g % 3] from generate_series(1, 500) g",
    "insert into orders (customer_id, cents) select 1 + (g % 500), 100 * (1 + g % 90) from generate_series(1, 2000) g",
  ])
    await sql(prod, q);
  check("production stand-in seeded", (await sql(prod, "select (select count(*) from customers)::int as customers, (select count(*) from orders)::int as orders")).rows[0]);

  // 2. The scrubbed golden (the snapshot recipe the owner approves; the platform would run it on a schedule): copied through
  // postgres_fdw with PII rewritten in the SELECT, so it never lands in the golden; then the foreign server and its user mapping
  // (which holds the owner's password) are dropped, and the golden is locked so nobody connects to it but CREATE DATABASE TEMPLATE.
  let t = Date.now();
  await sql(pgdb, `drop database if exists ${GOLDEN} with (force)`);
  await sql(pgdb, `create database ${GOLDEN}`);
  const golden = withDb(adminUrl, GOLDEN);
  const host = new URL(adminUrl).hostname.replace("-pooler", "");
  const user = new URL(adminUrl).username;
  for (const q of [
    "create extension postgres_fdw",
    `create server prod foreign data wrapper postgres_fdw options (host '${host}', dbname 'neondb', sslmode 'require')`,
    `create user mapping for current_user server prod options (user '${user}', password '${ownerPassword.replaceAll("'", "''")}')`,
    "create schema prod_src",
    "import foreign schema public limit to (customers, orders) from server prod into prod_src",
    "create table customers as select id, 'user' || id || '@example.test' as email, 'Customer ' || id as name, plan from prod_src.customers",
    "create table orders as select id, customer_id, cents, at from prod_src.orders",
    "alter table customers add primary key (id)",
    "alter table orders add primary key (id)",
    "drop schema prod_src cascade",
    "drop server prod cascade",
    "drop extension postgres_fdw",
  ])
    await sql(golden, q);
  const g = (
    await sql(
      golden,
      "select (select count(*) from customers)::int as customers, (select count(*) from customers where email not like '%@example.test')::int as unscrubbed, (select count(*) from pg_user_mappings)::int as user_mappings",
    )
  ).rows[0];
  assert.deepEqual(g, { customers: 500, unscrubbed: 0, user_mappings: 0 });
  await sql(pgdb, `alter database ${GOLDEN} with allow_connections false`);
  check("golden built: PII rewritten, no user mapping left, locked", { ...g, ms: Date.now() - t });

  // 3. Setup: the owner connects the data source; members see it without the credential, and cannot change it.
  const source = { provider: "pg_template", config: { golden: GOLDEN }, credential: adminUrl };
  const refused = {
    member: (await call("PUT", api("/data-source"), { token: bob.token, body: source })).status,
    outsider: (await call("GET", api("/data-source"), { token: mallory.token })).status,
    badHost: (await call("PUT", api("/data-source"), { token: alice.token, body: { ...source, credential: "postgresql://u:p@10.0.0.5/prod" } })).status,
    reservedVar: (await call("PUT", api("/data-source"), { token: alice.token, body: { ...source, envVar: "CLAUDE_CODE_OAUTH_TOKEN" } })).status,
  };
  assert.deepEqual(refused, { member: 403, outsider: 404, badHost: 400, reservedVar: 400 });
  await ok(call("PUT", api("/data-source"), { token: alice.token, body: source }), "set data source");
  const view = await ok(call("GET", api("/data-source"), { token: bob.token }), "view");
  assert.equal(JSON.stringify(view).includes(ownerPassword), false, "the view never carries the credential");
  const checked = await ok(call("POST", api("/data-source/check"), { token: alice.token }), "check");
  assert.equal(checked.ok, true, checked.detail);
  check("data source set by the owner: refused to members and outsiders, a non-Neon host and a reserved variable; view without the credential", { refused, view: view.dataSource, check: checked });

  // 4. A session: its create job makes the branch while Boat makes the box.
  const t0 = Date.now();
  const s = await h.startSession(`Run this exact shell command and reply with only the single JSON line it prints, nothing else: node ${APP} check`);
  const branch = await h.waitFor(
    "the branch",
    async () => {
      const b = (await ok(call("GET", api(`/dorks/${s.id}/data-branch`), { token: bob.token }), "branch")).branch;
      return b && b.state !== "creating" ? b : null;
    },
    60_000,
  );
  assert.equal(branch.state, "ready", branch.error ?? "");
  const dbName = branch.ref;
  assert.equal(dbName, `dorks_${s.id.replaceAll("-", "")}`);
  check("branch made beside the box", { ref: dbName, createMs: branch.createMs, sinceSessionStartMs: Date.now() - t0 });

  // 5. What configure hands the bridge: the branch's URL as DATABASE_URL, and nothing of the data source's credential.
  const proof = (secret, method, path, body) => {
    const ts = String(Date.now());
    const digest = `${method} ${path} ${createHash("sha256").update(body).digest("hex")}`;
    return `DorksBridge ${ts}.${createHmac("sha256", secret).update(`bridge|${ts}|${digest}`).digest("hex")}`;
  };
  const cpath = `/v1/bridge/${s.id}/rpc`;
  const cbody = JSON.stringify({ op: "configure" });
  const cfg = await ok(call("POST", cpath, { body: cbody, headers: { authorization: proof(h.secretOf(s.id), "POST", cpath, cbody) } }), "configure");
  const boxUrl = cfg.result.env.DATABASE_URL;
  assert.ok(boxUrl, "DATABASE_URL in the agent's environment");
  const bu = new URL(boxUrl);
  assert.deepEqual([bu.username, bu.pathname.slice(1), cfg.result.env.PREVIEW_ENV_DB_BRANCH], [dbName, dbName, dbName]);
  assert.equal(JSON.stringify(cfg.result).includes(ownerPassword), false, "configure never carries the owner's credential");
  check("configure: DATABASE_URL is the box's own database and role; the owner's credential is nowhere in it", { user: bu.username, db: bu.pathname.slice(1), host: bu.hostname });

  // 6. The box's credential reaches nothing else: production's tables, the golden, another database.
  const denied = async (conn, q) =>
    sql(conn, q).then(
      () => "allowed",
      (e) => e.message,
    );
  const isolation = {
    prodCustomers: await denied(withDb(boxUrl, "neondb"), "select count(*) from customers"),
    golden: await denied(withDb(boxUrl, GOLDEN), "select 1"),
  };
  assert.match(isolation.prodCustomers, /permission denied/);
  assert.match(isolation.golden, /not currently accepting connections|permission denied/);
  check("isolation: the box role cannot read production or open the golden", isolation);

  // 7. The real agent in the real session runs the app, which connects with pg over TLS to its branch.
  h.startBridge(s.id, { BRIDGE_PORT: process.env.E2E_BRIDGE_PORT ?? "4758" }); // 4748 is taken when this runs inside a dorks box
  const line = await h.waitFor("the app's JSON", () => s.assistantText().find((x) => x.includes("prodlikeCheck")), 240_000);
  const app = JSON.parse(line.slice(line.indexOf("{"), line.lastIndexOf("}") + 1)).prodlikeCheck;
  assert.equal(app.database, dbName);
  assert.equal(app.role, dbName);
  assert.equal(app.customers, 500);
  assert.equal(app.unscrubbed, 0);
  assert.ok(app.wroteNote >= 1);
  const prodNotes = (await sql(prod, "select to_regclass('public.agent_notes') as t")).rows[0].t;
  assert.equal(prodNotes, null, "the agent's migration and write stayed on its branch");
  check("agent ran the app in its session: connected to its branch, scrubbed data, its write stayed off production", {
    app,
    prodHasAgentNotes: prodNotes !== null,
    readyMsAfterStart: Date.now() - t0,
  });

  // 8. The session ends: the destroy job drops the database and its role.
  const tDel = Date.now();
  await ok(call("DELETE", api(`/dorks/${s.id}`), { token: alice.token }), "delete");
  const gone = await h.waitFor(
    "the branch dropped",
    async () => {
      const r = (await sql(pgdb, "select (select count(*) from pg_database where datname = $1)::int as dbs, (select count(*) from pg_roles where rolname = $1)::int as roles", [dbName])).rows[0];
      return r.dbs === 0 && r.roles === 0 ? r : null;
    },
    60_000,
  );
  const left = (await ok(call("GET", api("/data-source"), { token: alice.token }), "view")).dataSource.branches;
  assert.equal(left, 0);
  check("session deleted: its database and role are gone at Neon, no branch row left", { ...gone, branchesLeft: left, ms: Date.now() - tDel });
  await sleep(500);
});
