// Cleanup paths of the org runtime against REAL Boat (Codex review of #30), each ending on Boat's 404 for the boxes:
//   1. a replacement superseded by a delete: the old box (known only to the pending replace job) is deleted by the destroy;
//   2. a delete that ran out of retries (the Boat key was removed) restarts when deleted again, once the key is back;
//   3. deleting the org destroys its sessions (boxes, streams, rows) and then its secrets.
// DEV-only fault switches make 1 and 2 deterministic. About a cent of Boat time. Never prints a secret.
//   doppler run -p dorks -c dev_live -- sh -c 'BOAT_SNAPSHOT=my-dorks-base node scripts/runtime-cleanup-e2e.mjs'
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

const { BOAT_API_KEY, BOAT_ORG = "", BOAT_SNAPSHOT } = process.env;
if (!BOAT_API_KEY || !BOAT_SNAPSHOT) throw new Error("BOAT_API_KEY and BOAT_SNAPSHOT are required");
const PORT = Number(process.env.E2E_PORT ?? 8791);
const BASE = `http://localhost:${PORT}`;
const ENV_FILE = ".dev.vars.runtime-cleanup-e2e";
const STATE = `.wrangler/runtime-cleanup-e2e-${randomBytes(4).toString("hex")}`;
const SLEEP_MS = 15_000;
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
  const email = `${name}-${randomBytes(4).toString("hex")}@e2e.test`;
  const res = await fetch(BASE + "/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", "expo-origin": "dorks://" },
    body: JSON.stringify({ email, password: "e2e-password-123", name }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  return { token: res.headers.get("set-auth-token") };
}
/** Boat's own view of a sandbox: its state, or 404. */
async function boatState(id) {
  const res = await fetch(`https://boat.dev/api/v1/sandboxes/${id}`, { headers: { authorization: `Bearer ${BOAT_API_KEY}`, ...(BOAT_ORG ? { "x-boat-org": BOAT_ORG } : {}) } });
  if (res.status === 404) return 404;
  return (await res.json()).sandbox?.state ?? `HTTP ${res.status}`;
}

