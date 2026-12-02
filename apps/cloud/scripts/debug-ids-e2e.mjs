// Debug IDs for cloud sessions (src/runtime/debugging.ts, handlemotion/dorks docs/debugging.md) through the real Worker
// (wrangler dev --local, started here) and a fake Boat API (in this file; DEV=1 + BOAT_API_URL points the debug reads at it). Two
// sessions of a Dorks Teams org and one of another org: a member copies session A's debug ID (the menu's POST .../debug-id), and
// session B's bridge, proving its own secret, reads A through the `debug` op (inspect, logs, transcript) with it. Checks who may mint,
// that the ID is the permission (no ID: only its own session; another org's ID, a malformed or expired one: refused) and that the
// org's secrets, the Boat key and token shapes never come back. No s2: the transcript is empty but answers.
//   node scripts/debug-ids-e2e.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

const PORT = Number(process.env.E2E_PORT ?? 8794);
const BOAT_PORT = PORT + 1;
const BASE = `http://localhost:${PORT}`;
const ENV_FILE = ".dev.vars.debug-ids-e2e";
const STATE = `.wrangler/debug-ids-e2e-${randomBytes(4).toString("hex")}`;
const BRIDGE_SECRET_KEY = randomBytes(32).toString("base64");
const BOAT_KEY = `boat_test_${randomBytes(12).toString("hex")}`;
const ORG_SECRET = `orgsecret-${randomBytes(12).toString("hex")}`;
const GH_TOKEN_SHAPE = `ghp_${randomBytes(18).toString("hex")}`;
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s] ${m}`);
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
  const email = `${name}-${randomBytes(4).toString("hex")}@e2e.test`;
  const res = await fetch(BASE + "/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", "expo-origin": "dorks://" },
    body: JSON.stringify({ email, password: "e2e-password-123", name }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  return { token: res.headers.get("set-auth-token"), id: (await res.json()).user.id, email };
}

/** The bridge's rpc as S2Transport sends it: HMAC(bridgeSecret, "bridge|<ts>|POST <path> <sha256(body)>"). */
async function rpc(sessionId, op, args) {
  const secret = createHmac("sha256", BRIDGE_SECRET_KEY).update(`bridge|${sessionId}`).digest("hex");
  const path = `/v1/bridge/${sessionId}/rpc`;
  const body = JSON.stringify({ op, args });
  const ts = String(Date.now());
  const digest = `POST ${path} ${createHash("sha256").update(body).digest("hex")}`;
  const proof = createHmac("sha256", secret).update(`bridge|${ts}|${digest}`).digest("hex");
  const res = await fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json", authorization: `DorksBridge ${ts}.${proof}` }, body });
  return { status: res.status, body: await res.json() };
}

// ---- a fake Boat: one sandbox per box id, its processes, command history and a log that prints secrets
const boatCalls = [];
const boat = createServer((req, res) => {
  const url = new URL(req.url, "http://boat");
  boatCalls.push({ path: url.pathname, auth: req.headers.authorization });
  const send = (status, body) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(body)));
  if (req.headers.authorization !== `Bearer ${BOAT_KEY}`) return send(401, { code: "unauthorized" });
  let m;
  if ((m = /^\/api\/v1\/sandboxes\/(bx_\w+)$/.exec(url.pathname)))
    return send(200, { sandbox: { id: m[1], state: "running", health: "degraded", healthReason: "bridge restarting", type: "standard", vcpu: 2, urls: { ssh: "secret-host" }, labels: { a: "b" } } });
  if ((m = /^\/api\/v1\/sandboxes\/(bx_\w+)\/processes$/.exec(url.pathname)))
    return send(200, {
      live: true,
      sampledAt: new Date().toISOString(),
      total: 1,
      processes: [{ pid: 7, user: "user", cpuPercent: 1.5, commandId: "cmd_bridge01", command: `node dorks-bridge --key ${BOAT_KEY}` }],
    });
  if ((m = /^\/api\/v1\/sandboxes\/(bx_\w+)\/command-history$/.exec(url.pathname)))
    return send(200, { commands: [{ commandId: "cmd_bridge01", mode: "background", status: "running", command: "node dorks-bridge", cwd: "/home/user" }] });
  if ((m = /^\/api\/v1\/sandboxes\/(bx_\w+)\/command-history\/(cmd_\w+)\/logs$/.exec(url.pathname)))
    return send(200, { data: `bridge up\nenv ORG=${ORG_SECRET}\nprinted ${GH_TOKEN_SHAPE}\nAuthorization: Bearer abcdefghijklmnopqrstuvwx\n`, nextOffset: 120, size: 120, done: true });
  send(404, { code: "not_found" });
});

let wrangler;
try {
  await new Promise((r) => boat.listen(BOAT_PORT, "127.0.0.1", r));
  const vars = readFileSync(".dev.vars.example", "utf8")
    .replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${randomBytes(32).toString("base64")}`)
    .replace(/^BETTER_AUTH_URL=.*$/m, `BETTER_AUTH_URL=${BASE}`)
    .replace(/^DEV_PLAN=.*$/m, "DEV_PLAN=teams")
    .replace(/^BOAT_API_URL=.*$/m, `BOAT_API_URL=http://127.0.0.1:${BOAT_PORT}/api/v1`)
    .replace(/^BOAT_API_KEY=.*$/m, "")
    .replace(/^BOAT_OAUTH_CLIENT_SECRET=.*$/m, "")
    .replace(/^ORG_SECRETS_KEK=.*$/m, `ORG_SECRETS_KEK=${randomBytes(32).toString("base64")}`)
    .replace(/^BRIDGE_SECRET_KEY=.*$/m, `BRIDGE_SECRET_KEY=${BRIDGE_SECRET_KEY}`)
    .replace(/^S2_.*$/gm, "");
  writeFileSync(ENV_FILE, vars, { mode: 0o600 });
  execFileSync("wrangler", ["d1", "migrations", "apply", "dorks-cloud", "--local", "--persist-to", STATE], { stdio: "ignore" });
  wrangler = spawn("wrangler", ["dev", "--local", "--port", String(PORT), "--persist-to", STATE, "--env-file", ENV_FILE], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  });
  let wlog = "";
  wrangler.stdout.on("data", (d) => (wlog += d));
  wrangler.stderr.on("data", (d) => (wlog += d));
  for (
    let i = 0;
    !(await fetch(BASE + "/").then(
      (r) => r.ok,
      () => false,
    ));
    i++
  ) {
    if (i > 150) throw new Error("wrangler dev did not start:\n" + wlog.slice(-2000));
    await sleep(200);
  }
  const d1 = (sql) => execFileSync("wrangler", ["d1", "execute", "dorks-cloud", "--local", "--persist-to", STATE, "--command", sql], { stdio: "ignore" });

  const alice = await signUp("alice");
  const mallory = await signUp("mallory");
  const org = (await ok(call("POST", "/api/auth/organization/create", { token: alice.token, body: { name: "Debug E2E", slug: `dbg-${randomBytes(4).toString("hex")}` } }), "team")).id;
  const other = (await ok(call("POST", "/api/auth/organization/create", { token: mallory.token, body: { name: "Other", slug: `oth-${randomBytes(4).toString("hex")}` } }), "other team")).id;
  await ok(call("PUT", `/v1/orgs/${org}/runtime/secrets/BOAT_API_KEY`, { token: alice.token, body: { value: BOAT_KEY } }), "Boat key");
  await ok(call("PUT", `/v1/orgs/${org}/runtime/secrets/MY_CLI_TOKEN`, { token: alice.token, body: { value: ORG_SECRET } }), "CLI secret");
  const now = Date.now();
  const [A, B, X] = ["sa" + randomBytes(6).toString("hex"), "sb" + randomBytes(6).toString("hex"), "sx" + randomBytes(6).toString("hex")];
  d1(
    "insert into runtime_sessions (id, org_id, title, provider, mode, state, box_id, box_provider, last_error, created_at, last_activity_at, bridge_seen_at) values " +
      `('${A}', '${org}', 'Broken session', 'claude', 'code', 'idle', 'bx_abcdefgh', 'teams', null, ${now}, ${now}, ${now}), ` +
      `('${B}', '${org}', 'Debugger', 'claude', 'code', 'working', 'bx_bcdefghj', 'teams', null, ${now}, ${now}, ${now}), ` +
      `('${X}', '${other}', 'Elsewhere', 'claude', 'code', 'idle', null, null, null, ${now}, ${now}, ${now})`,
  );
  d1(`insert into runtime_timers (session_id, name, due_at) values ('${A}', 'sleep', ${now + 300_000})`);
  log("wrangler dev up; a Teams org with sessions A and B (Boat key and a CLI secret saved), another org with session X");

  // The menu's Copy › Debug ID: a member of the session's org mints; anyone else gets the same 404 as no session.
  const minted = await ok(call("POST", `/v1/orgs/${org}/api/dorks/${A}/debug-id`, { token: alice.token }), "mint");
  assert.match(minted.debugId, /^dbg_[0-9a-f]{32}$/);
  assert.ok(Math.abs(minted.expiresAt - (Date.now() + 24 * 3600_000)) < 60_000);
  const refusedMint = {
    outsider: (await call("POST", `/v1/orgs/${org}/api/dorks/${A}/debug-id`, { token: mallory.token })).status,
    otherOrgsSession: (await call("POST", `/v1/orgs/${org}/api/dorks/${X}/debug-id`, { token: alice.token })).status,
    unknown: (await call("POST", `/v1/orgs/${org}/api/dorks/nope/debug-id`, { token: alice.token })).status,
  };
  assert.deepEqual(refusedMint, { outsider: 404, otherOrgsSession: 404, unknown: 404 });
  log(`PASS mint: ${minted.debugId.slice(0, 8)}…, expires in 24 h; refusals ${JSON.stringify(refusedMint)}`);

  // B's agent: debug_inspect of A with the ID.
  const inspected = await rpc(B, "debug", { action: "inspect", debugId: minted.debugId });
  assert.equal(inspected.status, 200, JSON.stringify(inspected.body));
  const r = inspected.body.result;
  assert.equal(r.chat.id, A);
  assert.equal(r.chat.state, "idle");
  assert.deepEqual(
    r.timers.map((t) => t.name),
    ["sleep"],
  );
  assert.equal(r.box.sandbox.health, "degraded");
  assert.equal(r.box.sandbox.urls, undefined, "a sandbox's URLs never leave");
  assert.equal(r.box.processes.list[0].commandId, "cmd_bridge01");
  assert.equal(r.box.history[0].commandId, "cmd_bridge01");
  const flat = JSON.stringify(r);
  assert.ok(!flat.includes(BOAT_KEY) && flat.includes("--key [redacted]"), "the Boat key is scrubbed");
  log(`PASS inspect A from B: state ${r.chat.state}, box ${r.box.sandbox.state}/${r.box.sandbox.health}, ${r.box.history.length} recorded command(s), Boat key scrubbed`);

  const logs = await rpc(B, "debug", { action: "logs", debugId: minted.debugId, commandId: "cmd_bridge01" });
  assert.equal(logs.status, 200, JSON.stringify(logs.body));
  assert.match(logs.body.result.data, /bridge up/);
  for (const s of [ORG_SECRET, GH_TOKEN_SHAPE, "abcdefghijklmnopqrstuvwx"]) assert.ok(!logs.body.result.data.includes(s), `log leaked ${s.slice(0, 6)}…`);
  log(`PASS logs: ${JSON.stringify(logs.body.result.data)}`);

  const transcript = await rpc(B, "debug", { action: "transcript", debugId: minted.debugId });
  assert.equal(transcript.status, 200, JSON.stringify(transcript.body));
  assert.equal(transcript.body.result.chatId, A);
  const own = await rpc(B, "debug", { action: "inspect" });
  assert.equal(own.body.result.chat.id, B);
  log("PASS transcript of A answers (no s2 here: empty); inspect without an ID is B itself");

  // The ID is the permission.
  const otherMint = await ok(call("POST", `/v1/orgs/${other}/api/dorks/${X}/debug-id`, { token: mallory.token }), "other org's mint");
  const refusedRead = {
    otherOrgsId: (await rpc(B, "debug", { action: "inspect", debugId: otherMint.debugId })).status,
    malformed: (await rpc(B, "debug", { action: "inspect", debugId: "dbg_123" })).status,
    unknown: (await rpc(B, "debug", { action: "inspect", debugId: "dbg_" + "0".repeat(32) })).status,
    badAction: (await rpc(B, "debug", { action: "delete" })).status,
    badCommand: (await rpc(B, "debug", { action: "logs", commandId: "../etc" })).status,
  };
  d1(`update runtime_debug_ids set expires_at = ${Date.now() - 1}`);
  refusedRead.expired = (await rpc(B, "debug", { action: "inspect", debugId: minted.debugId })).status;
  assert.deepEqual(refusedRead, { otherOrgsId: 403, malformed: 403, unknown: 403, badAction: 400, badCommand: 400, expired: 403 });
  log(`PASS refusals ${JSON.stringify(refusedRead)}`);
  assert.ok(
    boatCalls.every((c) => c.auth === `Bearer ${BOAT_KEY}`),
    "Boat is read with the org's key",
  );
  console.log("\nall debug ID checks passed");
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  wrangler?.kill();
  boat.close();
  rmSync(ENV_FILE, { force: true });
  rmSync(STATE, { recursive: true, force: true });
}
