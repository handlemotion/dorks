// The Verification's traces and PR check, end to end, as a customer gets them (docs/prod-like-testing.md, "The customer's flow"): a Dorks
// Teams org that set up nothing for traces, a database branch per box (pg_template here, on a fresh neon.new database; "Connect
// Neon" in the app), and the Dorks GitHub App installed. Through a REAL cloud session (scripts/lib/cloud-e2e.mjs: real s2, Boat,
// Claude and the dorks bridge built from BRIDGE_CLI), the real agent runs verification_run on a PR whose head adds an N+1 query and a
// new error: base and head of the shop app (spike/prodlike/shop) are started in turn on the box, report to REAL Sentry (Dorks' own
// boxes project, PRODLIKE_SENTRY_*) under the box's own environments, the Worker reads Sentry, compares, and posts the
// `Dorks / Verification` check through the App (scripts/fake-github.mjs stands in for GitHub: the App's private key is a production
// secret). Also checks: configure's Sentry variables, the agent's telemetry_query scoped to its box, the check refused before the
// installation approves checks: write, and the span budget. Never prints a secret.
//
// PRODLIKE_SENTRY_TOKEN (read-only: org, project, event) and PRODLIKE_SENTRY_ORG must be set for a test project. BOAT_SNAPSHOT is a saved
// snapshot of the Boat account (GET /api/v1/saved-snapshots: the newest dorks-base-*); a deleted one fails the create job with a 404.
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BOAT_SNAPSHOT=my-dorks-base BRIDGE_CLI=/tmp/bridge/cli.mjs node scripts/prodlike-traces-e2e.mjs'
//
// The build's Verification (no .dorks/preview-env.json) says what to start and replay; each A/B half gets a fresh branch of the golden.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createHmac, generateKeyPairSync } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runE2E, sleep } from "./lib/cloud-e2e.mjs";
import { boxesProject } from "./lib/sentry-boxes.mjs";
import { fakeGithub } from "./fake-github.mjs";
import { neonHttpSql } from "../src/prodlike/providers.ts";

const { PRODLIKE_SENTRY_TOKEN: token, PRODLIKE_SENTRY_ORG: sentryOrg, PRODLIKE_SENTRY_PROJECT = "dorks-boxes" } = process.env;
assert.ok(token && sentryOrg, "PRODLIKE_SENTRY_TOKEN and PRODLIKE_SENTRY_ORG are required");
const CLOUD = fileURLToPath(new URL("..", import.meta.url));
const SHOP = join(CLOUD, "spike/prodlike/shop");
const sql = neonHttpSql();
const withDb = (conn, db) => Object.assign(new URL(conn), { pathname: `/${db}` }).toString();
const GOLDEN = "dorks_golden";
const GH_PORT = Number(process.env.E2E_GH_PORT ?? 8834);
const E2E_PORT = Number(process.env.E2E_PORT ?? 8793);

const boxes = await boxesProject({ token, org: sentryOrg, project: PRODLIKE_SENTRY_PROJECT });
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs1", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
const gh = fakeGithub({ cloud: `http://localhost:${E2E_PORT}` });
await new Promise((r) => gh.server.listen(GH_PORT, "127.0.0.1", r));
const vars = [
  `PRODLIKE_SENTRY_TOKEN=${token}`,
  `PRODLIKE_SENTRY_ORG=${sentryOrg}`,
  `PRODLIKE_SENTRY_PROJECT=${boxes.slug}`,
  `PRODLIKE_SENTRY_PROJECT_ID=${boxes.id}`,
  `PRODLIKE_SENTRY_DSN=${boxes.dsn}`,
  `GITHUB_APP_ID=4242`,
  `GITHUB_APP_SLUG=dorks-agents`,
  `GITHUB_APP_PRIVATE_KEY=${JSON.stringify(privateKey)}`,
  `GITHUB_APP_WEBHOOK_SECRET=e2e-webhook-secret`,
  `GITHUB_API_URL=http://127.0.0.1:${GH_PORT}`,
  `GITHUB_WEB_URL=http://127.0.0.1:${GH_PORT}`,
].join("\n");

