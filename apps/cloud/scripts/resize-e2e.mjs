// Grow on demand end to end (src/runtime/resize.ts, handlemotion/dorks docs/resize.md) with the REAL Worker (wrangler dev --local,
// started here), REAL Boat, REAL s2, the REAL bridge and REAL Claude (haiku): a session on a `small` build is in the middle of a
// turn when the bridge asks for a bigger machine. The Worker marks it resizing, the bridge checkpoints, Boat stops the sandbox and
// resumes it on `default`; a new bridge finds the checkpoint, resumes the agent's session and carries the turn on, then takes the
// message that was sent meanwhile. The worker then sleeps and wakes on the build's size again. Prints how long each part took.
//
// The bridge runs here, not in the sandbox (as in bridge-e2e.mjs: the sandbox cannot reach a Worker on localhost), so the machine
// dying is played by a kill -9 of the bridge's process group the moment Boat reports the sandbox stopping. Everything else is real.
// About two cents of Boat time. Never prints a secret.
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BRIDGE_CLI=../../infra/bridge/dist/cli.mjs node scripts/resize-e2e.mjs'
//   (BOAT_SNAPSHOT=<name> for the team's own base snapshot; unset: Dorks' published one)
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { StreamReader } from "@dorks/shared/s2Reader";
import { S2 } from "@dorks/shared/s2";

const BOAT_API = "https://boat.dev/api/v1";
const { S2_ADMIN_TOKEN, S2_BASIN, BOAT_API_KEY, BOAT_ORG = "", BOAT_SNAPSHOT, CLAUDE_CODE_OAUTH_TOKEN, BRIDGE_CLI } = process.env;
for (const [k, v] of Object.entries({ S2_ADMIN_TOKEN, S2_BASIN, BOAT_API_KEY, CLAUDE_CODE_OAUTH_TOKEN, BRIDGE_CLI })) if (!v) throw new Error(`${k} is required`);
const PORT = Number(process.env.E2E_PORT ?? 8796);
const BASE = `http://localhost:${PORT}`;
const ENV_FILE = ".dev.vars.resize-e2e";
const STATE = `.wrangler/resize-e2e-${randomBytes(4).toString("hex")}`;
const BRIDGE_SECRET_KEY = randomBytes(32).toString("base64");
const t0 = Date.now();
const secs = (ms) => Math.round(ms / 100) / 10;
const log = (m) =>
  console.log(
    `[${secs(Date.now() - t0)
      .toFixed(1)
      .padStart(6)} s] ${m}`,
  );
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, detail) => (results.push({ name, ...detail }), log(`PASS ${name} ${JSON.stringify(detail)}`));

async function call(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), "expo-origin": "dorks://", ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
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
const waitFor = async (what, fn, ms = 120_000, every = 500) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(every)) {
    const v = await fn();
    if (v) return v;
  }
  throw new Error(`timed out waiting for ${what}`);
};

// The bridge's credentials and its HTTP proof, as the create job hands them to the box (bridge-e2e.mjs).
const hmac = (key, msg) => createHmac("sha256", key).update(msg).digest("hex");
const secretOf = (id) => hmac(BRIDGE_SECRET_KEY, `bridge|${id}`);
const bridgeCall = (id, op, body) => {
  const text = JSON.stringify(body ?? {});
  const path = `/v1/bridge/${id}/${op}`;
  const ts = Date.now();
  const proof = hmac(secretOf(id), `bridge|${ts}|POST ${path} ${createHash("sha256").update(text).digest("hex")}`);
  return call("POST", path, { body: text, headers: { authorization: `DorksBridge ${ts}.${proof}` } });
};
const boatHeaders = { authorization: `Bearer ${BOAT_API_KEY}`, ...(BOAT_ORG ? { "x-boat-org": BOAT_ORG } : {}) };
/** Boat's own view of the sandbox: what the Worker's word is checked against. */
async function boat(id) {
  const res = await fetch(`${BOAT_API}/sandboxes/${id}`, { headers: boatHeaders });
  if (res.status === 404) return { state: 404 };
  const s = (await res.json()).sandbox ?? {};
  return { state: s.state, type: s.type, memoryGB: s.memoryGB };
}
async function boatCommand(id, command) {
  const res = await fetch(`${BOAT_API}/sandboxes/${id}/commands`, {
    method: "POST",
    headers: { ...boatHeaders, "content-type": "application/json" },
    body: JSON.stringify({ command, timeoutSeconds: 20 }),
  });
  const r = await res.json();
  assert.equal(r.exitCode, 0, `boat command: ${res.status}`);
  return String(r.stdout).trim();
}

