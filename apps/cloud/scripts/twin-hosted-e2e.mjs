// The hosted Verification, end to end (docs/prod-like-testing.md, "Hosted"): Dorks runs the Neon project, one per org, and a REAL setup
// agent drafts the data source. Through scripts/lib/cloud-e2e.mjs (wrangler dev --local, REAL s2, Boat, Claude and bridge, the bridge
// built from handlemotion/dorks with machine_draft's twin), against a REAL Neon account standing in for Dorks' own Neon organization:
//
//   1. Production: a throwaway Neon project with PII, and a read-only role: its URL is what the owner gives.
//   2. The owner picks a region. A real setup agent, on the base machine, writes a small Prisma app, reads the machine-setup skill and
//      proposes a build with twin (envVar, ORM, migrate command). The prompt does not name the field.
//   3. The owner approves: the org is hosted; the session shows a platform-custody form for production's read URL. The bridge's
//      values never has it; an outsider cannot answer it. The owner answers once.
//   4. The first build: the org's own project (dorks-twin-<org>) in Dorks' Neon org and the region picked, filled through postgres_fdw
//      with the masks in the SELECT, checked, published; the nightly refresh is on.
//   5. The setup session's configure gets its own branch as the variable the agent found: no PII, migrations work.
//   6. Usage: the sweep records the project's use (twin_usage) for billing.
//   7. Disconnect: 409 while a session has a branch; then the org's project is deleted at Neon (retention).
// Every project is deleted at the end, pass or fail. Never prints the key or a connection string.
//
//   DORKS_BUILD_OUT=/tmp/bridge/cli.mjs node <dorks>/infra/bridge/scripts/build.mjs
//   NEON_API_KEY=... NEON_ORG_ID=org-... doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BOAT_SNAPSHOT=my-dorks-base BRIDGE_CLI=/tmp/bridge/cli.mjs node scripts/twin-hosted-e2e.mjs'
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import pg from "pg";
import { runE2E, sleep } from "./lib/cloud-e2e.mjs";
import { neonHttpSql } from "../src/prodlike/providers.ts";

const { NEON_API_KEY, NEON_ORG_ID } = process.env;
assert.ok(NEON_API_KEY && NEON_ORG_ID, "NEON_API_KEY and NEON_ORG_ID are required (they stand in for Dorks' Neon organization)");
const API = "https://console.neon.tech/api/v2";
const sql = neonHttpSql();
const REGION = "aws-us-east-2";
const PROMPT = [
  "Create a small Node app in ~/work/shop that uses Prisma with Postgres: a package.json with prisma as a dependency and a 'migrate' script running",
  "'prisma migrate deploy', a prisma/schema.prisma whose datasource reads env(\"DATABASE_URL\") with a Customer model (id Int @id @default(autoincrement()),",
  "email String @unique, name String), and a .env.example with an empty DATABASE_URL. Do not install anything. Then set this machine up for the app the way",
  "the machine-setup skill says (read skill://machine-setup/SKILL.md first): propose a new build named shop-twin with machine_draft, setupScript 'true' and",
  "no repositories, including whatever the skill says this app needs, and submit it with machine_submit. Skip machine_run: no trial. Reply with one line once",
  "it is submitted.",
].join(" ");

