// Times a chat message hop by hop, from the send to the agent's first words: the real client (packages/client: the optimistic row,
// the POST, the session's s2 stream) against this Worker (wrangler dev --local, started here) on REAL s2 (the dev basin), the REAL
// bridge (infra/bridge/dist/cli.mjs: build it first) and REAL Claude (haiku), with a fake Boat for the box (scripts/fake-boat.mjs),
// so a sleeping session can be woken without a sandbox. Prints p50/p95 per hop, in ms, for messages to an awake session and to a
// sleeping one. About a cent a run.
//
//   bubble      send() -> the thread shows the message (the optimistic row is published)
//   post        send() -> the POST leaves
//   accepted    POST -> its answer: the server has the message (one check). Server-Timing splits it (accepted.*)
//   echo        answer -> the bridge's echo of the message is on the session's stream (read here by a second, raw reader)
//   handed      echo on the raw reader -> the client's own reader hands it to the transcript (two connections: it can be negative)
//   confirmed   handed to the transcript -> the thread shows it read (two checks): what the client adds
//   read        send() -> the thread shows it read
//   bridge      the command lands on the commands stream -> its echo lands on the events stream (s2's own clock): the bridge
//               reading it, writing it to the agent and appending the echo
//   working     send() -> the worker's row says working (the org feed's invalidation, then the row read again)
//   firstEvent  send() -> the first event of the agent's turn in the thread
//   firstToken  send() -> the agent's first words in the thread
//
//   PATH=../../node_modules/.bin:$PATH doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BRIDGE_CLI=../../infra/bridge/dist/cli.mjs RUNS=12 ASLEEP=3 node scripts/send-latency-bench.mjs'
//
// D1_MS=100 makes every D1 round trip of the Worker cost that much more, as in production (see D1_MS below). OUT=<file> also writes
// the samples as JSON. Never prints a secret.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { StreamReader } from "@dorks/shared/s2Reader";
import { S2 } from "@dorks/shared/s2";
import { createClient } from "../../../packages/client/src/index.ts";
import { fakeBoat } from "./fake-boat.mjs";

const { S2_ADMIN_TOKEN, S2_BASIN, CLAUDE_CODE_OAUTH_TOKEN, BRIDGE_CLI } = process.env;
for (const [k, v] of Object.entries({ S2_ADMIN_TOKEN, S2_BASIN, CLAUDE_CODE_OAUTH_TOKEN, BRIDGE_CLI })) if (!v) throw new Error(k + " is required");
const RUNS = Number(process.env.RUNS ?? 12);
const ASLEEP = Number(process.env.ASLEEP ?? 3);
// What each D1 round trip costs, in ms (the Worker's DEV_D1_LATENCY_MS, src/devD1.ts): local D1 answers in ~1 ms, production's
// takes about 100 when the Worker runs far from it. 0: as fast as local D1 is.
const D1_MS = Number(process.env.D1_MS ?? 0);
const PORT = Number(process.env.E2E_PORT ?? 8796);
const BOAT_PORT = Number(process.env.E2E_BOAT_PORT ?? 8795);
const BASE = "http://localhost:" + PORT;
const BOAT_API = "http://127.0.0.1:" + BOAT_PORT + "/api/v1";
const ENV_FILE = ".dev.vars.send-bench";
const STATE = ".wrangler/send-bench-" + randomBytes(4).toString("hex");
const BRIDGE_SECRET_KEY = randomBytes(32).toString("base64");
const S2_KEK = randomBytes(32).toString("base64");
const t0 = Date.now();
const log = (m) => console.log("[" + ((Date.now() - t0) / 1000).toFixed(1).padStart(6) + " s] " + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();

const HEADERS = { "expo-origin": "dorks://" };
async function call(method, path, { token, body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...HEADERS },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const ok = async (p, what) => {
  const r = await p;
  assert.ok(r.status >= 200 && r.status < 300, what + ": " + r.status + " " + JSON.stringify(r.body));
  return r.body;
};
const waitFor = async (what, fn, ms = 120_000, every = 100) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(every)) {
    const v = await fn();
    if (v) return v;
  }
  throw new Error("timed out waiting for " + what);
};
const secretOf = (id) =>
  createHmac("sha256", BRIDGE_SECRET_KEY)
    .update("bridge|" + id)
    .digest("hex");