// "Production": a fresh neon.new database (no account; it expires after 72 hours).
const d = await (await fetch("https://neon.new/api/v1/database", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ref: "agent-skills" }) })).json();
assert.ok(d.connection_string, "neon.new gave no database");
const adminUrl = d.connection_string;
const prod = withDb(adminUrl, "neondb");
const pgdb = withDb(adminUrl, "postgres");

await runE2E(
  "prodlike-traces",
  async (h) => {
    const { call, ok, check, alice, bob, api, log } = h;
    try {
      // ---- 1. The team, as it is after signing up for Teams: traces need nothing.
      const view0 = await ok(call("GET", api("/prodlike"), { token: bob.token }), "prodlike view");
      assert.deepEqual(view0.hosted, { provider: "sentry", org: sentryOrg, project: boxes.slug, environment: "box-<session id>" });
      assert.equal(view0.allowed, true);
      assert.deepEqual(view0.settings, { spanBudgetPerBoxHour: 20000, tracesSampleRate: 1, writes: false, check: true, updatedAt: null, updatedBy: null });
      check("customer step 0: a Teams org has Verification traces with nothing set up (Dorks' Sentry project, defaults)", { project: boxes.slug, settings: "defaults" });

      // ---- 2. Data: a scrubbed golden and the data source ("Connect Neon" in the app; pg_template on neon.new here).
      for (const q of [
        "drop table if exists orders",
        "drop table if exists customers",
        "create table customers (id serial primary key, email text not null unique, name text not null, plan text not null)",
        "create table orders (id serial primary key, customer_id int not null references customers(id), cents int not null)",
        "insert into customers (email, name, plan) select 'person' || g || '@realmail.example.com', 'Real Person ' || g, (array['free','pro','team'])[1 + g % 3] from generate_series(1, 500) g",
        "insert into orders (customer_id, cents) select 1 + (g % 500), 100 * (1 + g % 90) from generate_series(1, 5000) g",
      ])
        await sql(prod, q);
      await sql(pgdb, `drop database if exists ${GOLDEN} with (force)`);
      await sql(pgdb, `create database ${GOLDEN}`);
      const golden = withDb(adminUrl, GOLDEN);
      const host = new URL(adminUrl).hostname.replace("-pooler", "");
      const pw = decodeURIComponent(new URL(adminUrl).password).replaceAll("'", "''");
      for (const q of [
        "create extension postgres_fdw",
        `create server prod foreign data wrapper postgres_fdw options (host '${host}', dbname 'neondb', sslmode 'require')`,
        `create user mapping for current_user server prod options (user '${new URL(adminUrl).username}', password '${pw}')`,
        "create schema prod_src",
        "import foreign schema public limit to (customers, orders) from server prod into prod_src",
        "create table customers as select id, 'user' || id || '@example.test' as email, 'Customer ' || id as name, plan from prod_src.customers",
        "create table orders as select id, customer_id, cents from prod_src.orders",
        "alter table customers add primary key (id)",
        "alter table orders add primary key (id)",
        "create index on orders (customer_id)",
        "drop schema prod_src cascade",
        "drop server prod cascade",
        "drop extension postgres_fdw",
      ])
        await sql(golden, q);
      await sql(pgdb, `alter database ${GOLDEN} with allow_connections false`);
      await ok(call("PUT", api("/data-source"), { token: alice.token, body: { provider: "pg_template", config: { golden: GOLDEN }, credential: adminUrl } }), "data source");
      check("customer step 1: data connected (the Verification's data half; one click with Connect Neon)", { provider: "pg_template", golden: GOLDEN });

      // ---- 3. The Dorks GitHub App on the customer's account (what the install flow writes), and a PR's repository.
      gh.state.installed = true;
      gh.state.repos = ["acme/api"];
      h.d1(`insert into github_installations (installation_id, org_id, account_login, account_type, created_at) values (4711, '${h.org}', 'acme', 'Organization', ${Date.now()})`);

      // The PR: base is the shop; head adds an N+1 (one query per order) and an error on every fifth /plans.
      const repo = join(h.workdir, "shop");
      mkdirSync(join(repo, ".dorks/load"), { recursive: true });
      const git = (...a) => execFileSync("git", a, { cwd: repo, stdio: "pipe" }).toString().trim();
      const baseServer = readFileSync(join(SHOP, "server.mjs"), "utf8");
      writeFileSync(join(repo, "server.mjs"), baseServer);
      writeFileSync(join(repo, "instrument.mjs"), readFileSync(join(SHOP, "instrument.mjs"), "utf8"));
      writeFileSync(join(repo, ".gitignore"), "node_modules\n");
      // The app's dependencies, installed as they are in a session's checkout (the build's image holds them). No .dorks/preview-env.json:
      // the build's Verification says what to start and replay.
      execFileSync("ln", ["-sfn", join(CLOUD, "node_modules"), join(repo, "node_modules")]);
      git("init", "-q", "-b", "main");
      git("config", "user.email", "e2e@dorks.test");
      git("config", "user.name", "e2e");
      git("add", "-A");
      git("commit", "-qm", "shop");
      execFileSync("git", ["clone", "-q", "--bare", repo, join(h.home, "origin.git")]);
      git("remote", "add", "origin", join(h.home, "origin.git"));
      git("fetch", "-q", "origin");
      git("remote", "set-head", "origin", "main");
      git("checkout", "-qb", "agent/orders");
      const n1 = baseServer
        .replace(
          /\/\/ ORDERS[\s\S]*?\/\/ END ORDERS/,
          `// ORDERS: one query per order (the N+1 a review would miss)
      const ids = (await pool.query("select id from orders where customer_id = $1", [id])).rows;
      let cents = 0;
      for (const o of ids) cents += (await pool.query("select cents from orders where id = $1", [o.id])).rows[0].cents;
      return { customer: Number(id), orders: ids.length, cents };
      // END ORDERS`,
        )
        .replace(
          'async () => (await pool.query("select plan, count(*)::int as n from customers group by plan order by plan")).rows',
          'async () => {\n    if (++plansServed % 5 === 0) throw new TypeError("plan label missing for the pricing page");\n    return (await pool.query("select plan, count(*)::int as n from customers group by plan order by plan")).rows;\n  }',
        )
        .replace("const port = ", "let plansServed = 0;\nconst port = ");
      assert.notEqual(n1, baseServer);
      writeFileSync(join(repo, "server.mjs"), n1);
      git("commit", "-qam", "orders: total each order");
      const baseSha = git("rev-parse", "main"),
        headSha = git("rev-parse", "HEAD");

      // ---- 3b. The build: its service, and its Verification (what verification_run starts and replays), set by the owner on the build's page.
      const service = { name: "shop", command: "node --import ./instrument.mjs server.mjs", cwd: "shop", port: 3410 };
      const { id: buildId } = await ok(call("POST", api("/builds"), { token: alice.token, body: { name: "Shop", services: [service] } }), "build");
      const twin = {
        service: "shop",
        ready: "/health",
        load: [{ path: "/customers/count" }, { path: "/customers/7/orders", route: "/customers/:id/orders", weight: 3 }, { path: "/plans" }],
        rounds: 3,
        requests: 60,
        concurrency: 4,
      };
      assert.equal((await call("PATCH", api(`/builds/${buildId}`), { token: bob.token, body: { previewEnv: twin } })).status, 403);
      const badSvc = await call("PATCH", api(`/builds/${buildId}`), { token: alice.token, body: { previewEnv: { ...twin, service: "web" } } });
      assert.equal(badSvc.status, 400, JSON.stringify(badSvc.body));
      const badUrl = await call("PATCH", api(`/builds/${buildId}`), { token: alice.token, body: { previewEnv: { seed: "psql postgres://u:pw@prod.example.com/db -f seed.sql" } } });
      assert.equal(badUrl.status, 400, JSON.stringify(badUrl.body));
      await ok(call("PATCH", api(`/builds/${buildId}`), { token: alice.token, body: { previewEnv: twin } }), "twin");
      const bv = await ok(call("GET", api(`/builds/${buildId}`), { token: bob.token }), "build view");
      assert.deepEqual(bv.previewEnv, twin);
      check("the build's Verification: set by the owner, checked (a service the build lacks, a URL with a password), members read it", {
        service: bv.previewEnv.service,
        load: bv.previewEnv.load.length,
        refused: [badSvc.body.error?.message, badUrl.body.error?.message],
      });

      // ---- 4. A session. configure hands the box its branch and its own Sentry environment, never Dorks' token.
      const s = await h.startSession(
        `First start the build's service with the dorks MCP tool service_start {"name": "shop"} and wait for it. ` +
          `Then, in the git repository at ${repo} (branch agent/orders), call the dorks MCP tool verification_run with {"dir": "${repo}"}. It takes a few minutes. ` +
          `Reply with the first line verification_run returned, including the run ID.`,
      );
      h.d1(`update runtime_sessions set build_id = '${buildId}' where id = '${s.id}'`);
      const branch = await h.waitFor(
        "the branch",
        async () => {
          const b = (await ok(call("GET", api(`/dorks/${s.id}/data-branch`), { token: bob.token }), "branch")).branch;
          return b && b.state !== "creating" ? b : null;
        },
        60_000,
      );
      assert.equal(branch.state, "ready", branch.error ?? "");
      const rpc = async (body) => {
        const path = `/v1/bridge/${s.id}/rpc`;
        const b = JSON.stringify(body);
        const ts = String(Date.now());
        const proof = createHmac("sha256", h.secretOf(s.id))
          .update(`bridge|${ts}|POST ${path} ${createHash("sha256").update(b).digest("hex")}`)
          .digest("hex");
        return call("POST", path, { body: b, headers: { authorization: `DorksBridge ${ts}.${proof}` } });
      };
      const cfg = (await rpc({ op: "configure" })).body.result;
      const envName = `box-${s.id.replaceAll("-", "")}`;
      assert.equal(cfg.env.SENTRY_DSN, boxes.dsn);
      assert.equal(cfg.env.SENTRY_ENVIRONMENT, envName);
      assert.equal(cfg.env.SENTRY_TRACES_SAMPLE_RATE, "1");
      assert.equal(cfg.env.PREVIEW_ENV_SPAN_BUDGET, "20000");
      assert.ok(cfg.env.DATABASE_URL, "the branch");
      assert.equal(JSON.stringify(cfg).includes(token), false, "configure never carries Dorks' Sentry token");
      assert.deepEqual(cfg.previewEnv, twin, "configure hands the bridge the build's Verification");
      check("configure: the box's branch and its own Sentry environment; Dorks' token nowhere", {
        SENTRY_ENVIRONMENT: envName,
        DATABASE_URL: "the branch",
        PREVIEW_ENV_SPAN_BUDGET: cfg.env.PREVIEW_ENV_SPAN_BUDGET,
      });

      // ---- 5. Before the installation approves checks: write, the run's result stays in the chat (GitHub answers 403).
      h.d1(`update runtime_sessions set repo = 'acme/api' where id = '${s.id}'`);
      gh.state.checksPermission = false;
      const pre = (await rpc({ op: "preview_env", args: { action: "start", baseSha, headSha } })).body.result;
      const preDone = (
        await rpc({
          op: "preview_env",
          args: {
            action: "report",
            runId: pre.runId,
            final: true,
            base: { sha: baseSha, rounds: [{ "GET /x": { requests: 10, failures: 0, p95Ms: 5 } }] },
            head: { sha: headSha, rounds: [{ "GET /x": { requests: 10, failures: 0, p95Ms: 5 } }] },
          },
        })
      ).body.result;
      assert.equal(preDone.checkUrl, null);
      assert.match(preDone.checkNote, /not approved the Dorks App's checks: write/);
      assert.equal(gh.state.checkRuns.length, 0);
      check("before the permission bump is approved: no check, the result stays in the chat", { checkNote: preDone.checkNote });
      gh.state.checksPermission = true; // the owner clicks "Accept new permissions" on GitHub
      h.d1(`update runtime_sessions set repo = null where id = '${s.id}'`); // the bridge clones nothing (the repo is local)

      // ---- 6. The real agent runs the A/B on its box.
      h.startBridge(s.id, { BRIDGE_PORT: process.env.E2E_BRIDGE_PORT ?? "4758" });
      await h.waitFor("the bridge configured", async () => ["working", "idle"].includes((await h.row(s.id)).state), 120_000);
      h.d1(`update runtime_sessions set repo = 'acme/api' where id = '${s.id}'`);
      const t0 = Date.now();
      let pendingId;
      const runRow = await h.waitFor(
        "the A/B run",
        async () => {
          const r = (await ok(call("GET", api(`/dorks/${s.id}/prodlike-run`), { token: bob.token }), "run")).run;
          if (r?.state === "ingesting") pendingId = gh.state.checkRuns.find((check) => check.external_id === r.runId && check.status === "in_progress")?.id ?? pendingId;
          if (r && r.runId !== pre.runId && r.state === "done") return r;
          // The agent's turn ended without a finished run: say what it saw.
          if ((!r || r.runId === pre.runId || r.state === "aborted") && Date.now() - t0 > 30_000 && (await h.row(s.id)).state === "idle")
            throw new Error(
              `the agent stopped without a run:\n${s.assistantText().join("\n---\n")}\n${JSON.stringify(
                s
                  .events()
                  .filter((e) => /tool/.test(e.type))
                  .slice(-6),
              ).slice(0, 3000)}`,
            );
          return null;
        },
        15 * 60_000,
      );
      log(`A/B run done in ${Math.round((Date.now() - t0) / 1000)} s: ${runRow.verdict}, ${runRow.title}`);
      // Each half ran on a fresh branch of the golden, and both were deleted when the run reported: only the session's own is left.
      const sid = s.id.replaceAll("-", "").toLowerCase();
      const dbs = (await sql(pgdb, `select datname from pg_database where datname like 'dorks_${sid.slice(0, 32)}%' order by 1`)).rows.map((r) => r.datname);
      assert.deepEqual(dbs, [`dorks_${sid.slice(0, 32)}`], `run branches left: ${dbs}`);
      const made = (globalThis.wlog ?? "").match(/run [0-9a-f]{8} branches (\S+), (\S+) in (\d+) ms/);
      assert.ok(made, "the run made a branch per half");
      // The chat's card: the run's steps as they moved, then the verdict and the check, one card updated in place.
      const cards = await h.waitFor(
        "the run's final card",
        () => {
          const c = s.events().filter((e) => e.type === "preview_run" && e.run.id === runRow.runId);
          return c.some((e) => e.run.status === "done") ? c : null;
        },
        30_000,
      );
      const last = cards.at(-1).run;
      assert.ok(cards.length >= 4, `the card moved as the run did: ${cards.length} updates`);
      assert.ok(
        cards.some((e) => e.run.steps.some((st) => st.label === "Base" && st.state === "running")),
        "base was shown running",
      );
      assert.deepEqual([last.status, last.verdict, last.checkUrl], ["done", "failure", runRow.checkUrl]);
      assert.equal(last.steps.at(-1).state, "failed", "Compare shows the regression");
      const issues = last.steps.at(-1).issues ?? [];
      assert.ok(
        issues.some((i) => i.startsWith("New error: ") && /plan label missing/.test(i)),
        `Compare lists the new error: ${JSON.stringify(issues)}`,
      );
      assert.ok(
        issues.some((i) => i.startsWith("GET /customers/:id/orders: ") && i.includes("queries per request")),
        `Compare lists the N+1 route: ${JSON.stringify(issues)}`,
      );
      assert.equal(
        last.steps.some((st) => st.state === "running" || st.state === "pending"),
        false,
        "every step settled",
      );
      globalThis.lastPreviewRun = last;
      check("the chat's verification card: live steps, then the verdict and the check", {
        updates: cards.length,
        steps: last.steps.map((st) => `${st.state} ${st.label}${st.detail ? ` (${st.detail})` : ""}`),
      });
      writeFileSync("/tmp/preview-run-card.json", JSON.stringify(cards.map((e) => e.run)));
      check("the A/B halves each on a fresh branch of scrubbed production, deleted after the run", { base: made[1], head: made[2], madeMs: Number(made[3]), left: dbs });
      // The agent's own shop held the run's port: stopped for the run, and serving again after it.
      const again = await h
        .waitFor(
          "the agent's service back",
          () =>
            fetch("http://127.0.0.1:3410/health").then(
              (r) => r.ok,
              () => false,
            ),
          30_000,
        )
        .catch(() => false);
      assert.ok(again, "the build service the run stopped is started again");
      check("the agent's running service: stopped for the run (it held the port), started again after", { port: 3410 });
      assert.equal(runRow.verdict, "failure");
      const orders = runRow.comparison.rows.find((r) => r.route === "GET /customers/:id/orders");
      assert.ok(orders, "the orders route was compared");
      assert.ok(
        orders.findings.some((f) => f.startsWith("queries per request")),
        `N+1 found: ${JSON.stringify(orders)}`,
      );
      assert.ok(
        runRow.comparison.newErrors.some((e) => /plan label missing/.test(e.title)),
        "the new error group",
      );
      check("the A/B run: base and head on the same box and branch, Sentry read per half; the N+1 and the new error fail it", {
        verdict: runRow.verdict,
        title: runRow.title,
        orders: { requests: orders.requests, dbPerRequest: orders.dbPerRequest, p95Ms: orders.p95Ms, serverP95Ms: orders.serverP95Ms },
        newErrors: runRow.comparison.newErrors.map((e) => e.title),
      });

      // ---- 7. The check on GitHub: on the head commit, under the fixed name (so branch protection can require it).
      const runs = gh.state.checkRuns.filter((r) => r.head_sha === headSha);
      assert.equal(runs.length, 1);
      assert.equal(runs[0].id, pendingId, "Cloud completes the same check that was pending during Sentry ingestion");
      assert.deepEqual([runs[0].name, runs[0].status, runs[0].conclusion, runs[0].repo], ["Dorks / Verification", "completed", "failure", "acme/api"]);
      assert.match(runs[0].output.summary, /GET \/customers\/:id\/orders/);
      assert.equal(runRow.checkUrl, runs[0].html_url);
      check("the Dorks / Verification check posted on the PR's head commit", { name: runs[0].name, conclusion: runs[0].conclusion, title: runs[0].output.title, url: runs[0].html_url });
      log(`check summary:\n${runs[0].output.summary}`);

      // ---- 8. The agent's own telemetry: only its box. Its answer quotes the run.
      const said = await h.waitFor("the agent's answer", () => s.assistantText().find((x) => x.includes(runRow.runId)), 180_000).catch(() => s.assistantText().join("\n---\n"));
      const tHead = (await rpc({ op: "telemetry", args: { kind: "errors", half: "head", since: "1h", environment: "production" } })).body.result;
      const tBase = (await rpc({ op: "telemetry", args: { kind: "errors", half: "base", since: "1h" } })).body.result;
      const tP95 = (await rpc({ op: "telemetry", args: { kind: "p95", half: "head" } })).body.result;
      assert.equal(tHead.environment, `${envName}-head`, "an environment argument is ignored: always this box's");
      assert.ok(tHead.errors.some((e) => /plan label missing/.test(e.title)));
      assert.equal(
        tBase.errors.some((e) => /plan label missing/.test(e.title)),
        false,
      );
      assert.ok(tP95.routes.some((r) => r.route === "GET /customers/:id/orders"));
      const bad = await rpc({ op: "telemetry", args: { kind: "errors", route: "x\ny" } });
      assert.equal(bad.status, 400);
      check("telemetry_query: this box's environments only; head has the new error, base has not", {
        head: tHead.errors.map((e) => `${e.count}x ${e.title}`),
        base: tBase.errors.length,
        routes: tP95.routes.map((r) => `${r.route} p95 ${r.p95Ms} ms, ${r.dbPerRequest} q/req`),
        agent: String(said).slice(0, 400),
      });

      // ---- 9. The span budget: an owner can lower it; past it, a run does not start. Members cannot change it.
      assert.equal((await call("PUT", api("/prodlike/settings"), { token: bob.token, body: { spanBudgetPerBoxHour: 100 } })).status, 403);
      await ok(call("PUT", api("/prodlike/settings"), { token: alice.token, body: { spanBudgetPerBoxHour: 100 } }), "budget");
      const over = await rpc({ op: "preview_env", args: { action: "start", baseSha, headSha } });
      assert.equal(over.status, 409);
      assert.equal(over.body.error.code, "limit");
      const usage = (await rpc({ op: "telemetry", args: { kind: "usage" } })).body.result;
      assert.ok(usage.spans > 100, `the run's spans are counted: ${JSON.stringify(usage)}`);
      const ignored = h.bridgeLogs.join("").match(/reserved name: (\S+)/g) ?? [];
      assert.equal(
        ignored.some((l) => /SENTRY_|PREVIEW_ENV_/.test(l)),
        false,
        `the bridge passed the Verification's variables to the agent: ${ignored}`,
      );
      check("span budget: past it a run is refused (owner-set; members cannot change it)", { usage, refused: over.body.error.message });
    } finally {
      gh.server.close();
    }
  },
  { vars },
);
