// A plan switch between Dorks Teams and Dorks Cloud against REAL Boat (Codex review of #35): boxes made under Teams (the org's own
// Boat key) are paused, resumed and deleted with that key after the org moves to Cloud, never with cloud credit's. The same local
// Worker and state are restarted with DEV_PLAN=cloud for the switch; cloud credit points at a fake Boat locally, so a wrong key
// would fail visibly. Ends on Boat's 404 for both boxes. About a cent. Never prints a secret.
//   doppler run -p dorks -c dev_live -- sh -c 'BOAT_SNAPSHOT=my-dorks-base node scripts/runtime-provider-e2e.mjs'
// Cloud -> Teams too: CLOUD_ADMIN_E2E=1 with CLOUD_BOAT_API_KEY (Dorks' admin key), CLOUD_BOAT_ORG, CLOUD_BOAT_SNAPSHOT (Dorks' base
// snapshot, scripts/cloud-snapshot.mjs). Deleting the test org at the end makes the cloud credit sweep delete its environment and key.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

const { BOAT_API_KEY, BOAT_ORG = "", BOAT_SNAPSHOT } = process.env;
if (!BOAT_API_KEY || !BOAT_SNAPSHOT) throw new Error("BOAT_API_KEY and BOAT_SNAPSHOT are required");
const PORT = Number(process.env.E2E_PORT ?? 8792);
const BASE = `http://localhost:${PORT}`;
const ENV_FILE = ".dev.vars.runtime-provider-e2e";
const STATE = `.wrangler/runtime-provider-e2e-${randomBytes(4).toString("hex")}`;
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

const CLOUD = { key: process.env.CLOUD_BOAT_API_KEY || BOAT_API_KEY, org: process.env.CLOUD_BOAT_ORG ?? BOAT_ORG, snapshot: process.env.CLOUD_BOAT_SNAPSHOT || BOAT_SNAPSHOT };
if (process.env.CLOUD_ADMIN_E2E === "1" && !(process.env.CLOUD_BOAT_API_KEY && process.env.CLOUD_BOAT_SNAPSHOT))
  throw new Error("CLOUD_ADMIN_E2E=1 needs CLOUD_BOAT_API_KEY (Dorks' admin key) and CLOUD_BOAT_SNAPSHOT (Dorks' base snapshot)");