const admin = new S2({ token: S2_ADMIN_TOKEN, basin: S2_BASIN });
let wrangler, workerTokenId, teamId, alice, boat;
const bridges = [];
const bridgeLogs = [];
const home = mkdtempSync(join(tmpdir(), "send-bench-home-"));
const bstate = mkdtempSync(join(tmpdir(), "send-bench-state-"));

function startBridge(id) {
  const child = spawn(process.execPath, [resolve(BRIDGE_CLI)], {
    env: {
      PATH: process.env.PATH,
      HOME: home,
      DORK_ID: id,
      BRIDGE_SECRET: secretOf(id),
      DORKS_TRANSPORT: "s2",
      DORKS_WORKER_URL: BASE,
      DORKS_STATE_DIR: bstate,
      DORKS_SOCK_DIR: bstate,
      DORKS_WORKDIR: join(home, "work"),
      DORKS_CLAUDE_ARGS: "--model haiku",
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  child.stdout.on("data", (d) => bridgeLogs.push(String(d)));
  child.stderr.on("data", (d) => bridgeLogs.push(String(d)));
  bridges.push(child);
  return child;
}
const stopBridge = (child) => {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    /* gone already */
  }
};

/** Nearest-rank percentile of the samples that have a value. */
function pct(values, p) {
  const v = values.filter((x) => typeof x === "number" && Number.isFinite(x)).sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.ceil((p / 100) * v.length) - 1)] : null;
}
function table(title, samples) {
  const hops = [...new Set(samples.flatMap((s) => Object.keys(s)))];
  const fmt = (n) => (n === null ? "-" : String(Math.round(n))).padStart(7);
  console.log("\n" + title + " (" + samples.length + " sends, ms)");
  console.log("hop".padEnd(22) + "    p50    p95    max");
  for (const h of hops) {
    const vs = samples.map((s) => s[h]);
    console.log(h.padEnd(22) + fmt(pct(vs, 50)) + fmt(pct(vs, 95)) + fmt(pct(vs, 100)));
  }
}

