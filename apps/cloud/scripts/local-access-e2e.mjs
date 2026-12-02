// Local access for cloud sessions (src/runtime/local.ts; handlemotion/dorks docs/local-access.md, "Cloud sessions"), end to end:
// the real Worker (wrangler dev --local, started here) and a REAL Dorks server from the monorepo checkout (DORKS_REPO, default
// ../..), paired to it through the Mac's own pairing flow, so its relay link, its check of the actor token against this Worker's
// JWKS and its local-access endpoint all run for real. The bridge's calls are signed as dorks-bridge signs them. No s2: the chat
// cards are best effort and are skipped; the requests' rows in D1 say the same.
//
//   node scripts/local-access-e2e.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const PORT = Number(process.env.E2E_PORT ?? 8796);
const BASE = "http://localhost:" + PORT;
const DORKS = resolve(process.env.DORKS_REPO ?? "../..");
const ENV_FILE = ".dev.vars.local-e2e";
const STATE = ".wrangler/local-e2e-" + randomBytes(4).toString("hex");
const BRIDGE_SECRET_KEY = randomBytes(32).toString("base64");
const MAC_TOKEN = "e2e-owner-" + randomBytes(8).toString("hex");
const t0 = Date.now();
const log = (m) => console.log("[" + ((Date.now() - t0) / 1000).toFixed(1).padStart(6) + " s] " + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(base, method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), "expo-origin": "dorks://", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const cloud = (method, path, opts) => call(BASE, method, path, opts);
const ok = async (p, what) => {
  const r = await p;
  assert.ok(r.status >= 200 && r.status < 300, what + ": " + r.status + " " + JSON.stringify(r.body));
  return r.body;
};
async function signUp(name) {
  const email = name + "-" + randomBytes(4).toString("hex") + "@e2e.test";
  const res = await fetch(BASE + "/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", "expo-origin": "dorks://" },
    body: JSON.stringify({ email, password: "e2e-password-123", name }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  return { token: res.headers.get("set-auth-token"), id: (await res.json()).user.id, email };
}

const hmac = (key, msg) => createHmac("sha256", key).update(msg).digest("hex");
const rpc = (id, op, args = {}) => {
  const text = JSON.stringify({ op, args });
  const path = "/v1/bridge/" + id + "/rpc";
  const ts = Date.now();
  const proof = hmac(hmac(BRIDGE_SECRET_KEY, "bridge|" + id), "bridge|" + ts + "|POST " + path + " " + createHash("sha256").update(text).digest("hex"));
  return fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json", authorization: "DorksBridge " + ts + "." + proof }, body: text }).then(async (r) => ({
    status: r.status,
    body: await r.json(),
  }));
};

let wrangler;
let mac;
const macDir = mkdtempSync(join(tmpdir(), "local-e2e-mac-"));

