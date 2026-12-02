// Automations on real sandboxes (phase 8), end to end against REAL Boat through the real Worker (wrangler dev --local, started here
// with its own state, twice: once as Dorks Teams, once as Dorks Cloud):
// - Dorks Teams: the team stores its own Boat key as an org secret; a scheduled automation's cron tick starts a run, the run's
//   session gets a real Boat sandbox from the create job, and the session reaches idle; then everything is deleted (Boat: 404).
// - Dorks Cloud: past the month's allowance, cloud credit refuses: Run now answers 409 with billing's words, and the cron's run is
//   recorded as failed with them. No sandbox is created.
// The bridge's frames (phase 4) are played by the DEV-only input route. About a cent of Boat time. Never prints a secret.
//
//   doppler run -p dorks -c dev_live -- sh -c 'BOAT_SNAPSHOT=my-dorks-base node scripts/automations-e2e.mjs'
//   (with S2_ACCESS_TOKEN, S2_BASIN, S2_ENCRYPTION_KEK set too, the sessions' streams and first commands go to s2)
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

const { BOAT_API_KEY, BOAT_ORG = "", BOAT_SNAPSHOT } = process.env;
if (!BOAT_API_KEY || !BOAT_SNAPSHOT) throw new Error("BOAT_API_KEY and BOAT_SNAPSHOT are required");
const PORT = Number(process.env.E2E_PORT ?? 8791);
const BASE = `http://localhost:${PORT}`;
const ENV_FILE = ".dev.vars.automations-e2e";
const STATE = `.wrangler/automations-e2e-${randomBytes(4).toString("hex")}`;
const t0 = Date.now();
const log = (msg) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, path, { token, body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}), "expo-origin": "dorks://" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const ok = async (p, what) => {
  const r = await p;
  assert.ok(r.status >= 200 && r.status < 300, `${what}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
async function signUp(name) {
  const res = await fetch(BASE + "/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", "expo-origin": "dorks://" },
    body: JSON.stringify({ email: `${name}-${randomBytes(4).toString("hex")}@e2e.test`, password: "e2e-password-123", name }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  return res.headers.get("set-auth-token");
}
async function boatState(id) {
  const res = await fetch(`https://boat.dev/api/v1/sandboxes/${id}`, { headers: { authorization: `Bearer ${BOAT_API_KEY}`, ...(BOAT_ORG ? { "x-boat-org": BOAT_ORG } : {}) } });
  if (res.status === 404) return 404;
  return (await res.json()).sandbox?.state ?? `HTTP ${res.status}`;
}
const tick = (time) => fetch(`${BASE}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent("* * * * *")}&time=${time}`).then((r) => assert.equal(r.status, 200));

let wrangler;
async function startWorker(plan) {
  const vars = readFileSync(".dev.vars.example", "utf8")
    .replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${secrets.auth}`)
    .replace(/^BETTER_AUTH_URL=.*$/m, `BETTER_AUTH_URL=${BASE}`)
    .replace(/^DEV_PLAN=.*$/m, `DEV_PLAN=${plan}`)
    .replace(/^ORG_SECRETS_KEK=.*$/m, `ORG_SECRETS_KEK=${secrets.kek}`)
    .replace(/^BRIDGE_SECRET_KEY=.*$/m, `BRIDGE_SECRET_KEY=${secrets.bridge}`)
    .replace(/^(BOAT_|S2_).*$/gm, "");
  const s2 = ["S2_ACCESS_TOKEN", "S2_BASIN", "S2_ENCRYPTION_KEK"]
    .filter((k) => process.env[k])
    .map((k) => `${k}=${process.env[k]}\n`)
    .join("");
  writeFileSync(ENV_FILE, `${vars}\n${s2}`, { mode: 0o600 });
  wrangler = spawn("wrangler", ["dev", "--local", "--port", String(PORT), "--persist-to", STATE, "--env-file", ENV_FILE, "--test-scheduled"], {
    stdio: ["ignore", "pipe", "pipe"],
    // Only the env file configures the Worker: a Teams org's Boat key reaches it as the org's secret, through the API.
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BOAT_|S2_|CLAUDE|GITHUB)/.test(k))), WRANGLER_SEND_METRICS: "false" },
  });
  globalThis.wlog = "";
  wrangler.stdout.on("data", (d) => (globalThis.wlog += d));
  wrangler.stderr.on("data", (d) => (globalThis.wlog += d));
  for (
    let i = 0;
    !(await fetch(BASE + "/").then(
      (r) => r.ok,
      () => false,
    ));
    i++
  ) {
    if (i > 150) throw new Error("wrangler dev did not start:\n" + globalThis.wlog.slice(-2000));
    await sleep(200);
  }
  log(`wrangler dev up on ${BASE} as DEV_PLAN=${plan}${s2 ? ", s2 configured" : ""}`);
}
async function stopWorker() {
  if (!wrangler) return;
  wrangler.kill("SIGTERM");
  await new Promise((r) => wrangler.once("exit", r));
  wrangler = null;
}
const secrets = { auth: randomBytes(32).toString("base64"), kek: randomBytes(32).toString("base64"), bridge: randomBytes(32).toString("base64") };

/** A schedule automation, due within the hour: returns its id and due time. */
async function scheduled(token, org, name) {
  const { id } = await ok(
    call("POST", `/v1/orgs/${org}/api/automations`, {
      token,
      body: { name, mode: "chat", instructions: "Say hello, then stop.", triggers: [{ kind: "schedule", every: "hour", time: "00:15", timezone: "UTC" }] },
    }),
    "create automation",
  );
  const view = await ok(call("GET", `/v1/orgs/${org}/api/automations/${id}`, { token }), "automation");
  return { id, due: view.nextRunAt };
}

const cleanup = [];
let box = null;
try {
  execFileSync("wrangler", ["d1", "migrations", "apply", "dorks-cloud", "--local", "--persist-to", STATE], { stdio: "ignore" });

  // ---------------- Dorks Teams: its own Boat key; a cron tick's run gets a real sandbox and reaches idle
  await startWorker("teams");
  const tess = await signUp("tess");
  const team = await ok(call("POST", "/api/auth/organization/create", { token: tess, body: { name: "Automations E2E", slug: `au-e2e-${randomBytes(4).toString("hex")}` } }), "team");
  cleanup.push(() => call("POST", "/api/auth/organization/delete", { token: tess, body: { organizationId: team.id } }));
  for (const [name, value] of [
    ["BOAT_API_KEY", BOAT_API_KEY],
    ["BOAT_ORG", BOAT_ORG],
    ["BOAT_SNAPSHOT", BOAT_SNAPSHOT],
    ["CLAUDE_CODE_OAUTH_TOKEN", process.env.CLAUDE_CODE_OAUTH_TOKEN ?? "e2e-placeholder"],
  ])
    if (value) await ok(call("PUT", `/v1/orgs/${team.id}/runtime/secrets/${name}`, { token: tess, body: { value } }), `secret ${name}`);
  log("Dorks Teams org: its Boat key, snapshot and Claude token stored as org secrets");
  const a = await scheduled(tess, team.id, "Hello on the hour");
  await tick(a.due + 1_000);
  const [run] = await ok(call("GET", `/v1/orgs/${team.id}/api/automations/${a.id}/runs`, { token: tess }), "runs");
  assert.deepEqual([run.source, run.status], ["schedule", "started"], JSON.stringify(run));
  assert.ok(run.dork?.id, JSON.stringify(run));
  const R = `/v1/dev/runtime/orgs/${team.id}/sessions/${run.dork.id}`;
  cleanup.unshift(() => call("DELETE", R, { token: tess }));
  log(`cron tick at ${new Date(a.due + 1000).toISOString()} -> schedule run -> session ${run.dork.id.slice(0, 8)} (${run.dork.state})`);
  let v;
  for (const end = Date.now() + 5 * 60_000; ; await sleep(2000)) {
    v = await ok(call("GET", R, { token: tess }), "session");
    if (v.session.box_id || v.session.state === "error" || Date.now() > end) break;
  }
  assert.equal(v.session.state, "creating", JSON.stringify(v.session));
  box = v.session.box_id;
  assert.ok(box, "a box");
  log(`create job -> real Boat sandbox ${box}: Boat says ${await boatState(box)}`);
  await ok(call("POST", `${R}/input`, { token: tess, body: { t: "agent_ready" } }), "agent_ready");
  assert.equal((await ok(call("GET", R, { token: tess }), "session")).session.state, "working");
  await ok(call("POST", `${R}/input`, { token: tess, body: { t: "turn_idle", queued: false } }), "turn_idle");
  v = await ok(call("GET", R, { token: tess }), "session");
  assert.equal(v.session.state, "idle");
  const [seen] = await ok(call("GET", `/v1/orgs/${team.id}/api/automations/${a.id}/runs`, { token: tess }), "runs");
  assert.equal(seen.dork.state, "idle", "the run history shows its session idle");
  log("bridge frames agent_ready -> working, turn_idle -> idle; the automation's run history shows the session idle");
  await ok(call("DELETE", R, { token: tess }), "delete session");
  cleanup.shift();
  for (const end = Date.now() + 3 * 60_000; (await call("GET", R, { token: tess })).status !== 404; await sleep(1000)) if (Date.now() > end) throw new Error("the session was not deleted");
  const gone = await boatState(box);
  assert.ok(gone === 404 || gone === "cancelled", `Boat still has the box: ${gone}`);
  box = null;
  log(`session deleted -> destroy job -> Boat answers ${gone}`);
  await ok(call("DELETE", `/v1/orgs/${team.id}/api/automations/${a.id}`, { token: tess }), "delete automation");
  await (cleanup.pop() ?? (() => {}))();
  await stopWorker();

  // ---------------- Dorks Cloud: past its allowance, cloud credit refuses before any sandbox
  await startWorker("cloud");
  const cleo = await signUp("cleo");
  const corp = await ok(call("POST", "/api/auth/organization/create", { token: cleo, body: { name: "Cloud E2E", slug: `cl-e2e-${randomBytes(4).toString("hex")}` } }), "cloud org");
  cleanup.push(() => call("POST", "/api/auth/organization/delete", { token: cleo, body: { organizationId: corp.id } }));
  await ok(call("PUT", `/v1/orgs/${corp.id}/runtime/secrets/CLAUDE_CODE_OAUTH_TOKEN`, { token: cleo, body: { value: "e2e-placeholder" } }), "claude secret");
  const ent = await ok(call("GET", `/v1/orgs/${corp.id}/entitlements`, { token: cleo }), "entitlements");
  assert.equal(ent.plan, "cloud");
  // The month's allowance, used: as billing's recordUsage would have written it.
  execFileSync(
    "wrangler",
    [
      "d1",
      "execute",
      "dorks-cloud",
      "--local",
      "--persist-to",
      STATE,
      "--command",
      `insert into usage_records (org_id, idempotency_key, minutes, overage_minutes, recorded_at) values ('${corp.id}', 'e2e', ${ent.includedMinutes}, 0, ${Date.now()})`,
    ],
    { stdio: "ignore" },
  );
  const used = await ok(call("GET", `/v1/orgs/${corp.id}/entitlements`, { token: cleo }), "entitlements");
  assert.equal(used.usedMinutes, ent.includedMinutes);
  log(`Dorks Cloud org with its ${ent.includedMinutes} included minutes used, overage off`);
  const c = await scheduled(cleo, corp.id, "Hello on the hour");
  const now = await call("POST", `/v1/orgs/${corp.id}/api/automations/${c.id}/runs`, { token: cleo });
  assert.equal(now.status, 409, JSON.stringify(now.body));
  assert.equal(now.body.error.message, "The session could not start: This month's sandbox allowance is used up. Turn on overage, or use your own Boat key.");
  log(`Run now -> 409 "${now.body.error.message}"`);
  await tick(c.due + 1_000);
  const [refused] = await ok(call("GET", `/v1/orgs/${corp.id}/api/automations/${c.id}/runs`, { token: cleo }), "runs");
  assert.deepEqual([refused.source, refused.status, refused.dork], ["schedule", "failed", null], JSON.stringify(refused));
  assert.match(refused.error, /allowance is used up/);
  log(`cron tick -> schedule run recorded as failed: "${refused.error}"; no session, no sandbox`);
  await ok(call("DELETE", `/v1/orgs/${corp.id}/api/automations/${c.id}`, { token: cleo }), "delete automation");
  console.log("automations e2e: all checks passed");
} catch (e) {
  console.error(globalThis.wlog?.slice(-3000));
  throw e;
} finally {
  for (const f of cleanup.reverse()) await Promise.resolve(f()).catch(() => {});
  if (box) {
    // Never leave a box behind: delete it straight at Boat.
    await fetch(`https://boat.dev/api/v1/sandboxes/${box}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${BOAT_API_KEY}`, "x-ascii-confirm-delete": box, ...(BOAT_ORG ? { "x-boat-org": BOAT_ORG } : {}) },
    }).catch(() => {});
    log(`cleanup: deleted box ${box} at Boat`);
  }
  await stopWorker();
  rmSync(ENV_FILE, { force: true });
  rmSync(STATE, { recursive: true, force: true });
}