let wrangler;
let owner;
let org;
const live = new Set(); // dev routes of sessions still to delete if the run fails
try {
  const vars = readFileSync(".dev.vars.example", "utf8")
    .replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${randomBytes(32).toString("base64")}`)
    .replace(/^BETTER_AUTH_URL=.*$/m, `BETTER_AUTH_URL=${BASE}`)
    .replace(/^DEV_PLAN=.*$/m, "DEV_PLAN=teams")
    .replace(/^ORG_SECRETS_KEK=.*$/m, `ORG_SECRETS_KEK=${randomBytes(32).toString("base64")}`)
    .replace(/^BRIDGE_SECRET_KEY=.*$/m, `BRIDGE_SECRET_KEY=${randomBytes(32).toString("base64")}`)
    .replace(/^(BOAT_|S2_).*$/gm, "");
  writeFileSync(ENV_FILE, vars, { mode: 0o600 });
  execFileSync("wrangler", ["d1", "migrations", "apply", "dorks-cloud", "--local", "--persist-to", STATE], { stdio: "ignore" });
  wrangler = spawn("wrangler", ["dev", "--local", "--port", String(PORT), "--persist-to", STATE, "--env-file", ENV_FILE, "--test-scheduled"], {
    stdio: ["ignore", "pipe", "pipe"],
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
  owner = await signUp("cleo");
  org = (await ok(call("POST", "/api/auth/organization/create", { token: owner.token, body: { name: "Cleanup E2E", slug: `cl-e2e-${randomBytes(4).toString("hex")}` } }), "team")).id;
  const secret = (name, value) => ok(call("PUT", `/v1/orgs/${org}/runtime/secrets/${name}`, { token: owner.token, body: { value } }), `secret ${name}`);
  for (const [n, v] of [
    ["BOAT_API_KEY", BOAT_API_KEY],
    ["BOAT_ORG", BOAT_ORG],
    ["BOAT_SNAPSHOT", BOAT_SNAPSHOT],
    ["CLAUDE_CODE_OAUTH_TOKEN", "e2e-placeholder"],
  ])
    if (v) await secret(n, v);
  log(`wrangler dev up; Dorks Teams org ${org.slice(0, 8)} with its Boat key and snapshot`);

  const S = (id) => `/v1/dev/runtime/orgs/${org}/sessions/${id}`;
  const view = (id) => ok(call("GET", S(id), { token: owner.token }), "session");
  const input = (id, t, extra = {}) => ok(call("POST", `${S(id)}/input`, { token: owner.token, body: { t, ...extra } }), t);
  const until = async (what, fn, ms) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await sleep(1000);
    }
  };
  const start = async () => {
    const { id } = await ok(call("POST", `/v1/dev/runtime/orgs/${org}/sessions`, { token: owner.token, body: { instructions: "Say hello." } }), "start");
    live.add(id);
    const v = await until("its box", async () => ((x) => (x.session.box_id || x.session.state === "error" ? x : null))(await view(id)), 5 * 60_000);
    assert.ok(v.session.box_id, JSON.stringify(v.session));
    return { id, box: v.session.box_id };
  };
  const gone = (box) => until(`Boat to drop ${box}`, async () => ((s) => (s === 404 || s === "cancelled" ? s : null))(await boatState(box)), 3 * 60_000);
  const sessionGone = (id) => until("the session's rows", async () => (await call("GET", S(id), { token: owner.token })).status === 404, 3 * 60_000);

  // 1. A replacement superseded by a delete.
  const a = await start();
  await input(a.id, "agent_ready");
  await input(a.id, "turn_idle", { queued: false });
  await input(a.id, "sleep_due");
  await until("sleeping", async () => (await view(a.id)).session.state === "sleeping", 5 * 60_000);
  await input(a.id, "user_message", { queued: true });
  await until("the resume", async () => (await view(a.id)).jobs.some((j) => j.kind === "resume" && j.done_at), 5 * 60_000);
  await ok(call("POST", "/v1/dev/runtime/job-faults", { token: owner.token, body: { holdReplace: true } }), "hold replace");
  await input(a.id, "wake_failed");
  let v = await view(a.id);
  const pending = v.jobs.find((j) => j.kind === "replace" && !j.done_at);
  assert.ok(pending && pending.box_id === a.box && v.session.box_id === null, JSON.stringify(v));
  log(`1. wake_failed -> replace job pending (held), the session's box_id cleared, old box ${a.box} only in the job`);
  await ok(call("DELETE", S(a.id), { token: owner.token }), "delete");
  await sessionGone(a.id);
  live.delete(a.id);
  await ok(call("POST", "/v1/dev/runtime/job-faults", { token: owner.token, body: { holdReplace: false } }), "release");
  log(`1. delete -> destroy took the pending replacement's box: Boat answers ${await gone(a.box)} for ${a.box}`);

  // 1b. The other order (Codex review of #36): the replacement runs after the delete but before the destroy. It deletes the old box.
  const a2 = await start();
  await input(a2.id, "agent_ready");
  await input(a2.id, "turn_idle", { queued: false });
  await input(a2.id, "sleep_due");
  await until("sleeping", async () => (await view(a2.id)).session.state === "sleeping", 5 * 60_000);
  await input(a2.id, "user_message", { queued: true });
  await until("the resume", async () => (await view(a2.id)).jobs.some((j) => j.kind === "resume" && j.done_at), 5 * 60_000);
  await ok(call("POST", "/v1/dev/runtime/job-faults", { token: owner.token, body: { holdReplace: true, holdDestroy: true } }), "hold both");
  await input(a2.id, "wake_failed");
  await ok(call("DELETE", S(a2.id), { token: owner.token }), "delete (destroy held)");
  await ok(call("POST", "/v1/dev/runtime/job-faults", { token: owner.token, body: { holdReplace: false } }), "release replace");
  const repl = await until("the replacement to run", async () => (await view(a2.id)).jobs.find((j) => j.kind === "replace" && j.done_at), 2 * 60_000);
  log(`1b. delete first, destroy held; the replacement ran (${repl.error}): Boat answers ${await gone(a2.box)} for the old box ${a2.box} before any destroy`);
  await ok(call("POST", "/v1/dev/runtime/job-faults", { token: owner.token, body: { holdDestroy: false } }), "release destroy");
  await ok(call("DELETE", S(a2.id), { token: owner.token }), "delete again (restarts the held destroy)");
  await sessionGone(a2.id);
  live.delete(a2.id);
  log("1b. destroy released -> session gone");

  // 2. A delete that ran out of retries restarts with another delete.
  const b = await start();
  await ok(call("DELETE", `/v1/orgs/${org}/runtime/secrets/BOAT_API_KEY`, { token: owner.token }), "remove key");
  await ok(call("DELETE", S(b.id), { token: owner.token }), "delete");
  // 4 attempts (max_retries 3, 5/10/15 s apart): then the job is still pending and the session still there.
  await sleep(45_000);
  v = await view(b.id);
  const stuck = v.jobs.find((j) => j.kind === "destroy");
  assert.ok(v.session.deleting && stuck && !stuck.done_at && /Boat API key/.test(stuck.error), JSON.stringify(v));
  assert.ok(["ready", "idle", "running"].includes(await boatState(b.box)));
  log(`2. Boat key removed, delete -> retries ran out; session still deleting, destroy pending ("${stuck.error}"), box ${b.box} still up`);
  await secret("BOAT_API_KEY", BOAT_API_KEY);
  await ok(call("DELETE", S(b.id), { token: owner.token }), "delete again");
  await sessionGone(b.id);
  live.delete(b.id);
  log(`2. key restored, delete again -> the pending destroy ran now: Boat answers ${await gone(b.box)} for ${b.box}`);

  // 3. Deleting the org (with an MCP server, whose sealed values must go with its secrets).
  await ok(
    call("PUT", `/v1/orgs/${org}/api/mcp-servers/ctx`, { token: owner.token, body: { transport: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer x" } } }),
    "mcp server",
  );
  const c = await start();
  await ok(call("POST", "/api/auth/organization/delete", { token: owner.token, body: { organizationId: org } }), "delete org");
  const remnants = () => ok(call("GET", `/v1/dev/runtime/remnants/${org}`, { token: owner.token }), "remnants");
  await until("the org's sessions", async () => (await remnants()).sessions === 0, 3 * 60_000);
  live.delete(c.id);
  await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent("* * * * *")}`);
  const left = await remnants();
  assert.deepEqual(left, { sessions: 0, pendingJobs: 0, secrets: 0, mcpServers: 0, deletion: 0 });
  log(`3. org deleted -> its session destroyed, Boat answers ${await gone(c.box)} for ${c.box}; then its secrets: ${JSON.stringify(left)}`);
  org = null;
  log("runtime cleanup e2e passed");
} catch (e) {
  console.error(e);
  console.error("--- wrangler log (tail) ---\n" + (globalThis.wlog ?? "").slice(-3000));
  process.exitCode = 1;
} finally {
  if (owner) {
    await call("POST", "/v1/dev/runtime/job-faults", { token: owner.token, body: { holdReplace: false, holdDestroy: false } }).catch(() => {});
    if (org) await call("PUT", `/v1/orgs/${org}/runtime/secrets/BOAT_API_KEY`, { token: owner.token, body: { value: BOAT_API_KEY } }).catch(() => {});
    for (const id of live) await call("DELETE", `/v1/dev/runtime/orgs/${org}/sessions/${id}`, { token: owner.token }).catch(() => {});
    if (live.size) await sleep(20_000);
  }
  wrangler?.kill();
  rmSync(ENV_FILE, { force: true });
  rmSync(STATE, { recursive: true, force: true });
}