/** A sandbox on Dorks' account, as that account sees it. */
async function cloudBoatState(id) {
  const res = await fetch(`https://boat.dev/api/v1/sandboxes/${id}`, { headers: { authorization: `Bearer ${CLOUD.key}`, ...(CLOUD.org ? { "x-boat-org": CLOUD.org } : {}) } });
  if (res.status === 404) return 404;
  return (await res.json()).sandbox?.state ?? `HTTP ${res.status}`;
}
let wrangler;
const secrets = { kek: randomBytes(32).toString("base64"), bridge: randomBytes(32).toString("base64"), auth: randomBytes(32).toString("base64") };
async function startWrangler(plan) {
  if (wrangler) {
    wrangler.kill();
    for (
      let i = 0;
      await fetch(BASE + "/").then(
        () => true,
        () => false,
      );
      i++
    ) {
      if (i > 50) throw new Error("the old wrangler did not stop");
      await sleep(200);
    }
  }
  const vars = readFileSync(".dev.vars.example", "utf8")
    .replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${secrets.auth}`)
    .replace(/^BETTER_AUTH_URL=.*$/m, `BETTER_AUTH_URL=${BASE}`)
    .replace(/^DEV_PLAN=.*$/m, `DEV_PLAN=${plan}`)
    .replace(/^ORG_SECRETS_KEK=.*$/m, `ORG_SECRETS_KEK=${secrets.kek}`)
    .replace(/^BRIDGE_SECRET_KEY=.*$/m, `BRIDGE_SECRET_KEY=${secrets.bridge}`)
    .replace(/^S2_.*$/gm, "")
    .replace(/^BOAT_API_URL=.*$/m, "BOAT_API_URL=https://boat.dev/api/v1")
    .replace(/^BOAT_API_KEY=.*$/m, "")
    .replace(/^BOAT_ORG=.*$/m, "");
  // Dorks' account for Dorks Cloud (the Worker's BOAT_API_KEY): CLOUD_BOAT_* when given (an admin key: cloud credit makes the org an
  // environment and a scoped key in it), else the Teams key's account.
  writeFileSync(ENV_FILE, `${vars}\nBOAT_API_KEY=${CLOUD.key}\nBOAT_ORG=${CLOUD.org}\nCLOUD_BOAT_SNAPSHOT=${CLOUD.snapshot}\n`, { mode: 0o600 });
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
  log(`wrangler dev up with DEV_PLAN=${plan}`);
}

let owner;
let org;
const live = new Set();
try {
  execFileSync("wrangler", ["d1", "migrations", "apply", "dorks-cloud", "--local", "--persist-to", STATE], { stdio: "ignore" });
  await startWrangler("teams");
  owner = await signUp("pia");
  org = (await ok(call("POST", "/api/auth/organization/create", { token: owner.token, body: { name: "Switch E2E", slug: `sw-e2e-${randomBytes(4).toString("hex")}` } }), "team")).id;
  for (const [n, v] of [
    ["BOAT_API_KEY", BOAT_API_KEY],
    ["BOAT_ORG", BOAT_ORG],
    ["BOAT_SNAPSHOT", BOAT_SNAPSHOT],
    ["CLAUDE_CODE_OAUTH_TOKEN", "e2e-placeholder"],
  ])
    if (v) await ok(call("PUT", `/v1/orgs/${org}/runtime/secrets/${n}`, { token: owner.token, body: { value: v } }), n);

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
  const start = async (provider = "teams") => {
    const { id } = await ok(call("POST", `/v1/dev/runtime/orgs/${org}/sessions`, { token: owner.token, body: { instructions: "Say hello." } }), "start");
    live.add(id);
    const v = await until("its box", async () => ((x) => (x.session.box_id || x.session.state === "error" ? x : null))(await view(id)), 5 * 60_000);
    assert.equal(v.session.box_provider, provider, JSON.stringify(v.session));
    await input(id, "agent_ready");
    await input(id, "turn_idle", { queued: false });
    return { id, box: v.session.box_id };
  };
  const state = (id) => view(id).then((v) => v.session.state);
  const gone = (box, read = boatState) => until(`Boat to drop ${box}`, async () => ((s) => (s === 404 || s === "cancelled" ? s : null))(await read(box)), 3 * 60_000);

  const a = await start();
  const b = await start();
  await input(b.id, "sleep_due");
  await until("B sleeping", async () => (await state(b.id)) === "sleeping", 5 * 60_000);
  log(`under Dorks Teams: A ${a.box} idle, B ${b.box} paused (Boat: ${await boatState(b.box)}); both recorded box_provider=teams`);

  await startWrangler("cloud"); // the org is now on Dorks Cloud
  await input(a.id, "sleep_due");
  await until("A sleeping", async () => ["sleeping", "error"].includes(await state(a.id)), 5 * 60_000);
  assert.equal(await state(a.id), "sleeping");
  log(`on Dorks Cloud: A paused with the Teams key it was made with (Boat: ${await boatState(a.box)})`);
  await ok(call("DELETE", S(a.id), { token: owner.token }), "delete A");
  log(`on Dorks Cloud: A deleted with its Teams key: Boat answers ${await gone(a.box)} for ${a.box}`);
  live.delete(a.id);

  await input(b.id, "user_message", { queued: true });
  log(`on Dorks Cloud: B resumed -> made under Teams, so deleted there: Boat answers ${await gone(b.box)} for ${b.box}; the session starts over on Cloud (${await state(b.id)})`);
  await ok(call("DELETE", S(b.id), { token: owner.token }), "delete B");
  await until("B gone", async () => (await call("GET", S(b.id), { token: owner.token })).status === 404, 3 * 60_000);
  live.delete(b.id);

  // Cloud -> Teams (Codex review of #39): boxes made on Dorks' account under Cloud are paused, deleted and replaced after the org
  // leaves Cloud, when the sweep has revoked its scoped key: with Dorks' account key. Needs CLOUD_ADMIN_E2E=1 and a BOAT_API_KEY
  // that may create environments and API keys (Dorks' account key): cloud credit makes the org one of each.
  if (process.env.CLOUD_ADMIN_E2E !== "1") {
    log("Cloud -> Teams skipped (set CLOUD_ADMIN_E2E=1 with an admin Boat key)");
    log("runtime provider e2e passed");
  } else {
    const c = await start("cloud");
    const d = await start("cloud");
    await input(d.id, "sleep_due");
    await until("D sleeping", async () => (await state(d.id)) === "sleeping", 5 * 60_000);
    log(`under Dorks Cloud: C ${c.box} idle, D ${d.box} paused; both box_provider=cloud (Dorks' account, the org's scoped key)`);
    await startWrangler("teams");
    await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent("* * * * *")}`); // the sweep: the org left Cloud, its scoped key is revoked
    await input(c.id, "sleep_due");
    await until("C sleeping", async () => ["sleeping", "error"].includes(await state(c.id)), 5 * 60_000);
    assert.equal(await state(c.id), "sleeping", JSON.stringify((await view(c.id)).session));
    await ok(call("DELETE", S(c.id), { token: owner.token }), "delete C");
    log(`back on Dorks Teams, scoped key revoked: C paused and deleted with Dorks' account key: Boat answers ${await gone(c.box, cloudBoatState)} for ${c.box}`);
    live.delete(c.id);
    await input(d.id, "user_message", { queued: true });
    log(`D resumed -> made under Cloud, deleted on Dorks' account: Boat answers ${await gone(d.box, cloudBoatState)} for ${d.box}`);
    const fresh = await until("D's Teams box", async () => ((x) => (x.session.box_id && x.session.box_id !== d.box ? x : x.session.state === "error" ? x : null))(await view(d.id)), 5 * 60_000);
    assert.equal(fresh.session.box_provider, "teams", JSON.stringify(fresh.session));
    await ok(call("DELETE", S(d.id), { token: owner.token }), "delete D");
    log(`D started over on a Teams box ${fresh.session.box_id}; deleted: Boat answers ${await gone(fresh.session.box_id)}`);
    live.delete(d.id);
    // The org goes: the sweep deletes its cloud credit environment on Dorks' account.
    await ok(call("POST", "/api/auth/organization/delete", { token: owner.token, body: { organizationId: org } }), "delete org");
    await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent("* * * * *")}`);
    org = null;
    log("runtime provider e2e passed");
  }
} catch (e) {
  console.error(e);
  console.error("--- wrangler log (tail) ---\n" + (globalThis.wlog ?? "").slice(-3000));
  process.exitCode = 1;
} finally {
  if (owner && live.size) {
    // Whatever is left was made under Teams: delete it there.
    await startWrangler("teams").catch(() => {});
    for (const id of live) await call("DELETE", `/v1/dev/runtime/orgs/${org}/sessions/${id}`, { token: owner.token }).catch(() => {});
    await sleep(20_000);
  }
  wrangler?.kill();
  rmSync(ENV_FILE, { force: true });
  rmSync(STATE, { recursive: true, force: true });
}