async function neon(method, path, body) {
  for (let i = 0; ; i++) {
    const res = await fetch(API + path, {
      method,
      headers: { authorization: "Bearer " + NEON_API_KEY, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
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
  assert.ok(r.status >= 200 && r.status < 300, "Neon " + method + " " + path + ": " + r.status + " " + (r.body?.message ?? ""));
  return r.body;
};
const projects = new Set();

await runE2E(
  "twin-hosted",
  async (h) => {
    const { call, ok, check, alice, api, log, waitFor } = h;
    const proof = (secret, method, path, body) => {
      const ts = String(Date.now());
      return (
        "DorksBridge " +
        ts +
        "." +
        createHmac("sha256", secret)
          .update("bridge|" + ts + "|" + method + " " + path + " " + createHash("sha256").update(body).digest("hex"))
          .digest("hex")
      );
    };
    const rpc = async (id, payload) => {
      const path = "/v1/bridge/" + id + "/rpc";
      const body = JSON.stringify(payload);
      return (await ok(call("POST", path, { body, headers: { authorization: proof(h.secretOf(id), "POST", path, body) } }), "rpc " + payload.op)).result;
    };
    const view = () => ok(call("GET", api("/prodlike/data"), { token: alice.token }), "view");
    // The build's production (per build: src/prodlike/setup.ts), once the agent's draft names the build.
    const pview = (buildId) => ok(call("GET", api("/prodlike/data/build/" + buildId), { token: alice.token }), "build production view");
    const query = async (url, q) => {
      const c = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: true } });
      await c.connect();
      try {
        return (await c.query(q)).rows;
      } finally {
        await c.end();
      }
    };
    try {
      // 1. Production, with a read-only role.
      let t = Date.now();
      const created = await okNeon("POST", "/projects", { project: { name: "dorks-e2e-prod-" + randomBytes(3).toString("hex"), pg_version: 17, org_id: NEON_ORG_ID } });
      const prod = { id: created.project.id, main: created.branch.id, url: created.connection_uris[0].connection_uri };
      projects.add(prod.id);
      await sleep(3000);
      for (const q of [
        "create table customers (id serial primary key, email text not null unique, name text not null, phone text, created_at timestamptz not null default now())",
        "create table orders (id serial primary key, customer_id int not null references customers(id), cents int not null)",
        "insert into customers (email, name, phone) select 'buyer' || g || '@realmail.io', 'Grace Hopper ' || g, '+1 212 555 ' || lpad(g::text, 4, '0') from generate_series(1, 1500) g",
        "insert into orders (customer_id, cents) select 1 + g % 1500, 100 + g from generate_series(1, 6000) g",
      ])
        await sql(prod.url, q);
      // A SQL role, not one from Neon's API (those are members of neon_superuser): it can only read.
      const ro = { role: { password: "Ro" + randomBytes(16).toString("hex") } };
      for (const q of ["create role readonly login password '" + ro.role.password + "'", "grant usage on schema public to readonly", "grant select on all tables in schema public to readonly"])
        await sql(prod.url, q);
      const readUrl = Object.assign(new URL(prod.url), { username: "readonly", password: ro.role.password }).toString();
      assert.match(
        await query(readUrl, "insert into orders (customer_id, cents) values (1, 1)").then(
          () => "wrote",
          (e) => e.message,
        ),
        /permission denied/,
      );
      check("production stand-in with a read-only role (its URL is what the owner gives)", { project: prod.id, ms: Date.now() - t });

      // 2. Region, then a real setup agent.
      const { regions } = await ok(call("GET", api("/prodlike/data/hosted/regions"), { token: alice.token }), "regions");
      assert.ok(regions.some((r) => r.id === REGION));
      await ok(call("PUT", api("/prodlike/data/hosted"), { token: alice.token, body: { region: REGION } }), "hosted, region");
      t = Date.now();
      const s = await h.startSession(PROMPT);
      h.startBridge(s.id, { BRIDGE_PORT: process.env.E2E_BRIDGE_PORT ?? "4759" });
      const draft = await waitFor(
        "the agent's submitted draft",
        async () => {
          const all = await ok(call("GET", api("/builds"), { token: alice.token }), "builds");
          for (const b of all.builds ?? all)
            for (const d of (await ok(call("GET", api("/builds/" + b.id), { token: alice.token }), "build")).drafts ?? []) if (d.status === "submitted") return { build: b, draft: d };
          return null;
        },
        600_000,
      );
      assert.ok(draft.draft.previewEnv, "the agent proposed previewEnv: " + JSON.stringify(draft.draft));
      assert.equal(draft.draft.previewEnv.envVar, "DATABASE_URL");
      check("a real setup agent drafted the Verification data source in the build (machine_draft previewEnv)", { build: draft.build.name, previewEnv: draft.draft.previewEnv, ms: Date.now() - t });

      // 3. Approve: a platform-custody form for the URL.
      await ok(call("POST", api("/builds/" + draft.build.id + "/drafts/" + draft.draft.id + "/approve"), { token: alice.token, body: { reviewed: draft.draft.updatedAt, run: false } }), "approve");
      for (const run of (await ok(call("GET", api("/builds/" + draft.build.id + "/runs"), { token: alice.token }), "runs")) ?? [])
        if (run.status === "queued" || run.status === "running") await call("POST", api("/builds/" + draft.build.id + "/runs/" + run.id + "/cancel"), { token: alice.token });
      const form = await waitFor("the URL form", async () => (await pview(draft.build.id)).awaitingUrl, 60_000);
      assert.equal(form.sessionId, s.id);
      const inputs = await ok(call("GET", api("/dorks/" + s.id + "/inputs"), { token: alice.token }), "inputs");
      const card = inputs.inputs.find((i) => i.requestId === form.requestId);
      assert.equal(card.title, "Production database for the Verification");
      assert.equal(
        (await call("POST", api("/dorks/" + s.id + "/inputs/" + form.requestId), { token: h.mallory.token, body: { values: { production_url: readUrl } } })).status,
        404,
        "an outsider cannot answer it",
      );
      await ok(call("POST", api("/dorks/" + s.id + "/inputs/" + form.requestId), { token: alice.token, body: { values: { production_url: readUrl } } }), "answer");
      const values = await rpc(s.id, { op: "input", args: { action: "values" } });
      assert.ok(!JSON.stringify(values).includes(ro.role.password), "the bridge never gets the URL");
      check("approved: the org went hosted; a platform-custody form in the session, for its build; answered once; never in the bridge's values", {
        requestId: form.requestId,
        bridgeValues: Object.keys(values.values ?? {}),
      });

      // 4. The first build, in the org's own project.
      const built = await waitFor(
        "the hosted build",
        async () => {
          const b = (await pview(draft.build.id)).copies[0];
          return b && (b.state === "ready" || b.state === "failed") ? b : null;
        },
        600_000,
      );
      assert.equal(built.state, "ready", built.error);
      const v = { ...(await view()), rules: (await pview(draft.build.id)).rules };
      assert.equal((await pview(draft.build.id)).state, "ready");
      projects.add(v.hosted.projectId);
      const project = (await okNeon("GET", "/projects/" + v.hosted.projectId)).project;
      assert.equal(project.name, "dorks-twin-" + h.org);
      assert.equal(project.region_id, REGION);
      assert.equal(project.org_id, NEON_ORG_ID);
      assert.equal(v.mode, "hosted");
      assert.ok(v.refresh?.enabled);
      check("hosted build: the org's own project in Dorks' Neon org and the picked region, masked and checked, published, refresh on", {
        project: project.name,
        region: project.region_id,
        stats: built.stats,
        masked: v.rules.masked,
      });

      // 5. The session's own branch, as the variable the agent found.
      const cfg = await rpc(s.id, { op: "configure" });
      const url = cfg.env.DATABASE_URL;
      assert.ok(url && cfg.env.PREVIEW_ENV_DB_BRANCH);
      const pii = (
        await query(
          url,
          "select (select count(*) from customers where email ~ 'realmail' or name like 'Grace%' or phone like '+1 212%')::int as pii, (select count(*) from customers)::int as rows, (select count(*) from orders)::int as orders",
        )
      )[0];
      assert.deepEqual(pii, { pii: 0, rows: 1500, orders: 6000 });
      await query(url, "alter table customers add column agent_col text");
      const ins = await query(url, "insert into customers (email, name) values ('new@example.com', 'n') returning id");
      assert.ok(ins[0].id > 1500);
      check("the setup session's own branch: no PII, migrates, identity continues", { branch: cfg.env.PREVIEW_ENV_DB_BRANCH, ...pii, newId: ins[0].id });

      // 6. Usage, recorded for billing.
      await fetch(h.BASE + "/__scheduled?cron=" + encodeURIComponent("* * * * *"));
      const usage = await waitFor(
        "twin usage",
        async () => {
          const u = (await view()).hosted.usage;
          return u && u.readings > 0 ? u : null;
        },
        30_000,
      );
      // Neon's counters lag (they can read 0 this soon); what matters here is that the reading was taken and recorded.
      check("usage: the sweep read the project's counters and recorded them (twin_usage)", usage);

      // 7. Disconnect: the org's project goes.
      assert.equal((await call("DELETE", api("/prodlike/data"), { token: alice.token })).status, 409);
      await ok(call("DELETE", api("/dorks/" + s.id), { token: alice.token }), "delete session");
      await waitFor("no branch left", async () => (await view()).sessionsWithBranches === 0, 300_000);
      await ok(call("DELETE", api("/prodlike/data"), { token: alice.token }), "disconnect");
      await waitFor("the org's project deleted at Neon", async () => (await neon("GET", "/projects/" + v.hosted.projectId)).status === 404, 60_000);
      check("disconnect: 409 while a session had a branch; then the org's hosted project was deleted at Neon", { project: v.hosted.projectId });
    } finally {
      const mine = await neon("GET", "/projects?limit=100&org_id=" + NEON_ORG_ID);
      for (const p of mine.body?.projects ?? []) if (p.name === "dorks-twin-" + h.org) projects.add(p.id);
      for (const id of projects) log("cleanup: project " + id + " -> " + (await neon("DELETE", "/projects/" + id)).status);
      for (const id of projects) assert.equal((await neon("GET", "/projects/" + id)).status, 404, "project " + id + " deleted");
    }
  },
  { vars: "DORKS_NEON_API_KEY=" + NEON_API_KEY + "\nDORKS_NEON_ORG_ID=" + NEON_ORG_ID + "\n" },
);
