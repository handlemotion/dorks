// A dork starts a worker on the owner's own Mac, and connects a provider from it, end to end: the real Worker (wrangler dev --local,
// started here) and a REAL Dorks server from the monorepo checkout (DORKS_REPO, default ../..), paired to it through the Mac's own
// pairing flow, so the relay link, the actor token check and the connect routes run for real. The coordinator's calls are signed as
// dorks-bridge signs them (the `crew` op). The Mac's `nsc` is a stand-in script that records how it was called and prints a token.
// Shows: build_list says the Mac is connected only once it is; dork_create target "local" starts a local worker on it; the Namespace
// connect flow runs nsc login and nsc token create with a name, the instance grant and --output token, and the token is saved into
// Settings without ever appearing in a coordinator's result.
// With OLD_MAC=1 and DORKS_REPO at a checkout of a desktop release from before connect flows (git worktree add ../old desktop-v0.51.1),
// it shows instead what a dork is told when the owner's app is too old: the version it needs, not the relay's bare refusal.
//
//   node scripts/connect-e2e.mjs
//   OLD_MAC=1 DORKS_REPO=/path/to/dorks-at-desktop-v0.51.1 node scripts/connect-e2e.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const PORT = Number(process.env.E2E_PORT ?? 8797);
const BASE = "http://localhost:" + PORT;
const DORKS = resolve(process.env.DORKS_REPO ?? "../..");
const ENV_FILE = ".dev.vars.connect-e2e";
const STATE = ".wrangler/connect-e2e-" + randomBytes(4).toString("hex");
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
const macDir = mkdtempSync(join(tmpdir(), "connect-e2e-mac-"));
const macHome = mkdtempSync(join(tmpdir(), "connect-e2e-home-"));
const TOKEN = "nsc_e2e_SECRET_" + randomBytes(6).toString("hex");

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

  // --- alice owns the Mac and a coordinator (a nerd); bob is her teammate
  const alice = await signUp("alice");
  const team = await ok(cloud("POST", "/api/auth/organization/create", { token: alice.token, body: { name: "Connect E2E", slug: "connect-" + randomBytes(4).toString("hex") } }), "team");
  await ok(cloud("PUT", "/v1/orgs/" + team.id + "/runtime/secrets/CLAUDE_CODE_OAUTH_TOKEN", { token: alice.token, body: { value: "e2e-placeholder" } }), "claude secret");
  const { id } = await ok(cloud("POST", "/v1/dev/runtime/orgs/" + team.id + "/sessions", { token: alice.token, body: { instructions: "Coordinate." } }), "start nerd");
  for (let i = 0; i < 40 && d1("select state from runtime_sessions where id = '" + id + "'")[0].state === "creating"; i++) await sleep(250);
  d1("update runtime_sessions set state = 'idle', mode = 'nerd' where id = '" + id + "'");
  const crew = async (tool, args = {}) => await rpc(id, "crew", { tool, args });
  const text = (r) => JSON.stringify(r.body);

  // No Mac connected yet: the dork is told so, in words it can pass on.
  const first = await crew("build_list");
  assert.equal(first.status, 200, text(first));
  const none = first.body.result;
  assert.equal(none.local, false, JSON.stringify(none));
  const noLocal = await crew("dork_create", { target: "local", title: "Set up nsc", message: "Install nsc." });
  assert.equal(noLocal.status, 412, text(noLocal));
  assert.match(noLocal.body.error.message, /desktop app is not connected/);
  const noConnect = await crew("connect", { provider: "namespace" });
  assert.equal(noConnect.status, 412, text(noConnect));
  log("PASS no Mac connected: build_list local=false; dork_create local and connect are refused with a line to pass on");

  // --- a real Dorks server as alice's Mac, paired through its own flow; its nsc is a stand-in
  const nsc = join(macHome, ".ns", "bin", "nsc");
  mkdirSync(dirname(nsc), { recursive: true });
  writeFileSync(
    nsc,
    '#!/bin/sh\necho "$@" >> "' +
      join(macHome, "nsc-calls.log") +
      '"\ncase "$1 $2" in\n  "auth check-login") exit 1 ;;\n  "login ") touch "' +
      join(macHome, "logged-in") +
      '"; echo "Opened the browser" ;;\n  "token create") printf \'{\\n  "bearer_token": "%s"\\n}\\n\' "' +
      TOKEN +
      '" ;;\nesac\n',
    { mode: 0o755 },
  );
  mac = spawn("bun", ["run", join(DORKS, "apps/server/src/main.ts")], {
    cwd: DORKS,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DORKS_|BOAT_|CLAUDE|GH_TOKEN|GITHUB)/.test(k))),
      HOME: macHome,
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

  // --- device presence reaches the dork, and a local worker starts on the Mac
  const some = (await crew("build_list")).body.result;
  assert.equal(some.local, true, JSON.stringify(some));
  const settings = await ok(cloud("GET", "/v1/orgs/" + team.id + "/api/settings", { token: alice.token }), "settings");
  assert.equal(settings.local.available, true);
  assert.equal(settings.namespaceKey, false);
  const started = await crew("dork_create", { target: "local", title: "Set up nsc on the Mac", message: "On this Mac: install nsc if missing, then run nsc login." });
  assert.equal(started.status, 200, text(started));
  const w = d1("select id, location, mac_id, mode from runtime_sessions where parent_id = '" + id + "'")[0];
  assert.equal(w.location, "local", JSON.stringify(w));
  assert.ok(w.mac_id, "the worker records the Mac it runs on");
  assert.equal(w.mode, "chat", "no repository needed");
  log("PASS Mac connected: build_list local=true; dork_create target local started worker " + w.id + " on the Mac (location " + w.location + ", mac " + w.mac_id.slice(0, 8) + ", no repo)");

  // --- a Mac whose Dorks app is from before connect flows: its relay refuses the path, and the dork is told which version it needs
  if (process.env.OLD_MAC) {
    const old = await crew("connect", { provider: "namespace", region: "eu" });
    assert.equal(old.status, 412, text(old));
    assert.match(old.body.error.message, /older than Dorks \d+\.\d+\.\d+/);
    assert.match(old.body.error.message, /update Dorks on their Mac/);
    assert.doesNotMatch(old.body.error.message, /Not available from here/);
    const page = await cloud("POST", "/v1/orgs/" + team.id + "/api/connect/namespace", { token: alice.token, body: {} });
    assert.equal(page.status, 412, JSON.stringify(page.body));
    assert.equal(page.body.error.message, old.body.error.message);
    log("PASS old Mac app: connect is refused (412) with: " + old.body.error.message);
    console.log("\nconnect e2e (old Mac app): all passed");
    return;
  }

  // --- the Namespace connect flow, on the Mac, into Settings
  const flow = (await crew("connect", { provider: "namespace" })).body.result;
  assert.equal(flow.tool, "connect");
  assert.ok(/^[0-9a-f-]{36}$/.test(flow.id), JSON.stringify(flow));
  let done = flow;
  for (let i = 0; i < 60 && done.status !== "done" && done.status !== "failed"; i++) {
    await sleep(500);
    done = (await crew("connect", { flowId: flow.id })).body.result;
  }
  assert.equal(done.status, "done", JSON.stringify(done));
  assert.ok(!JSON.stringify([flow, done]).includes(TOKEN), "the token never appears in a coordinator's result");
  const calls = readFileSync(join(macHome, "nsc-calls.log"), "utf8");
  assert.match(calls, /^auth check-login/m);
  assert.match(calls, /^login$/m);
  const create = calls.split("\n").find((l) => l.startsWith("token create"));
  assert.match(create, /--name dorks-mac-workers-\d+/);
  assert.match(create, /--output token/);
  assert.match(create, /"resource_type":"instance"/);
  assert.match(create, /"actions":\["create","get","list","destroy","refresh","exec","dial_host","ssh","wait"\]/);
  const after = await ok(cloud("GET", "/v1/orgs/" + team.id + "/api/settings", { token: alice.token }), "settings after");
  assert.equal(after.namespaceKey, true);
  assert.equal(after.mac.available, true);
  log("PASS connect namespace: nsc login + token create (" + create.slice(0, 70) + "…) ran on the Mac; Settings now has the token (namespaceKey true); steps: " + done.step);

  // --- the same flow through the Connections page's route
  const viaPage = await ok(cloud("POST", "/v1/orgs/" + team.id + "/api/connect/runcloud", { token: alice.token, body: {} }), "connect from the page");
  assert.equal(viaPage.provider, "runcloud");
  assert.ok(["running", "waiting", "failed"].includes(viaPage.status));
  const bad = await cloud("POST", "/v1/orgs/" + team.id + "/api/connect/aws", { token: alice.token, body: {} });
  assert.equal(bad.status, 400);
  log("PASS the Connections route starts a flow (" + viaPage.provider + ": " + viaPage.status + ") and refuses an unknown provider");
  console.log("\nconnect e2e: all passed");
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
    rmSync(macHome, { recursive: true, force: true });
  });