async function main() {
  const vars = readFileSync(".dev.vars.example", "utf8")
    .replace(/^BETTER_AUTH_SECRET=.*$/m, "BETTER_AUTH_SECRET=" + randomBytes(32).toString("base64"))
    .replace(/^BETTER_AUTH_URL=.*$/m, "BETTER_AUTH_URL=" + BASE)
    .replace(/^DEV_PLAN=.*$/m, "DEV_PLAN=teams")
    .replace(/^(BOAT_|S2_|ORG_SECRETS_KEK|BRIDGE_SECRET_KEY|RUNTIME_SLEEP_MS|GITHUB_).*$/gm, "");
  writeFileSync(ENV_FILE, vars + "\nORG_SECRETS_KEK=" + randomBytes(32).toString("base64") + "\nBRIDGE_SECRET_KEY=" + BRIDGE_SECRET_KEY + "\nRUNTIME_SLEEP_MS=3600000\n", { mode: 0o600 });
  if (
    await fetch(BASE + "/").then(
      () => true,
      () => false,
    )
  )
    throw new Error("port " + PORT + " is in use");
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
    if (i > 150) throw new Error("wrangler dev did not start");
    await sleep(200);
  }
  const d1 = (sql) => JSON.parse(execFileSync("wrangler", ["d1", "execute", "dorks-cloud", "--local", "--persist-to", STATE, "--json", "--command", sql], { encoding: "utf8" }))[0].results;
  log("wrangler dev up");

  // --- alice starts the session and owns the Mac; bob is her teammate
  const alice = await signUp("alice");
  const bob = await signUp("bob");
  const team = await ok(cloud("POST", "/api/auth/organization/create", { token: alice.token, body: { name: "Local E2E", slug: "local-" + randomBytes(4).toString("hex") } }), "team");
  const inv = await ok(cloud("POST", "/api/auth/organization/invite-member", { token: alice.token, body: { email: bob.email, role: "admin", organizationId: team.id } }), "invite");
  await ok(cloud("POST", "/api/auth/organization/accept-invitation", { token: bob.token, body: { invitationId: inv.id } }), "accept");
  await ok(cloud("PUT", "/v1/orgs/" + team.id + "/runtime/secrets/CLAUDE_CODE_OAUTH_TOKEN", { token: alice.token, body: { value: "e2e-placeholder" } }), "claude secret");
  const { id } = await ok(cloud("POST", "/v1/dev/runtime/orgs/" + team.id + "/sessions", { token: alice.token, body: { instructions: "Look at my Mac." } }), "start");
  for (let i = 0; i < 40 && d1("select state from runtime_sessions where id = '" + id + "'")[0].state === "creating"; i++) await sleep(250);
  d1("update runtime_sessions set state = 'idle' where id = '" + id + "'");

  // No computer yet: the agent hears so at once.
  const none = await rpc(id, "local", { action: "request", kind: "run", command: "echo hi", reason: "check" });
  assert.equal(none.status, 502, JSON.stringify(none.body));
  assert.match(none.body.error.message, /no computer connected/);
  log("PASS no Mac connected -> " + none.body.error.code);

  // --- a real Dorks server as alice's Mac, paired through its own flow
  mac = spawn("bun", ["run", join(DORKS, "apps/server/src/main.ts")], {
    cwd: DORKS,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DORKS_|BOAT_|CLAUDE|GH_TOKEN|GITHUB)/.test(k))),
      DORKS_DATA_DIR: macDir,
      DORKS_UI_PORT: "0",
      DORKS_OWNER_TOKEN: MAC_TOKEN,
      DORKS_CLOUD_URL: BASE,
      DORKS_SANDBOXES_WITHOUT_PLAN: "1",
    },
  });
  let macOut = "";
  const macUrl = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("the Mac server did not start:\n" + macOut)), 60_000);
    mac.stdout.on("data", (d) => {
      macOut += d;
      for (const line of macOut.split("\n")) {
        try {
          const j = JSON.parse(line);
          if (j.ready && j.ui) {
            clearTimeout(t);
            return res(new URL(j.ui).origin);
          }
        } catch {}
      }
    });
    mac.stderr.on("data", (d) => (macOut += d));
  });
  const onMac = (method, path, body) => call(macUrl, method, path, { token: MAC_TOKEN, body });
  const signIn = await ok(onMac("POST", "/api/cloud/sign-in"), "start desktop sign-in");
  const state = new URL(signIn.url).searchParams.get("state");
  const { code } = await ok(cloud("POST", "/v1/app-handoff", { token: alice.token, body: { state } }), "issue handoff");
  await ok(onMac("POST", "/api/cloud/sign-in/finish", { code, state }), "finish desktop sign-in");
  for (let i = 0; ; i++) {
    const macs = await ok(cloud("GET", "/v1/macs", { token: alice.token }), "macs");
    if (macs.some((m) => m.online)) break;
    if (i > 60) throw new Error("the Mac never came online:\n" + macOut);
    await sleep(500);
  }
  log("real Dorks server paired and online at " + macUrl);

  const wait = async (requestId) => {
    for (let i = 0; i < 20; i++) {
      const r = (await ok(rpc(id, "local", { action: "wait", requestId, waitMs: 8000 }), "wait")).result;
      if (r.status !== "pending" && r.status !== "running") return r;
    }
    throw new Error("still waiting on " + requestId);
  };
  const decide = (u, requestId, decision) => cloud("POST", "/v1/orgs/" + team.id + "/api/dorks/" + id + "/local/" + requestId, { token: u.token, body: { decision } });

  // --- the first request asks; a teammate cannot answer for alice's computer; alice allows the session
  const first = (await ok(rpc(id, "local", { action: "request", kind: "run", command: "echo from-alices-mac && whoami", cwd: "~", reason: "Which user am I?" }), "request")).result;
  assert.equal(first.status, "pending");
  const again = await rpc(id, "local", { action: "request", kind: "run", command: "echo again", reason: "again" });
  assert.equal(again.body.error.code, "conflict");
  assert.equal((await decide(bob, first.requestId, "session")).status, 403);
  const pendingWait = (await ok(rpc(id, "local", { action: "wait", requestId: first.requestId, waitMs: 0 }), "wait 0")).result;
  assert.equal(pendingWait.status, "pending");
  await ok(decide(alice, first.requestId, "session"), "allow");
  const r1 = await wait(first.requestId);
  assert.equal(r1.status, "done", JSON.stringify(r1));
  assert.equal(r1.exitCode, 0);
  assert.match(r1.output, /from-alices-mac/);
  log("PASS asked, bob refused (403), alice allowed for the session, ran on the Mac: " + JSON.stringify(r1.output.trim()));

  // --- later requests of the session run at once; reads and failures come back too
  const file = join(macDir, "..", "local-e2e-note-" + randomBytes(3).toString("hex") + ".txt");
  writeFileSync(file, "only on alice's mac\n");
  const second = (await ok(rpc(id, "local", { action: "request", kind: "read", path: file, reason: "Read the note" }), "read")).result;
  assert.equal(second.status, "running");
  const r2 = await wait(second.requestId);
  rmSync(file, { force: true });
  assert.deepEqual([r2.status, r2.output], ["done", "only on alice's mac\n"]);
  const third = (await ok(rpc(id, "local", { action: "request", kind: "run", command: "exit 3", reason: "fail" }), "fail")).result;
  const r3 = await wait(third.requestId);
  assert.deepEqual([r3.status, r3.exitCode], ["failed", 3]);
  const secret = (await ok(rpc(id, "local", { action: "request", kind: "read", path: join(macDir, "secrets.json"), reason: "nope" }), "secret")).result;
  const r4 = await wait(secret.requestId);
  assert.equal(r4.status, "failed");
  assert.match(r4.error, /never shared|does not exist/);
  log("PASS later requests run without asking: read a file, exit 3 reported, Dorks' own data refused (" + r4.error + ")");

  // --- deny, and the Mac's own switch
  d1("update runtime_sessions set local_allowed_at = null where id = '" + id + "'");
  const denied = (await ok(rpc(id, "local", { action: "request", kind: "run", command: "echo no", reason: "deny me" }), "deny req")).result;
  assert.equal(denied.status, "pending");
  await ok(decide(alice, denied.requestId, "deny"), "deny");
  const r5 = await wait(denied.requestId);
  assert.deepEqual([r5.status, r5.error], ["denied", "The owner declined."]);
  await ok(onMac("PUT", "/api/local-access", { enabled: false }), "switch off");
  const off = await rpc(id, "local", { action: "request", kind: "run", command: "echo off", reason: "off" });
  assert.equal(off.body.error.code, "forbidden", JSON.stringify(off.body));
  assert.match(off.body.error.message, /turned off access/);
  log("PASS deny reaches the agent; Agents can ask Off on the Mac refuses (" + off.body.error.code + ")");

  // --- an unanswered request expires on its timer
  await ok(onMac("PUT", "/api/local-access", { enabled: true }), "switch on");
  const late = (await ok(rpc(id, "local", { action: "request", kind: "run", command: "echo late", reason: "late" }), "late")).result;
  d1("update runtime_local_requests set expires_at = 1 where id = '" + late.requestId + "'");
  d1("update runtime_timers set due_at = 1 where name = 'local_expiry:" + late.requestId + "'");
  await fetch(BASE + "/__scheduled?cron=" + encodeURIComponent("* * * * *"));
  assert.equal(d1("select status from runtime_local_requests where id = '" + late.requestId + "'")[0].status, "expired");
  log("PASS an unanswered request expires on its timer");
  console.log("\nlocal-access e2e: all passed");
}

main()
  .catch((e) => {
    console.error(e);
    if (globalThis.wlog) console.error("--- wrangler log tail ---\n" + globalThis.wlog.slice(-3000));
    process.exitCode = 1;
  })
  .finally(() => {
    wrangler?.kill();
    mac?.kill();
    rmSync(ENV_FILE, { force: true });
    rmSync(STATE, { recursive: true, force: true });
    rmSync(macDir, { recursive: true, force: true });
  });
