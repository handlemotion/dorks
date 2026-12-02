// Prod-like setup, end to end (docs/prod-like-testing.md, "Setup"): Connect Neon, click production, and the rest is automatic. Runs
// through scripts/lib/cloud-e2e.mjs (wrangler dev --local with REAL s2 and REAL Boat sessions) against a REAL Neon account:
//
//   1. A throwaway Neon project is production: customers with emails, names, phones, addresses, IPs, birthdays, notes and JSON that
//      hold emails, an API token, an enum, an audit trigger, a materialized view of the emails, orders.
//   2. Connect Neon through Neon's OAuth flow, played by scripts/fake-neon-oauth.mjs (Neon gives OAuth clients to partners only): PKCE,
//      code exchange, the access token it hands out being the real API key. The owner sees their projects and clicks a build's production.
//   3. The build's first copy runs on the Queue: a branch of production, default masks, VACUUM (FULL, ANALYZE), the check, the box role,
//      the branch's compute deleted; the build's parent, not an org data source; the nightly refresh automation is on.
//   4. A REAL session on the build: configure hands the box DATABASE_URL on its own branch of the scrubbed parent; pg over TLS sees no real email
//      anywhere (tables, the audit table, the materialized view, pg_stats), can migrate, and cannot log in to production.
//   5. Fail closed: rules that keep the notes (which hold emails) fail the check; the build keeps the parent it had.
//   6. The refresh automation (Run now): a new parent; the old one is retired while a box still branches from it, deleted after.
//      A column added in production since is masked by default.
//   7. The advanced path: a Postgres URL (another throwaway project, as if outside Neon) copied through postgres_fdw into a project
//      Dorks makes in the account; a session's branch of it has the masked rows, keys and identity columns.
//   8. Disconnect: 409 while a session has a branch; then the copy's project and the scrubbed branches are deleted at Neon.
// Every project made is deleted at the end, pass or fail. Never prints the key or a connection string.
//
//   NEON_API_KEY=... NEON_ORG_ID=org-... doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BOAT_SNAPSHOT=my-dorks-base BRIDGE_CLI=/tmp/bridge/cli.mjs node scripts/prodlike-setup-e2e.mjs'
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import pg from "pg";
import { runE2E, sleep } from "./lib/cloud-e2e.mjs";
import { fakeNeonOAuth } from "./fake-neon-oauth.mjs";
import { neonHttpSql } from "../src/prodlike/providers.ts";

const { NEON_API_KEY, NEON_ORG_ID } = process.env;
assert.ok(NEON_API_KEY, "NEON_API_KEY is required");
const API = "https://console.neon.tech/api/v2";
const sql = neonHttpSql();
const CLIENT = { clientId: "dorks-e2e", clientSecret: randomBytes(16).toString("hex") };
const oauth = await fakeNeonOAuth({ ...CLIENT, accessToken: NEON_API_KEY });

