// Times a local session's start end to end (docs/local-dorks.md): the real Worker (wrangler dev --local) on real s2, a real
// companion paired through its relay, the bridge it starts (infra/bridge/dist/cli.mjs: build it first) and real Claude (haiku).
// Prints one line per run, ms from the create request: created (POST /dorks answered), spawned (the box's bridge.log exists),
// connected, claudeChecked (configure done), agentStart, firstEvent, firstText (the agent's first words), turnDone. About a cent a run.
//
//   PATH=../../node_modules/.bin:$PATH doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- \
//     sh -c 'RUNS=5 node scripts/local-session-bench.mjs'
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const { S2_ACCESS_TOKEN, S2_BASIN, CLAUDE_CODE_OAUTH_TOKEN } = process.env;
for (const [k, v] of Object.entries({ S2_ACCESS_TOKEN, S2_BASIN, CLAUDE_CODE_OAUTH_TOKEN })) if (!v) throw new Error(k + " is required");
const RUNS = Number(process.env.RUNS ?? 3);
const PORT = Number(process.env.E2E_PORT ?? 8797);
const BASE = "http://localhost:" + PORT;
const DORKS = resolve("../..");
const ENV_FILE = ".dev.vars.local-bench";
const STATE = ".wrangler/local-bench-" + randomBytes(4).toString("hex");
const MAC_TOKEN = "bench-owner-" + randomBytes(8).toString("hex");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(base, method, path, { token, body } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), "expo-origin": "dorks://" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, body: json };
}
const cloud = (m, p, o) => call(BASE, m, p, o);
const ok = async (p, what) => {
  const r = await p;
  assert.ok(r.status >= 200 && r.status < 300, what + ": " + r.status + " " + JSON.stringify(r.body));
  return r.body;
};