const admin = new S2({ token: S2_ADMIN_TOKEN, basin: S2_BASIN });
let wrangler;
let workerTokenId;
let boxId;
let teamId;
let alice;
const bridges = [];
const bridgeLogs = [];
const home = mkdtempSync(join(tmpdir(), "resize-e2e-home-"));
const bstate = mkdtempSync(join(tmpdir(), "resize-e2e-state-"));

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
    detached: true, // its own process group: killing the group is the machine going away, agent and running command included
  });
  const n = bridges.length + 1;
  child.stdout.on("data", (d) => bridgeLogs.push(`[bridge ${n}] ${d}`));
  child.stderr.on("data", (d) => bridgeLogs.push(`[bridge ${n}] ${d}`));
  child.exited = new Promise((r) => child.on("exit", (code, signal) => r({ code, signal })));
  bridges.push(child);
  return child;
}
const killMachine = (child) => {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
  return child.exited;
};

async function main() {
  workerTokenId = `e2e-worker-${randomBytes(4).toString("hex")}`;
  const ops = [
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
  ];
  const workerToken = await admin.issueToken(workerTokenId, { basins: { exact: S2_BASIN }, streams: { prefix: "orgs/" }, access_tokens: { prefix: "rt/" }, ops }, new Date(Date.now() + 3 * 3600_000));
  const vars = readFileSync(".dev.vars.example", "utf8")
    .replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${randomBytes(32).toString("base64")}`)
    .replace(/^BETTER_AUTH_URL=.*$/m, `BETTER_AUTH_URL=${BASE}`)
    .replace(/^DEV_PLAN=.*$/m, "DEV_PLAN=teams")
    .replace(/^(BOAT_|S2_|ORG_SECRETS_KEK|BRIDGE_SECRET_KEY|RUNTIME_SLEEP_MS).*$/gm, "");
  writeFileSync(
    ENV_FILE,
    `${vars}\nORG_SECRETS_KEK=${randomBytes(32).toString("base64")}\nBRIDGE_SECRET_KEY=${BRIDGE_SECRET_KEY}\nRUNTIME_SLEEP_MS=3600000\n` +
      `S2_ACCESS_TOKEN=${workerToken}\nS2_BASIN=${S2_BASIN}\nS2_ENCRYPTION_KEK=${randomBytes(32).toString("base64")}\n`,
    { mode: 0o600 },
  );
  if (
    await fetch(BASE + "/").then(
      () => true,
      () => false,
    )
  )
    throw new Error(`port ${PORT} is in use`);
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
  );
  log(`wrangler dev up on ${BASE} (real s2, real Boat, real Claude)`);
  const workerSaid = (re) =>
    globalThis.wlog
      .split("\n")
      .filter((l) => re.test(l))
      .map((l) => l.replace(/^.*?runtime \w+: /, ""));

  alice = await signUp("alice");
  const team = await ok(call("POST", "/api/auth/organization/create", { token: alice.token, body: { name: "Resize E2E", slug: `resize-${randomBytes(4).toString("hex")}` } }), "team");
  teamId = team.id;
  const secrets = { BOAT_API_KEY, ...(BOAT_SNAPSHOT ? { BOAT_SNAPSHOT } : {}), ...(BOAT_ORG ? { BOAT_ORG } : {}), CLAUDE_CODE_OAUTH_TOKEN };
  for (const [name, value] of Object.entries(secrets)) await ok(call("PUT", `/v1/orgs/${teamId}/runtime/secrets/${name}`, { token: alice.token, body: { value } }), `secret ${name}`);
  const api = `/v1/orgs/${teamId}/api`;

  // --- a build on the small size: Grow on Demand is on by default, up to one size above ---
  const { id: buildId } = await ok(call("POST", `${api}/builds`, { token: alice.token, body: { name: "resize-e2e", machineType: "small" } }), "build");
  const built = await ok(call("GET", `${api}/builds/${buildId}`, { token: alice.token }), "build view");
  const setting = built.build ?? built;
  assert.deepEqual([setting.machineType, setting.growOnDemand, setting.maxMachineType], ["small", true, null], JSON.stringify(setting).slice(0, 300));
  check("a new build: Grow on Demand on, largest size one up", { machineType: setting.machineType, growOnDemand: setting.growOnDemand, maxMachineType: setting.maxMachineType });

  // --- a session on it: a real sandbox on the small size, and a turn that takes a while ---
  // The command prints a word neither it nor the prompt contains (it reads it from a file), so the word can only come from the command
  // having run to its end. A plain `sleep 45 && echo` is refused by Claude Code itself, which made the agent improvise.
  const PROBE = `probe-${randomBytes(4).toString("hex")}`;
  writeFileSync(join(home, "resize-probe"), PROBE);
  const COMMAND = `node -e "setTimeout(() => console.log(require('fs').readFileSync('${join(home, "resize-probe")}', 'utf8')), 45000)"`;
  const instructions = `Use your Bash tool to run exactly this one command and wait for it to finish: ${COMMAND}\nThen reply with the command's output.`;
  const { id } = await ok(call("POST", `/v1/dev/runtime/orgs/${teamId}/sessions`, { token: alice.token, body: { instructions, buildId } }), "start");
  const view = async () => ok(call("GET", `/v1/dev/runtime/orgs/${teamId}/sessions/${id}`, { token: alice.token }), "session");
  const row = async () => (await view()).session;
  const dork = () => ok(call("GET", `${api}/dorks/${id}`, { token: alice.token }), "dork");
  boxId = (
    await waitFor("the box", async () => {
      const v = await view();
      if (v.session.state === "error") throw new Error(`the session failed before it had a box: ${v.session.last_error} ${JSON.stringify(v.jobs.map((j) => [j.kind, j.error]))}`);
      return v.session.box_id;
    })
  ).toString();
  await waitFor("the box to be up", async () => (await view()).jobs.some((j) => j.kind === "create" && j.done_at), 300_000, 1000);
  const first = await boat(boxId);
  assert.equal(first.type, "small", JSON.stringify(first));
  await boatCommand(boxId, "printf kept > /home/user/resize-e2e-marker");
  const before = await boatCommand(boxId, "grep MemTotal /proc/meminfo; cat /proc/sys/kernel/random/boot_id");
  check("the session's box: a real Boat sandbox on the build's size", { boat: first, machineSize: (await row()).machine_size, memTotal: before.split("\n")[0] });

  const items = [];
  const stop = new AbortController();
  const reader = new StreamReader({ grant: () => ok(call("POST", `/v1/realtime/orgs/${teamId}/sessions/${id}/read-token`, { token: alice.token }), "read token") });
  const readDone = (async () => {
    for await (const item of reader.items(stop.signal)) items.push(item);
  })();
  const events = () => items.filter((i) => i.kind === "event").flatMap((i) => JSON.parse(i.body));
  const assistantText = () =>
    events()
      .filter((e) => e.type === "assistant_message")
      .map((e) => e.text.trim());

  startBridge(id);
  await waitFor("the agent to start the command", () => events().some((e) => JSON.stringify(e).includes("setTimeout")), 180_000);
  assert.equal((await row()).state, "working");
  const cfg = (await bridgeCall(id, "rpc", { op: "configure" })).body.result;
  assert.deepEqual(cfg.resize, { enabled: true, size: "small", min: "small", max: "default" }, JSON.stringify(cfg.resize));
  log("the agent is in its turn (the command sleeps); configure says the box may grow from small to default");

  // --- the bridge asks for a bigger machine, as its watcher does when memory runs short ---
  const asked = Date.now();
  const reply = (await bridgeCall(id, "rpc", { op: "resize", args: { direction: "grow", reason: "low_memory", detail: "resize-e2e", urgent: true } })).body.result;
  assert.deepEqual(reply, { action: "resizing", to: "default" }, JSON.stringify(reply));
  const during = await dork();
  assert.deepEqual([during.state, during.resizing?.direction, during.resizing?.to], ["working", "grow", "default"], JSON.stringify(during.resizing));
  check("the resize rpc: accepted, and the worker says so without leaving its turn", { reply, state: during.state, resizing: during.resizing, error: during.error ?? null });

  const mark = async () => JSON.parse((await row()).resizing ?? "null");
  await waitFor("the bridge's checkpoint", async () => (await mark())?.checkpointed, 30_000, 100);
  const checkpointAt = Date.now();
  const saved = JSON.parse(readFileSync(join(bstate, "resize.json"), "utf8"));
  assert.equal(saved.turn, true);
  check("checkpoint: the bridge saved the turn before the stop", {
    afterMs: checkpointAt - asked,
    file: { turn: saved.turn, direction: saved.direction, to: saved.to, hasText: !!saved.text, hasSession: !!saved.sessionId },
  });

  // The machine goes away: every process dies with it. Only the disk (here: the bridge's state and home directories) survives.
  await waitFor("Boat to start stopping the sandbox", async () => !["ready", "idle", "running"].includes((await boat(boxId)).state), 60_000, 200);
  const stopSeenAt = Date.now();
  const died = await killMachine(bridges[0]);
  log(`Boat is stopping the sandbox (${secs(stopSeenAt - asked)} s after the request); the bridge, the agent and its command are killed: ${JSON.stringify(died)}`);

  // A message sent while the box is away waits; it must not supersede the resize.
  const QUEUED = "queued-ok";
  await ok(
    call("POST", `${api}/dorks/${id}/messages`, { token: alice.token, body: { cid: "e2e-resize-msg-1", text: `After that, also reply with the single word: ${QUEUED}` } }),
    "message during the resize",
  );

  const done = await waitFor("the resize job", async () => (await view()).jobs.find((j) => j.kind === "resize" && j.done_at), 240_000, 250);
  const resumedAt = Date.now();
  assert.equal(done.error, null, JSON.stringify(done));
  const grown = await waitFor("the sandbox on the bigger size", async () => (["ready", "idle", "running"].includes((await boat(boxId)).state) ? boat(boxId) : null), 60_000);
  assert.deepEqual([grown.type, grown.memoryGB], ["default", 8], JSON.stringify(grown));
  const after = await boatCommand(boxId, "grep MemTotal /proc/meminfo; cat /proc/sys/kernel/random/boot_id; cat /home/user/resize-e2e-marker");
  assert.notEqual(after.split("\n")[1], before.split("\n")[1], "a new machine: another boot id");
  assert.equal(after.split("\n")[2], "kept");
  const midway = await dork();
  assert.deepEqual([midway.state, midway.machineSize, !!midway.resizing], ["working", "default", true], JSON.stringify(midway));
  check("the box is on the bigger size: a new machine with the same disk; the worker still shows its one line", {
    requestToReadySeconds: secs(resumedAt - asked),
    worker: workerSaid(/resize (resized|done|fell_back|phase)|growing /).slice(-12),
    boat: grown,
    memTotal: after.split("\n")[0],
    state: midway.state,
    resizing: midway.resizing,
  });

  // --- the new machine's bridge: finds the checkpoint, resumes the agent's session, carries the turn on, then the queued message ---
  const texts = assistantText().length;
  startBridge(id);
  const bridgeUpAt = Date.now();
  await waitFor("the mark to clear at ready", async () => !(await row()).resizing, 120_000, 250);
  const readyAt = Date.now();
  await waitFor(
    "the turn to be carried on",
    () =>
      assistantText()
        .slice(texts)
        .some((t) => t.includes(PROBE)),
    240_000,
  );
  const carriedAt = Date.now();
  await waitFor(
    "the queued message's answer",
    () =>
      assistantText()
        .slice(texts)
        .some((t) => t.toLowerCase().includes(QUEUED)),
    180_000,
  ).catch((e) => {
    // Say what the agent did answer and what the stream holds for the message: a lost message and a model that worded its
    // answer differently look the same from the timeout alone.
    const forMessage = items.filter((i) => JSON.stringify(i).includes("e2e-resize-msg-1")).map((i) => `${i.kind}:${String(i.body ?? "").slice(0, 160)}`);
    throw new Error(
      `${e.message}\nanswers since the resize: ${JSON.stringify(assistantText().slice(texts))}\nstream records for the message: ${JSON.stringify(forMessage)}\nbridge: ${bridgeLogs.join("").split("\n").slice(-12).join(" | ")}`,
    );
  });
  await waitFor("idle", async () => (await row()).state === "idle", 120_000);
  const end = await dork();
  assert.equal(end.error ?? null, null);
  assert.equal(existsSync(join(bstate, "resize.json")), false, "the checkpoint is used once");
  const userEchoes = items.filter((i) => i.kind === "command" && !String(i.cid).startsWith("cfg-")).map((i) => i.cid);
  assert.deepEqual(userEchoes, [id.replaceAll("-", ""), "e2e-resize-msg-1"], "the continuation is not a user message");
  const errors = events().filter((e) => e.type === "error" || e.kind === "error");
  check("after the resize: the turn carried on by itself, the queued message answered after it, nothing looked like a crash", {
    bridgeStartToReadySeconds: secs(readyAt - bridgeUpAt),
    carriedOnAfterSeconds: secs(carriedAt - bridgeUpAt),
    answers: assistantText().slice(texts),
    state: end.state,
    machineSize: end.machineSize,
    resizing: end.resizing ?? null,
    errorEvents: errors.length,
    bridgeSaid: bridgeLogs
      .join("")
      .split("\n")
      .filter((l) => /resize/i.test(l))
      .slice(-4),
  });
  assert.equal(errors.length, 0, JSON.stringify(errors).slice(0, 500));

  const machine = await ok(call("GET", `${api}/dorks/${id}/machine`, { token: alice.token }), "machine");
  assert.deepEqual(
    machine.usage.map((u) => u.size),
    ["small", "default"],
    JSON.stringify(machine),
  );
  assert.deepEqual([machine.resizes[0].from, machine.resizes[0].to, machine.resizes[0].ok], ["small", "default", true]);
  check("machine usage: time and cost on each size, and the resize", machine);

  // --- asleep, then awake: back on the build's size, on the same start a plain wake would use ---
  const slept = Date.now();
  await ok(call("POST", `/v1/dev/runtime/orgs/${teamId}/sessions/${id}/input`, { token: alice.token, body: { t: "sleep_due" } }), "sleep_due");
  await waitFor("asleep", async () => (await row()).state === "sleeping", 180_000, 500);
  const asleepAt = Date.now();
  assert.equal((await boat(boxId)).state, "archived");
  await killMachine(bridges[1]);
  await ok(call("POST", `${api}/dorks/${id}/messages`, { token: alice.token, body: { cid: "e2e-resize-msg-2", text: "Reply with the single word: awake" } }), "wake message");
  const woke = await waitFor("the wake", async () => (await view()).jobs.filter((j) => j.kind === "resume" && j.done_at).at(-1), 180_000, 500);
  const awakeAt = Date.now();
  assert.equal(woke.error, null, JSON.stringify(woke));
  const small = await waitFor("the sandbox back up", async () => (["ready", "idle", "running"].includes((await boat(boxId)).state) ? boat(boxId) : null), 60_000);
  assert.deepEqual([small.type, small.memoryGB], ["small", 4], JSON.stringify(small));
  // The bridge runs on this machine and its watcher reads this machine's memory, so it could ask for the sandbox to grow again while
  // the last answer is checked. Turning the setting off shows the other half: configure stops the watcher.
  await ok(call("PATCH", `${api}/builds/${buildId}`, { token: alice.token, body: { growOnDemand: false } }), "grow on demand off");
  startBridge(id);
  await waitFor("the answer after the wake", () => assistantText().some((t) => /awake/i.test(t)), 240_000);
  const final = await ok(call("GET", `${api}/dorks/${id}/machine`, { token: alice.token }), "machine");
  assert.equal(final.size, "small");
  check("sleep and wake: the box is back on the build's size and the agent still answers", {
    stopSeconds: secs(asleepAt - slept),
    wakeSeconds: secs(awakeAt - asleepAt),
    boat: small,
    marker: await boatCommand(boxId, "cat /home/user/resize-e2e-marker"),
    usage: final.usage,
    worker: workerSaid(/waking on/).slice(-1),
  });

  await ok(call("DELETE", `${api}/dorks/${id}`, { token: alice.token }), "delete");
  await waitFor("the sandbox to be deleted", async () => (await boat(boxId)).state === 404, 120_000, 1000);
  boxId = null;
  check("deleted: the sandbox is gone", {});
  stop.abort();
  await Promise.allSettled([readDone]);
}

let failed = false;
try {
  await main();
} catch (e) {
  failed = true;
  console.error("FAIL", e);
  console.error(
    String(globalThis.wlog ?? "")
      .split("\n")
      .filter((l) => !/Environment Variable|wrangler:info\] GET/.test(l))
      .slice(-40)
      .join("\n"),
  );
  console.error(bridgeLogs.join("").split("\n").slice(-40).join("\n"));
} finally {
  try {
    for (const b of bridges) await killMachine(b).catch?.(() => {});
    if (boxId) await fetch(`${BOAT_API}/sandboxes/${boxId}`, { method: "DELETE", headers: { ...boatHeaders, "x-ascii-confirm-delete": boxId } }).catch(() => {});
    if (teamId && alice) await call("POST", "/api/auth/organization/delete", { token: alice.token, body: { organizationId: teamId } }).catch(() => {});
    if (workerTokenId) await admin.revokeToken(workerTokenId).catch(() => {});
  } finally {
    wrangler?.kill();
    rmSync(ENV_FILE, { force: true });
    rmSync(STATE, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    rmSync(bstate, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ ok: !failed, seconds: (Date.now() - t0) / 1000, results }, null, 2));
  process.exit(failed ? 1 : 0);
}