async function main() {
  workerTokenId = "bench-worker-" + randomBytes(4).toString("hex");
  const workerToken = await admin.issueToken(
    workerTokenId,
    {
      basins: { exact: S2_BASIN },
      streams: { prefix: "orgs/" },
      access_tokens: { prefix: "rt/" },
      ops: [
        "issue-access-token",
        "revoke-access-token",
        "list-access-tokens",
        "list-streams",
        "create-stream",
        "delete-stream",
        "get-stream-config",
        "reconfigure-stream",
        "append",
        "read",
        "check-tail",
        "fence",
        "trim",
      ],
    },
    new Date(Date.now() + 3 * 3600_000),
  );
  const vars = readFileSync(".dev.vars.example", "utf8")
    .replace(/^BETTER_AUTH_SECRET=.*$/m, "BETTER_AUTH_SECRET=" + randomBytes(32).toString("base64"))
    .replace(/^BETTER_AUTH_URL=.*$/m, "BETTER_AUTH_URL=" + BASE)
    .replace(/^DEV_PLAN=.*$/m, "DEV_PLAN=teams")
    .replace(/^(BOAT_|S2_|ORG_SECRETS_KEK|BRIDGE_SECRET_KEY|RUNTIME_SLEEP_MS).*$/gm, "");
  writeFileSync(
    ENV_FILE,
    vars +
      "\nORG_SECRETS_KEK=" +
      randomBytes(32).toString("base64") +
      "\nBRIDGE_SECRET_KEY=" +
      BRIDGE_SECRET_KEY +
      "\nRUNTIME_SLEEP_MS=3600000\nS2_ACCESS_TOKEN=" +
      workerToken +
      "\nS2_BASIN=" +
      S2_BASIN +
      "\nS2_ENCRYPTION_KEK=" +
      S2_KEK +
      "\nDEV_SESSION_BOAT_URL=" +
      BOAT_API +
      (D1_MS > 0 ? "\nDEV_D1_LATENCY_MS=" + D1_MS : "") +
      "\n",
    { mode: 0o600 },
  );
  if (
    await fetch(BASE + "/").then(
      () => true,
      () => false,
    )
  )
    throw new Error("port " + PORT + " is in use");
  execFileSync("wrangler", ["d1", "migrations", "apply", "dorks-cloud", "--local", "--persist-to", STATE], { stdio: "ignore" });
  wrangler = spawn("wrangler", ["dev", "--local", "--port", String(PORT), "--persist-to", STATE, "--env-file", ENV_FILE], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BOAT_|S2_|CLAUDE|GITHUB)/.test(k))), WRANGLER_SEND_METRICS: "false" },
  });
  globalThis.wlog = "";
  wrangler.stdout.on("data", (d) => (globalThis.wlog += d));
  wrangler.stderr.on("data", (d) => (globalThis.wlog += d));
  await waitFor(
    "wrangler dev",
    () =>
      fetch(BASE + "/").then(
        (r) => r.ok,
        () => false,
      ),
    60_000,
    500,
  );
  log("wrangler dev up on " + BASE + " (real s2 " + S2_BASIN + ", fake Boat, real bridge, real Claude" + (D1_MS > 0 ? ", D1 round trips +" + D1_MS + " ms" : "") + ")");

  const email = "bench-" + randomBytes(4).toString("hex") + "@e2e.test";
  const signUp = await fetch(BASE + "/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", ...HEADERS },
    body: JSON.stringify({ email, password: "e2e-password-123", name: "Bench" }),
  });
  assert.equal(signUp.status, 200, await signUp.clone().text());
  alice = { token: signUp.headers.get("set-auth-token") };
  const team = await ok(call("POST", "/api/auth/organization/create", { token: alice.token, body: { name: "Send Bench", slug: "send-bench-" + randomBytes(4).toString("hex") } }), "team");
  teamId = team.id;
  for (const [name, value] of Object.entries({ BOAT_API_KEY: "boat_fake_local", BOAT_SNAPSHOT: "fake-snapshot", CLAUDE_CODE_OAUTH_TOKEN }))
    await ok(call("PUT", "/v1/orgs/" + teamId + "/runtime/secrets/" + name, { token: alice.token, body: { value } }), "secret " + name);

  const { id } = await ok(call("POST", "/v1/dev/runtime/orgs/" + teamId + "/sessions", { token: alice.token, body: { instructions: "Reply with exactly one word: pong" } }), "start");
  const row = async () => (await ok(call("GET", "/v1/dev/runtime/orgs/" + teamId + "/sessions/" + id, { token: alice.token }), "session")).session;
  await waitFor("the box", async () => (await row()).box_id, 60_000, 250);
  let bridge = startBridge(id);

  // --- the real client, as the app builds it for a cloud workspace (apps/web lib/place.ts), with a fetch that notes the POST ---
  const posts = new Map(); // cid -> {start, end, timing}
  const timedFetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    const headers = { ...Object.fromEntries(new Headers(init.headers ?? {})), ...HEADERS };
    if (init.method !== "POST" || !new URL(url).pathname.endsWith("/messages")) return fetch(input, { ...init, headers });
    const cid = JSON.parse(String(init.body)).cid;
    const p = { start: now() };
    posts.set(cid, p);
    const res = await fetch(input, { ...init, headers });
    p.end = now();
    p.status = res.status;
    p.timing = Object.fromEntries(
      (res.headers.get("server-timing") ?? "").split(",").flatMap((s) => {
        const m = /^\s*([\w.-]+);dur=([\d.]+)/.exec(s);
        return m ? [[m[1], Number(m[2])]] : [];
      }),
    );
    return res;
  };
  const client = createClient({
    baseUrl: BASE + "/v1/orgs/" + teamId,
    token: alice.token,
    cloud: { realtimeUrl: BASE + "/v1/realtime/orgs/" + teamId },
    fetch: timedFetch,
    pageSize: 160,
    olderPageSize: 400,
  });
  const stopClient = client.start();
  const feed = client.events(id);
  const dork = client.dork(id);
  // When the client's own reader hands each echo to the transcript.
  const handed = new Map(); // cid -> at
  const ingest = feed.ingest.bind(feed);
  feed.ingest = (events) => {
    for (const e of events) if (e.type === "user_message" && e.cid && !handed.has(e.cid)) handed.set(e.cid, now());
    ingest(events);
  };
  let onFeed = () => {};
  let onDork = () => {};
  const unFeed = feed.subscribe(() => onFeed());
  const unDork = dork.subscribe(() => onDork());

  // --- a second, raw reader of the same stream: when each echo is on the wire, and its s2 timestamp ---
  const stop = new AbortController();
  const echoes = new Map(); // cid -> {at, ts}
  const reader = new StreamReader({ grant: () => ok(call("POST", "/v1/realtime/orgs/" + teamId + "/sessions/" + id + "/read-token", { token: alice.token }), "read token") });
  const readDone = (async () => {
    for await (const item of reader.items(stop.signal)) if (item.kind === "command" && !echoes.has(item.cid)) echoes.set(item.cid, { at: now(), ts: item.timestamp });
  })().catch(() => {});

  const blocks = () => feed.getSnapshot().view.blocks;
  const idle = () => waitFor("idle", async () => (await row()).state === "idle" && !blocks().some((b) => b.kind === "assistant" && b.streaming), 180_000, 200);
  await waitFor("the first answer", () => blocks().some((b) => b.kind === "assistant" && /pong/i.test(b.text)), 240_000, 250);
  await idle();
  log("the session is up: the first message was answered");

  /** One send, timed. wake: called once the server has the message, to bring the bridge back (a sleeping session). */
  async function send(n, wake) {
    const marker = "bench-" + n + "-" + randomBytes(3).toString("hex");
    const text = "Reply with exactly this and nothing else: " + marker;
    const at = {};
    const mine = () => blocks().findIndex((b) => b.kind === "user" && b.text === text);
    onFeed = () => {
      const all = blocks();
      const i = mine();
      if (i < 0) return;
      at.bubble ??= now();
      const b = all[i];
      // One check: the client shows the server has it (a client without delivery states has no such moment).
      if (b.delivery === "sent" || b.delivery === "read") at.sent ??= now();
      if (!b.id.startsWith("pending-")) at.confirmed ??= now();
      const after = all.slice(i + 1).filter((x) => x.kind !== "user");
      if (after.length) at.firstEvent ??= now();
      if (after.some((x) => x.kind === "assistant" && x.text.trim())) at.firstToken ??= now();
      if (after.some((x) => x.kind === "assistant" && x.text.includes(marker) && !x.streaming)) at.answered ??= now();
    };
    onDork = () => {
      const s = dork.getSnapshot().data?.state;
      if (at.start !== undefined && (s === "working" || s === "waking")) at.working ??= now();
    };
    const before = new Set(posts.keys());
    at.start = now();
    const sent = feed.send(text);
    onFeed();
    await sent;
    const cid = [...posts.keys()].find((c) => !before.has(c));
    const post = posts.get(cid);
    if (wake) await wake();
    await waitFor("the answer to send " + n, () => at.answered, 240_000, 50);
    await waitFor("the echo of send " + n, () => echoes.get(cid), 10_000, 20);
    await idle();
    const echo = echoes.get(cid);
    return {
      cid,
      echoTs: echo.ts,
      sample: {
        bubble: at.bubble - at.start,
        post: post.start - at.start,
        accepted: post.end - post.start,
        ...Object.fromEntries(Object.entries(post.timing).map(([k, v]) => ["accepted." + k, v])),
        ...(at.sent ? { sentShown: at.sent - at.start } : {}),
        echo: echo.at - post.end,
        handed: handed.has(cid) ? handed.get(cid) - echo.at : null,
        confirmed: at.confirmed - (handed.get(cid) ?? echo.at),
        read: at.confirmed - at.start,
        working: at.working === undefined ? null : at.working - at.start,
        firstEvent: at.firstEvent - at.start,
        firstToken: at.firstToken - at.start,
      },
    };
  }

  const awake = [];
  for (let n = 1; n <= RUNS; n++) {
    awake.push(await send(n));
    log(
      "awake " +
        n +
        "/" +
        RUNS +
        ": accepted " +
        Math.round(awake.at(-1).sample.accepted) +
        " ms, read " +
        Math.round(awake.at(-1).sample.read) +
        " ms, first token " +
        Math.round(awake.at(-1).sample.firstToken) +
        " ms",
    );
    await sleep(300);
  }

  const asleep = [];
  for (let n = 1; n <= ASLEEP; n++) {
    await ok(call("POST", "/v1/dev/runtime/orgs/" + teamId + "/sessions/" + id + "/input", { token: alice.token, body: { t: "sleep_due" } }), "sleep");
    await waitFor("sleeping", async () => (await row()).state === "sleeping", 60_000, 250);
    stopBridge(bridge); // the box is paused: its bridge is frozen with it
    await sleep(500);
    asleep.push(
      await send("z" + n, async () => {
        // The message is accepted; the resume job wakes the (fake) box, and the box's bridge starts again.
        await waitFor("waking", async () => ["waking", "working"].includes((await row()).state), 30_000, 50);
        bridge = startBridge(id);
      }),
    );
    log("asleep " + n + "/" + ASLEEP + ": accepted " + Math.round(asleep.at(-1).sample.accepted) + " ms, read " + Math.round(asleep.at(-1).sample.read) + " ms");
  }

  // --- the bridge hop on s2's clock: each command's arrival on the commands stream against its echo's on the events stream ---
  // The session's stream key, as the Worker derives it (src/realtime sessionKey): HKDF-SHA256 over the KEK, bound to the prefix.
  const prefix = "orgs/" + teamId + "/sessions/" + id + "/";
  const ikm = await crypto.subtle.importKey("raw", new TextEncoder().encode(S2_KEK), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("dorks-realtime-v1"), info: new TextEncoder().encode(prefix) }, ikm, 256);
  const { records } = await admin.withKey(Buffer.from(bits).toString("base64")).read(prefix + "commands", { seqNum: 0 }, { count: 1000 });
  const arrived = new Map();
  for (const r of records) {
    const cid = r.headers?.find(([k]) => k === "id")?.[1];
    if (cid && !arrived.has(cid)) arrived.set(cid, r.timestamp);
  }
  for (const s of awake) if (arrived.has(s.cid)) s.sample.bridge = s.echoTs - arrived.get(s.cid);

  table(
    "Awake session",
    awake.map((s) => s.sample),
  );
  if (asleep.length)
    table(
      "Sleeping session (the bridge starts again after the message is accepted)",
      asleep.map((s) => s.sample),
    );
  if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify({ at: new Date().toISOString(), awake: awake.map((s) => s.sample), asleep: asleep.map((s) => s.sample) }, null, 2));

  stop.abort();
  unFeed();
  unDork();
  stopClient();
  await readDone;
}

let failed = false;
boat = await fakeBoat(BOAT_PORT);
try {
  await main();
} catch (e) {
  failed = true;
  console.error("FAIL", e);
  console.error(
    String(globalThis.wlog ?? "")
      .split("\n")
      .filter((l) => !/Environment Variable/.test(l))
      .slice(-30)
      .join("\n"),
  );
  console.error(bridgeLogs.join("").split("\n").slice(-30).join("\n"));
} finally {
  try {
    for (const b of bridges) stopBridge(b);
    if (teamId && alice) await call("POST", "/api/auth/organization/delete", { token: alice.token, body: { organizationId: teamId } }).catch(() => {});
    if (workerTokenId) await admin.revokeToken(workerTokenId).catch(() => {});
  } finally {
    wrangler?.kill();
    boat?.close();
    rmSync(ENV_FILE, { force: true });
    rmSync(STATE, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    rmSync(bstate, { recursive: true, force: true });
  }
  process.exit(failed ? 1 : 0);
}