let wrangler, mac;
const macDir = mkdtempSync(join(tmpdir(), "local-bench-mac-"));
async function main() {
  const vars = readFileSync(".dev.vars.example", "utf8")
    .replace(/^BETTER_AUTH_SECRET=.*$/m, "BETTER_AUTH_SECRET=" + randomBytes(32).toString("base64"))
    .replace(/^BETTER_AUTH_URL=.*$/m, "BETTER_AUTH_URL=" + BASE)
    .replace(/^DEV_PLAN=.*$/m, "DEV_PLAN=teams")
    .replace(/^(BOAT_|S2_|ORG_SECRETS_KEK|BRIDGE_SECRET_KEY|RUNTIME_SLEEP_MS|GITHUB_).*$/gm, "");
  writeFileSync(
    ENV_FILE,
    vars +
      "\nORG_SECRETS_KEK=" +
      randomBytes(32).toString("base64") +
      "\nBRIDGE_SECRET_KEY=" +
      randomBytes(32).toString("base64") +
      "\nRUNTIME_SLEEP_MS=3600000\nS2_ACCESS_TOKEN=" +
      S2_ACCESS_TOKEN +
      "\nS2_BASIN=" +
      S2_BASIN +
      "\nS2_ENCRYPTION_KEK=" +
      randomBytes(32).toString("base64") +
      "\n",
    { mode: 0o600 },
  );
  execFileSync("wrangler", ["d1", "migrations", "apply", "dorks-cloud", "--local", "--persist-to", STATE], { stdio: "ignore" });
  wrangler = spawn("wrangler", ["dev", "--local", "--port", String(PORT), "--persist-to", STATE, "--env-file", ENV_FILE], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BOAT_|S2_|CLAUDE|GITHUB|DOPPLER)/.test(k))), WRANGLER_SEND_METRICS: "false" },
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
    if (i > 300) throw new Error("wrangler dev did not start");
    await sleep(200);
  }

  const email = "bench-" + randomBytes(4).toString("hex") + "@e2e.test";
  const su = await fetch(BASE + "/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", "expo-origin": "dorks://" },
    body: JSON.stringify({ email, password: "e2e-password-123", name: "bench" }),
  });
  assert.equal(su.status, 200, await su.clone().text());
  const alice = { token: su.headers.get("set-auth-token") };
  const team = await ok(cloud("POST", "/api/auth/organization/create", { token: alice.token, body: { name: "Bench", slug: "bench-" + randomBytes(4).toString("hex") } }), "team");
  await ok(cloud("PUT", "/v1/orgs/" + team.id + "/runtime/secrets/CLAUDE_CODE_OAUTH_TOKEN", { token: alice.token, body: { value: CLAUDE_CODE_OAUTH_TOKEN } }), "claude secret");
  // A realistic org: a handful of shared variables
  for (let i = 0; i < 8; i++) await ok(cloud("PUT", "/v1/orgs/" + team.id + "/runtime/secrets/BENCH_VAR_" + i, { token: alice.token, body: { value: "v" + i } }), "var");

  mac = spawn("bun", ["run", join(DORKS, "apps/server/src/main.ts")], {
    cwd: DORKS,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DORKS_|BOAT_|CLAUDE|GH_TOKEN|GITHUB|S2_|DOPPLER)/.test(k))),
      DORKS_DATA_DIR: macDir,
      DORKS_UI_PORT: "0",
      DORKS_OWNER_TOKEN: MAC_TOKEN,
      DORKS_CLOUD_URL: BASE,
    },
  });
  let macOut = "";
  const macUrl = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("companion did not start:\n" + macOut)), 60_000);
    mac.stdout.on("data", (d) => {
      macOut += d;
      for (const l of macOut.split("\n")) {
        try {
          const j = JSON.parse(l);
          if (j.ready && j.ui) {
            clearTimeout(t);
            return res(new URL(j.ui).origin);
          }
        } catch {}
      }
    });
    mac.stderr.on("data", (d) => (macOut += d));
  });
  globalThis.macOut = () => macOut;
  const onMac = (m, p, b) => call(macUrl, m, p, { token: MAC_TOKEN, body: b });
  const signIn = await ok(onMac("POST", "/api/cloud/sign-in"), "sign-in");
  const state = new URL(signIn.url).searchParams.get("state");
  const { code } = await ok(cloud("POST", "/v1/app-handoff", { token: alice.token, body: { state } }), "handoff");
  await ok(onMac("POST", "/api/cloud/sign-in/finish", { code, state }), "finish");
  for (let i = 0; ; i++) {
    const macs = await ok(cloud("GET", "/v1/macs", { token: alice.token }), "macs");
    if (macs.some((m) => m.online)) break;
    if (i > 60) throw new Error("Mac never online");
    await sleep(500);
  }
  console.error("companion paired at " + macUrl);

  const org = "/v1/orgs/" + team.id + "/api";
  const rows = [];
  for (let run = 0; run < RUNS; run++) {
    const marks = {};
    const t0 = performance.now();
    const at = () => Math.round(performance.now() - t0);
    const res = await ok(cloud("POST", org + "/dorks", { token: alice.token, body: { message: "Reply with only the word: pong", location: "local", model: "haiku", mode: "chat" } }), "create");
    marks.created = at();
    const id = res.id;
    const blog = join(macDir, "local", "sessions", id, "bridge.log");
    let seenLog = "";
    for (const end = Date.now() + 90_000; Date.now() < end; await sleep(25)) {
      if (!marks.spawned && existsSync(blog)) marks.spawned = at();
      if (existsSync(blog)) {
        const l = readFileSync(blog, "utf8");
        if (l !== seenLog) {
          for (const [k, re] of [
            ["connected", /connected, numbering/],
            ["claudeChecked", /claude: /],
            ["agentStart", /agent started/],
          ])
            if (!marks[k] && re.test(l)) marks[k] = at();
          for (const line of l.slice(seenLog.length).split("\n").filter(Boolean)) (marks.log ??= []).push(at() + " " + line.slice(0, 160));
          seenLog = l;
        }
      }
      const ev = await call(BASE, "GET", org + "/dorks/" + id + "/events?limit=200", { token: alice.token });
      const events = ev.body?.events ?? [];
      if (!marks.firstEvent && events.length) marks.firstEvent = at();
      if (!marks.firstAgent && events.some((e) => e.type === "assistant_delta" || e.type === "assistant_message" || e.type === "status")) marks.firstAgent = at();
      if (!marks.firstText && events.some((e) => e.type === "assistant_delta" || e.type === "assistant_message")) {
        marks.firstText = at();
      }
      if (events.some((e) => e.type === "turn_complete")) {
        marks.turnDone = at();
        marks.events = events.map((e) => Math.round(e.ts - (Date.now() - performance.now() + t0)) + " " + e.type + " " + JSON.stringify(e).slice(0, 140));
        break;
      }
    }
    {
      const { log: _l, events: _e, ...short } = marks;
      rows.push({ run, ...short });
    }
    const { log: _l, events: _e, ...short } = marks;
    console.error(JSON.stringify({ run, ...short }));
    if (run === RUNS - 1) console.error([...(marks.log ?? []), "--- events", ...(marks.events ?? [])].join("\n"));
    await call(BASE, "DELETE", org + "/dorks/" + id, { token: alice.token });
  }
  console.log(JSON.stringify(rows));
}
main()
  .catch((e) => {
    console.error(e);
    if (globalThis.wlog) console.error("--- wrangler ---\n" + globalThis.wlog.slice(-3000));
    if (globalThis.macOut) console.error("--- mac ---\n" + globalThis.macOut().slice(-3000));
    process.exitCode = 1;
  })
  .finally(() => {
    wrangler?.kill();
    mac?.kill();
    rmSync(ENV_FILE, { force: true });
    rmSync(STATE, { recursive: true, force: true });
    rmSync(macDir, { recursive: true, force: true });
  });