async function neon(method, path, body) {
  for (let i = 0; ; i++) {
    const res = await fetch(API + path, {
      method,
      headers: { authorization: `Bearer ${NEON_API_KEY}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if ((res.status === 423 || res.status === 429) && i < 40) {
      await sleep(500);
      continue;
    }
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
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
const projects = new Set();
async function makeProject(label) {
  const created = await okNeon("POST", "/projects", { project: { name: `dorks-e2e-${label}-${randomBytes(3).toString("hex")}`, pg_version: 17, ...(NEON_ORG_ID ? { org_id: NEON_ORG_ID } : {}) } });
  projects.add(created.project.id);
  await settle(created.project.id, created.operations);
  return { id: created.project.id, name: created.project.name, main: created.branch.id, url: created.connection_uris[0].connection_uri };
}

const SEED = [
  "create type plan as enum ('free', 'pro', 'team')",
  `create table customers (id serial primary key, email text not null unique, first_name text not null, last_name text not null, phone text, street_address text,
     signup_ip inet, date_of_birth date, plan plan not null default 'free', notes text, metadata jsonb, api_token text not null, created_at timestamptz not null default now())`,
  "create table orders (id serial primary key, customer_id int not null references customers(id), cents int not null, status text not null default 'paid', at timestamptz not null default now())",
  "create table audit_log (id serial primary key, customer_id int, old_email text, at timestamptz not null default now())",
  `create function log_email() returns trigger language plpgsql as $$ begin insert into audit_log (customer_id, old_email) values (old.id, old.email); return new; end $$`,
  "create trigger customers_email_audit after update of email on customers for each row execute function log_email()",
  `insert into customers (email, first_name, last_name, phone, street_address, signup_ip, date_of_birth, plan, notes, metadata, api_token)
   select 'person' || g || '@realmail.io', 'Ada' || g, 'Lovelace' || g, '+1 415 555 ' || lpad(g::text, 4, '0'), g || ' Market Street', ('10.0.' || (g % 250) || '.' || (g % 200))::inet,
     date '1980-03-14' + g, (array['free','pro','team'])[1 + g % 3]::plan, case when g % 3 = 0 then 'Prefers email: person' || g || '@realmail.io' else 'VIP' end,
     case when g % 2 = 0 then jsonb_build_object('contact', 'person' || g || '@realmail.io', 'tier', g % 5) else jsonb_build_object('tier', g % 5) end, md5('tok' || g)
   from generate_series(1, 2000) g`,
  "insert into orders (customer_id, cents) select 1 + (g % 2000), 100 * (1 + g % 90) from generate_series(1, 20000) g",
  "insert into audit_log (customer_id, old_email) select g, 'previous' || g || '@realmail.io' from generate_series(1, 50) g",
  "create materialized view customer_emails as select id, email from customers",
  "analyze",
];
const REAL = "realmail\\.io";

await runE2E(
  "prodlike-setup",
  async (h) => {
    const { call, ok, check, alice, bob, api, log, waitFor } = h;
    const proof = (secret, method, path, body) => {
      const ts = String(Date.now());
      const digest = `${method} ${path} ${createHash("sha256").update(body).digest("hex")}`;
      return `DorksBridge ${ts}.${createHmac("sha256", secret).update(`bridge|${ts}|${digest}`).digest("hex")}`;
    };
    const configure = async (id) => {
      const path = `/v1/bridge/${id}/rpc`;
      const body = JSON.stringify({ op: "configure" });
      return (await ok(call("POST", path, { body, headers: { authorization: proof(h.secretOf(id), "POST", path, body) } }), "configure")).result;
    };
    const view = async () => ok(call("GET", api("/prodlike/data"), { token: alice.token }), "setup view");
    // The build whose production this run sets (production is per build: src/prodlike/setup.ts).
    let buildId = null;
    const P = (path = "") => api(`/prodlike/data/build/${buildId}${path}`);
    const pview = async () => ok(call("GET", P(), { token: alice.token }), "build production view");
    const waitBuild = async (id, what) => {
      const b = await waitFor(
        what,
        async () => {
          const v = await pview();
          const b = v.copies.find((x) => x.id === id);
          return b && (b.state === "ready" || b.state === "failed") ? b : null;
        },
        600_000,
      );
      return b;
    };
    const query = async (url, q) => {
      const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: true } });
      await c.connect();
      try {
        return (await c.query(q)).rows;
      } finally {
        await c.end();
      }
    };
    const PII = `select (select count(*) from customers where email ~ '${REAL}' or notes ~ '${REAL}' or metadata::text ~ '${REAL}' or first_name like 'Ada%' or phone like '+1 415%' or street_address like '%Market%')::int as customers,
      (select count(*) from audit_log where old_email ~ '${REAL}')::int as audit, (select count(*) from customer_emails where email ~ '${REAL}')::int as matview,
      (select count(*) from pg_stats where schemaname = 'public' and (most_common_vals::text ~ '${REAL}' or histogram_bounds::text ~ '${REAL}'))::int as stats,
      (select count(*) from customers)::int as rows, (select count(*) from orders)::int as orders`;

    try {
      // 1. Production.
      let t = Date.now();
      const prod = await makeProject("prod");
      for (const q of SEED) await sql(prod.url, q);
      check("production stand-in seeded (a throwaway Neon project)", {
        project: prod.id,
        ...(await sql(prod.url, "select (select count(*) from customers)::int as customers, (select count(*) from orders)::int as orders")).rows[0],
        ms: Date.now() - t,
      });

      // 2. Connect Neon: the button's URL, Neon's consent (the stand-in), the Worker's callback, back to the app.
      const before = await view();
      assert.equal(before.allowed, true);
      assert.equal(before.neon.connected, false);
      assert.equal(before.neon.oauthAvailable, true);
      assert.equal((await call("POST", api("/prodlike/data/neon/connect"), { token: bob.token, body: {} })).status, 403, "a member cannot connect");
      const { url } = await ok(call("POST", api("/prodlike/data/neon/connect"), { token: alice.token, body: { returnTo: "http://127.0.0.1:4747/settings/prodlike" } }), "connect");
      let at = url;
      const hops = [];
      for (let i = 0; i < 5 && !at.startsWith("http://127.0.0.1:4747"); i++) {
        const r = await fetch(at, { redirect: "manual" });
        assert.equal(r.status, 302, `${new URL(at).pathname} answered ${r.status}: ${await r.text()}`);
        hops.push(new URL(at).pathname);
        at = new URL(r.headers.get("location"), at).href;
      }
      assert.equal(new URL(at).searchParams.get("neon"), "connected");
      const connected = await view();
      assert.equal(connected.neon.connected, true);
      assert.equal(connected.neon.method, "oauth");
      assert.ok(!JSON.stringify(connected).includes(NEON_API_KEY), "the token never comes back");
      check("Connect Neon: OAuth with PKCE, one click, back in the app", { hops, back: at.replace(/\?.*/, "?neon=connected"), scopes: oauth.state.scopes, exchanges: oauth.state.exchanges });

      // 3. The owner clicks the build's production. Everything else is automatic.
      buildId = (await ok(call("POST", api("/builds"), { token: alice.token, body: { name: "Shop" } }), "build")).id;
      const { projects: list } = await ok(call("GET", api("/prodlike/data/neon/projects"), { token: alice.token }), "projects");
      assert.ok(
        list.some((p) => p.id === prod.id),
        "production is listed",
      );
      t = Date.now();
      const chosen = await ok(call("PUT", P("/source"), { token: alice.token, body: { projectId: prod.id, timezone: "Europe/Paris" } }), "choose production");
      const first = await waitBuild(chosen.copyId, "the first copy");
      assert.equal(first.state, "ready", first.error);
      const v1 = { ...(await pview()), refresh: (await view()).refresh };
      assert.equal(v1.state, "ready");
      const rule = (table, column) => v1.rules.columns.find((c) => c.table === table && c.column === column)?.strategy;
      const defaults = Object.fromEntries(
        [
          ["customers", "email"],
          ["customers", "first_name"],
          ["customers", "last_name"],
          ["customers", "phone"],
          ["customers", "street_address"],
          ["customers", "signup_ip"],
          ["customers", "date_of_birth"],
          ["customers", "notes"],
          ["customers", "metadata"],
          ["customers", "api_token"],
          ["audit_log", "old_email"],
          ["orders", "status"],
          ["customers", "plan"],
        ].map(([t, c]) => [`${t}.${c}`, rule(t, c)]),
      );
      assert.deepEqual(defaults, {
        "customers.email": "email",
        "customers.first_name": "name",
        "customers.last_name": "name",
        "customers.phone": "phone",
        "customers.street_address": "address",
        "customers.signup_ip": "ip",
        "customers.date_of_birth": "date",
        "customers.notes": "redact",
        "customers.metadata": "redact",
        "customers.api_token": "hash",
        "audit_log.old_email": "email",
        "orders.status": "keep",
        "customers.plan": "keep",
      });
      assert.ok(v1.refresh?.enabled, "the nightly refresh is on");
      const autos = await ok(call("GET", api("/automations"), { token: alice.token }), "automations");
      const auto = autos.find((a) => a.id === v1.refresh.automationId);
      assert.equal(auto.name, "Refresh Verification data nightly");
      assert.equal(auto.enabled, true);
      assert.equal(auto.system, "prodlike_refresh");
      assert.equal((await ok(call("GET", api("/data-source"), { token: bob.token }), "data source")).dataSource, null, "the build's production is not an org data source");
      const parentEndpoints = (await okNeon("GET", `/projects/${prod.id}/branches/${v1.parent.branchId}/endpoints`)).endpoints;
      assert.equal(parentEndpoints.length, 0, "the parent has no compute: nothing connects to it");
      const prodRoles = (await okNeon("GET", `/projects/${prod.id}/branches/${prod.main}/roles`)).roles.map((r) => r.name);
      assert.ok(!prodRoles.includes("dorks_box"));
      check("one click on the build's production: first copy ready, default masks, nightly refresh on", {
        sinceClickMs: Date.now() - t,
        stats: first.stats,
        masked: v1.rules.masked,
        nextRefresh: new Date(v1.refresh.nextRunAt).toISOString(),
        productionRoles: prodRoles,
      });

      // Isolation between orgs (D1 rows are scoped by org id in every query): an outsider and an org of their own see nothing of this one.
      const mallory = h.mallory;
      const other = (await ok(call("POST", "/api/auth/organization/create", { token: mallory.token, body: { name: "Other team", slug: `other-${randomBytes(4).toString("hex")}` } }), "other org")).id;
      const outsider = {
        view: (await call("GET", api("/prodlike/data"), { token: mallory.token })).status,
        dataSource: (await call("GET", api("/data-source"), { token: mallory.token })).status,
        projects: (await call("GET", api("/prodlike/data/neon/projects"), { token: mallory.token })).status,
        production: (await call("GET", P(), { token: mallory.token })).status,
        source: (await call("PUT", P("/source"), { token: mallory.token, body: { projectId: prod.id } })).status,
        copies: (await call("POST", P("/copies"), { token: mallory.token })).status,
      };
      assert.deepEqual(outsider, { view: 404, dataSource: 404, projects: 404, production: 404, source: 404, copies: 404 });
      const own = await ok(call("GET", `/v1/orgs/${other}/api/prodlike/data`, { token: mallory.token }), "other org's view");
      assert.equal(own.neon.connected, false);
      assert.equal(own.productions, 0);
      assert.equal((await call("GET", `/v1/orgs/${other}/api/prodlike/data/build/${buildId}`, { token: mallory.token })).status, 404, "another org's build is not theirs");
      assert.equal((await ok(call("GET", `/v1/orgs/${other}/api/data-source`, { token: mallory.token }), "other ds")).dataSource, null);
      assert.equal((await call("GET", `/v1/orgs/${other}/api/prodlike/data/neon/projects`, { token: mallory.token })).status, 409, "no Neon connection of its own, and none borrowed");
      const member = {
        projects: (await call("GET", api("/prodlike/data/neon/projects"), { token: bob.token })).status,
        source: (await call("PUT", P("/source"), { token: bob.token, body: { projectId: prod.id } })).status,
      };
      assert.deepEqual(member, { projects: 403, source: 403 });
      check("isolation: an outsider gets 404 on every route of this org; their own org sees no source, parent, data source or Neon connection; a member cannot change it", { outsider, member });

      // 4. A real session: its branch, from the new scrubbed parent.
      const s = await h.startSession("Say ok.", alice, { buildId });
      const branch = await waitFor(
        "the session's branch",
        async () => {
          const b = (await ok(call("GET", api(`/dorks/${s.id}/data-branch`), { token: bob.token }), "branch")).branch;
          return b && b.state !== "creating" ? b : null;
        },
        120_000,
      );
      assert.equal(branch.state, "ready", branch.error ?? "");
      assert.equal((await okNeon("GET", `/projects/${prod.id}/branches/${branch.ref}`)).branch.parent_id, v1.parent.branchId);
      assert.equal((await call("GET", `/v1/orgs/${other}/api/dorks/${s.id}/data-branch`, { token: mallory.token })).status, 404, "another org cannot read this session's branch");
      const cfg = await configure(s.id);
      assert.ok(!JSON.stringify(cfg).includes(NEON_API_KEY));
      const boxUrl = cfg.env.DATABASE_URL;
      const pii = (await query(boxUrl, PII))[0];
      assert.deepEqual(pii, { customers: 0, audit: 0, matview: 0, stats: 0, rows: 2000, orders: 20000 });
      const sample = (
        await query(
          boxUrl,
          "select email, first_name, phone, street_address, host(signup_ip) as ip, date_of_birth::text as dob, notes, metadata::text as metadata, plan::text from customers order by id limit 1",
        )
      )[0];
      const trig = (await query(boxUrl, "select tgenabled::text as e from pg_trigger where tgname = 'customers_email_audit'"))[0].e;
      assert.equal(trig, "O", "the audit trigger is on again");
      await query(boxUrl, "alter table customers add column agent_col text; create table agent_notes (id serial primary key, body text)");
      const tryProd = await query(Object.assign(new URL(boxUrl), { hostname: new URL(prod.url).hostname }).toString(), "select 1").then(
        () => "connected",
        (e) => e.message,
      );
      assert.match(tryProd, /password authentication failed|role .* does not exist/);
      assert.equal((await sql(prod.url, "select to_regclass('public.agent_notes') as t")).rows[0].t, null);
      check("a real session's branch of the scrubbed parent: no real email in tables, audit, matview or pg_stats; migrates; production refuses its credential", {
        branch: branch.ref,
        createMs: branch.createMs,
        sample,
        boxAccess: first.stats.boxAccess,
        production: tryProd,
      });

      // 5. Fail closed: keeping the notes (they hold emails) fails the check, and boxes keep the parent they had.
      const keepNotes = v1.rules.columns.map((c) => ({ schema: c.schema, table: c.table, column: c.column, strategy: c.table === "customers" && c.column === "notes" ? "keep" : c.strategy }));
      const bad = await ok(call("PUT", P("/rules"), { token: alice.token, body: { rules: keepNotes } }), "rules: keep notes");
      const failed = await waitBuild(bad.copyId, "the build with notes kept");
      assert.equal(failed.state, "failed");
      assert.match(failed.error, /customers\.notes: \d+ sampled value\(s\) contain an email address/);
      const v2 = await pview();
      assert.equal(v2.parent.branchId, v1.parent.branchId, "the parent did not change");
      assert.equal((await neon("GET", `/projects/${prod.id}/branches`)).body.branches.filter((b) => b.name.startsWith("dorks-scrubbed-")).length, 1, "the failed branch was deleted");
      const back = await ok(
        call("PUT", P("/rules"), { token: alice.token, body: { rules: v1.rules.columns.map(({ schema, table, column, strategy }) => ({ schema, table, column, strategy })) } }),
        "rules: back",
      );
      const good = await waitBuild(back.copyId, "the rebuild with the defaults");
      assert.equal(good.state, "ready", good.error);
      const v3 = await pview();
      assert.notEqual(v3.parent.branchId, v1.parent.branchId);
      check("fail closed: notes kept -> the check found emails, the build failed, its branch deleted, boxes kept their parent; reverted -> rebuilt", {
        error: failed.error.slice(0, 160),
        parent: v3.parent.name,
        reviewedBy: !!v3.rules.reviewedBy,
      });

      // 6. The refresh automation, with a column new in production. The old parents go once no box branches from them.
      await sql(prod.url, "alter table customers add column backup_email text");
      await sql(prod.url, "update customers set backup_email = 'backup' || id || '@realmail.io'");
      const retiredBefore = (await neon("GET", `/projects/${prod.id}/branches/${v1.parent.branchId}`)).status;
      assert.equal(retiredBefore, 200, "the first parent stays while the session's branch is its child");
      await ok(call("DELETE", api(`/dorks/${s.id}`), { token: alice.token }), "delete session");
      await waitFor("the session's branch deleted", async () => (await neon("GET", `/projects/${prod.id}/branches/${branch.ref}`)).status === 404, 120_000);
      const run = await ok(call("POST", api(`/automations/${v1.refresh.automationId}/runs`), { token: alice.token }), "Run now");
      assert.equal(run.status, "started");
      assert.equal(run.dork, null, "no session: the platform runs it");
      const refreshed = await waitFor(
        "the refresh build",
        async () => {
          const b = (await pview()).copies[0];
          return b.trigger === "automation" && (b.state === "ready" || b.state === "failed") ? b : null;
        },
        600_000,
      );
      assert.equal(refreshed.state, "ready", refreshed.error);
      const v4 = await pview();
      assert.equal(v4.rules.columns.find((c) => c.column === "backup_email")?.strategy, "email", "the new column is masked by default");
      assert.ok(refreshed.stats.warnings.some((w) => /1 new column/.test(w)));
      const runs = await ok(call("GET", api(`/automations/${v1.refresh.automationId}/runs`), { token: alice.token }), "runs");
      assert.match(runs[0].summary, /rebuilt: \d+ tables/);
      const names = (await okNeon("GET", `/projects/${prod.id}/branches`)).branches.map((b) => b.name);
      assert.equal(names.filter((n) => n.startsWith("dorks-scrubbed-")).length, 1, `only the current parent is left: ${names}`);
      check("refresh automation (Run now): rebuilt without a session, the new column masked by default, retired parents deleted", {
        summary: runs[0].summary,
        warnings: refreshed.stats.warnings,
        branches: names,
      });

      // 7. The advanced path: a Postgres URL, copied into a project Dorks makes in the account.
      t = Date.now();
      const ext = await makeProject("external");
      for (const q of SEED) await sql(ext.url, q);
      const viaUrl = await ok(call("PUT", P("/source"), { token: alice.token, body: { url: ext.url, timezone: "Europe/Paris", ...(NEON_ORG_ID ? { neonOrgId: NEON_ORG_ID } : {}) } }), "choose a URL");
      const copied = await waitBuild(viaUrl.copyId, "the URL build");
      assert.equal(copied.state, "ready", copied.error);
      const v5 = await pview();
      assert.equal(v5.source.kind, "url");
      assert.ok(!JSON.stringify(v5).includes(new URL(ext.url).password), "the URL's password never comes back");
      const copyProject = (await okNeon("GET", `/projects?limit=100${NEON_ORG_ID ? `&org_id=${NEON_ORG_ID}` : ""}`)).projects.find((p) => p.name === "dorks-prodlike").id;
      projects.add(copyProject);
      const s2 = await h.startSession("Say ok.", alice, { buildId });
      const b2 = await waitFor(
        "the URL session's branch",
        async () => {
          const b = (await ok(call("GET", api(`/dorks/${s2.id}/data-branch`), { token: bob.token }), "branch")).branch;
          return b && b.state !== "creating" ? b : null;
        },
        120_000,
      );
      assert.equal(b2.state, "ready", b2.error ?? "");
      const url2 = (await configure(s2.id)).env.DATABASE_URL;
      // A URL source copies base tables (materialized views and foreign keys are not copied: docs, "URL sources").
      const pii2 = (await query(url2, PII.replace(/\(select count\(\*\) from customer_emails[^)]*\)::int as matview,/, "0 as matview,")))[0];
      assert.deepEqual(pii2, { customers: 0, audit: 0, matview: 0, stats: 0, rows: 2000, orders: 20000 });
      const keys = await query(url2, "insert into customers (email, first_name, last_name, api_token) values ('new@example.com', 'N', 'N', 'x') returning id");
      assert.ok(keys[0].id > 2000, "identity continues after the copied rows");
      const dup = await query(url2, "insert into customers (email, first_name, last_name, api_token) values ('new@example.com', 'N', 'N', 'x')").then(
        () => "inserted",
        (e) => e.code,
      );
      assert.equal(dup, "23505", "the unique index came along");
      const fdw = (await query(url2, "select (select count(*) from pg_foreign_server)::int as servers, (select count(*) from pg_user_mappings)::int as mappings"))[0];
      assert.deepEqual(fdw, { servers: 0, mappings: 0 });
      check("advanced: a Postgres URL copied through postgres_fdw into Dorks' project in the account, masked in the SELECT", {
        ms: Date.now() - t,
        stats: copied.stats,
        newId: keys[0].id,
        fdw,
        copyProject,
      });

      // 8. Disconnect.
      const busy = await call("DELETE", api("/prodlike/data"), { token: alice.token });
      assert.equal(busy.status, 409);
      await ok(call("DELETE", api(`/dorks/${s2.id}`), { token: alice.token }), "delete session 2");
      await waitFor("session 2's branch deleted", async () => (await view()).sessionsWithBranches === 0, 120_000);
      await ok(call("DELETE", api("/prodlike/data"), { token: alice.token }), "disconnect");
      const gone = (await neon("GET", `/projects/${copyProject}`)).status;
      const left = (await okNeon("GET", `/projects/${prod.id}/branches`)).branches.map((b) => b.name);
      const after = await view();
      assert.equal(after.neon.connected, false);
      assert.equal(after.refresh, null);
      assert.equal((await ok(call("GET", api("/data-source"), { token: alice.token }), "ds")).dataSource, null);
      assert.deepEqual(left, ["main"], "switching production deleted the scrubbed branches made from the old one");
      check("disconnect: 409 while a session had a branch; then the data source, refresh and token are gone", { copyProject: gone, productionBranches: left, revoked: oauth.state.revoked });
    } finally {
      // Projects Dorks made during the run (the URL copy's), even when the run failed before it learned their ids.
      const started = h.t0 - 60_000;
      const mine = await neon("GET", `/projects?limit=100${NEON_ORG_ID ? `&org_id=${NEON_ORG_ID}` : ""}`);
      for (const p of mine.body?.projects ?? []) if (/^dorks-(prodlike|twin-)/.test(p.name) && Date.parse(p.created_at) > started) projects.add(p.id);
      for (const id of projects) {
        const r = await neon("DELETE", `/projects/${id}`);
        log(`cleanup: project ${id} -> ${r.status}`);
      }
      for (const id of projects) assert.equal((await neon("GET", `/projects/${id}`)).status, 404, `project ${id} deleted`);
      oauth.close();
    }
  },
  { vars: `NEON_OAUTH_CLIENT_ID=${CLIENT.clientId}\nNEON_OAUTH_CLIENT_SECRET=${CLIENT.clientSecret}\nNEON_OAUTH_URL=${oauth.url}\n` },
);
