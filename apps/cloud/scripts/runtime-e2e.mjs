// The org runtime (src/runtime, docs/org-runtime.md, phase 3) end to end against REAL Boat, through the real Worker
// (wrangler dev --local, started here with its own state): a Dorks Teams org stores its Boat key as an org secret, a session's
// create job makes a real sandbox through core's Boat driver, the cron's sleep timer pauses it, a message resumes it, concurrent
// inputs race the compare-and-set, and deleting the session deletes the sandbox. The bridge side (phase 4) is played by the
// DEV-only input route. About a cent of Boat time. Never prints a secret.
//
//   doppler run -p dorks -c dev_live -- node scripts/runtime-e2e.mjs
//   (BOAT_SNAPSHOT=<name> sets the team's own base snapshot; unset, boxes start from Dorks' published one, BOAT_BASE_SHARE)
//   (add S2_ACCESS_TOKEN, S2_BASIN, S2_ENCRYPTION_KEK to also open the session's s2 streams and send its first command)
//
// Env: BOAT_API_KEY, BOAT_ORG (optional), BOAT_SNAPSHOT (optional: a dorks base snapshot in that Boat account).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { sessionKey } from "../src/realtime/index.ts";
import { sessionStreams } from "../src/realtime/names.ts";

const { BOAT_API_KEY, BOAT_ORG = "", BOAT_SNAPSHOT } = process.env;
if (!BOAT_API_KEY) throw new Error("BOAT_API_KEY is required");
const PORT = Number(process.env.E2E_PORT ?? 8790);
const BASE = `http://localhost:${PORT}`;
const RUN_ID = randomBytes(4).toString("hex");
const ENV_FILE = `.dev.vars.runtime-e2e-${RUN_ID}`;
const STATE = `.wrangler/runtime-e2e-${RUN_ID}`;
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

async function boatCommand(id, command) {
  const res = await fetch(`https://boat.dev/api/v1/sandboxes/${id}/commands`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${BOAT_API_KEY}`,
      ...(BOAT_ORG ? { "x-boat-org": BOAT_ORG } : {}),
      "content-type": "application/json",
    },
    body: JSON.stringify({ command, timeoutSeconds: 10 }),
  });
  assert.equal(res.status, 200, "Boat workspace check");
  const result = await res.json();
  assert.equal(result.exitCode, 0, "Boat workspace check");
  return result.stdout.trim();
}

let wrangler;
let owner;
let R;
let orgId;
try {
  const vars = readFileSync(".dev.vars.example", "utf8")
    .replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${randomBytes(32).toString("base64")}`)
    .replace(/^BETTER_AUTH_URL=.*$/m, `BETTER_AUTH_URL=${BASE}`)
    .replace(/^DEV_PLAN=.*$/m, "DEV_PLAN=teams")
    .replace(/^ORG_SECRETS_KEK=.*$/m, `ORG_SECRETS_KEK=${randomBytes(32).toString("base64")}`)
    .replace(/^BRIDGE_SECRET_KEY=.*$/m, `BRIDGE_SECRET_KEY=${randomBytes(32).toString("base64")}`)
    .replace(/^RUNTIME_SLEEP_MS=.*$/m, `RUNTIME_SLEEP_MS=${SLEEP_MS}`)
    .replace(/^(BOAT_|S2_).*$/gm, "");
  // With S2_ACCESS_TOKEN + S2_BASIN (+ S2_ENCRYPTION_KEK for an encrypted basin) the session's streams and first command go to s2.
  const s2 = ["S2_ACCESS_TOKEN", "S2_BASIN", "S2_ENCRYPTION_KEK"]
    .filter((k) => process.env[k])
    .map((k) => `${k}=${process.env[k]}\n`)
    .join("");
  writeFileSync(ENV_FILE, `${vars}\n${s2}`, { mode: 0o600 });
  log(s2 ? "s2 configured: streams and the first command go to s2" : "no s2: DEV=1 starts sessions without streams");
  if (
    await fetch(BASE + "/").then(
      () => true,
      () => false,
    )
  )
    throw new Error(`port ${PORT} is in use`);
  execFileSync("wrangler", ["d1", "migrations", "apply", "dorks-cloud", "--local", "--persist-to", STATE], { stdio: "ignore" });
  wrangler = spawn("wrangler", ["dev", "--local", "--port", String(PORT), "--persist-to", STATE, "--env-file", ENV_FILE, "--test-scheduled"], {
    stdio: ["ignore", "pipe", "pipe"],
    // Only the env file configures the Worker: the Boat key reaches it as the org's secret, through the API, like a user's would.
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
  log(`wrangler dev up on ${BASE}`);

  owner = await signUp("tess");
  const team = await ok(call("POST", "/api/auth/organization/create", { token: owner.token, body: { name: "Runtime E2E", slug: `rt-e2e-${randomBytes(4).toString("hex")}` } }), "create team");
  const org = team.id;
  orgId = org;
  for (const [name, value] of [
    ["BOAT_API_KEY", BOAT_API_KEY],
    ["BOAT_ORG", BOAT_ORG],
    ["BOAT_SNAPSHOT", BOAT_SNAPSHOT],
  ])
    if (value) await ok(call("PUT", `/v1/orgs/${org}/runtime/secrets/${name}`, { token: owner.token, body: { value } }), `secret ${name}`);
  log(`Dorks Teams org; its Boat key${BOAT_SNAPSHOT ? ", org and snapshot" : " and org"} stored as org secrets (encrypted in D1)${BOAT_SNAPSHOT ? "" : "; no snapshot: Dorks' published one"}`);
  const snap = await ok(call("GET", `/v1/orgs/${org}/api/snapshot`, { token: owner.token }), "GET /api/snapshot");
  assert.deepEqual([snap.state, snap.managed], ["ready", !BOAT_SNAPSHOT], JSON.stringify(snap));
  log(`GET /api/snapshot after Boat setup -> ready (${snap.managed ? "managed snapshot" : "snapshot override"})`);

  const view = () => ok(call("GET", R, { token: owner.token }), "session");
  const until = async (what, pred, ms) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await view();
      if (pred(v)) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(v)}`);
      await sleep(1000);
    }
  };
  const input = (t, extra = {}) => ok(call("POST", `${R}/input`, { token: owner.token, body: { t, ...extra } }), t);

  // Through SessionEngine, as automations call it: refused while the team has no Claude token, then started.
  const refused = await call("POST", `/v1/dev/runtime/orgs/${org}/sessions`, { token: owner.token, body: { engine: true, instructions: "Say hello." } });
  assert.equal(refused.status, 412, JSON.stringify(refused.body));
  assert.match(refused.body.error.message, /Claude token/);
  log(`engine without a Claude token -> 412 "${refused.body.error.message}"`);
  await ok(call("PUT", `/v1/orgs/${org}/runtime/secrets/CLAUDE_CODE_OAUTH_TOKEN`, { token: owner.token, body: { value: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? "e2e-placeholder" } }), "claude secret");
  const { id } = await ok(call("POST", `/v1/dev/runtime/orgs/${org}/sessions`, { token: owner.token, body: { engine: true, instructions: "Say hello.", model: "opus" } }), "start session");
  R = `/v1/dev/runtime/orgs/${org}/sessions/${id}`;
  // SessionEngine.sessions(org, ids): this org's session found, an unknown id absent; another org sees nothing.
  const found = await ok(call("GET", `/v1/dev/runtime/orgs/${org}/engine-sessions?ids=${id},00000000-0000-0000-0000-000000000000`, { token: owner.token }), "sessions()");
  assert.deepEqual(Object.keys(found), [id]);
  assert.equal(found[id].title, "Say hello.");
  assert.equal(found[id].state, "creating");
  const other = await signUp("uma");
  const otherOrg = await ok(call("POST", "/api/auth/organization/create", { token: other.token, body: { name: "Other", slug: `rt-other-${randomBytes(4).toString("hex")}` } }), "other org");
  assert.deepEqual(await ok(call("GET", `/v1/dev/runtime/orgs/${otherOrg.id}/engine-sessions?ids=${id}`, { token: other.token }), "other sessions()"), {});
  log(`sessions(org, ids) -> {${id.slice(0, 8)}: ${JSON.stringify(found[id])}}; the same id from another org -> {}`);
  await call("POST", "/api/auth/organization/delete", { token: other.token, body: { organizationId: otherOrg.id } });
  const S2 = process.env.S2_ACCESS_TOKEN && process.env.S2_BASIN ? { token: process.env.S2_ACCESS_TOKEN, basin: process.env.S2_BASIN, kek: process.env.S2_ENCRYPTION_KEK } : null;
  const s2Get = async (path, key) => {
    const res = await fetch(`https://${S2.basin}.b.s2.dev/v1${path}`, { headers: { authorization: `Bearer ${S2.token}`, ...(key ? { "s2-encryption-key": key } : {}) } });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  if (S2) {
    const names = sessionStreams(org, id);
    const key = S2.kek ? await sessionKey(S2.kek, org, id) : undefined;
    const first = await s2Get(`/streams/${encodeURIComponent(names.commands)}/records?seq_num=0&count=1`, key);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const cmd = JSON.parse(first.body.records[0].body);
    assert.deepEqual({ ...cmd, by: cmd.by?.name }, { t: "user_message", id: id.replaceAll("-", ""), text: "Say hello.", by: "tess" });
    log(`s2: ${names.commands} holds the instructions as command #0 (encrypted with the session's key)`);
  }
  let v = await until("box startup", (x) => x.jobs.some((j) => j.kind === "create" && j.done_at) || x.session.state === "error", 5 * 60_000);
  assert.equal(v.session.state, "creating", JSON.stringify(v));
  const box = v.session.box_id;
  assert.ok(box && !v.jobs.find((j) => j.kind === "create")?.error, JSON.stringify(v));
  log(`create job: Boat sandbox ${box} (${await boatState(box)}), bridge started by core's driver; state creating, watchdog armed: ${v.timers.map((t) => t.name)}`);
  // The Worker's own bridge (src/runtime/bridgeAsset.ts, built by wrangler.jsonc's build command) replaced the snapshot's before it started.
  const workerBridgeSha = createHash("sha256").update(readFileSync(".bridge/dorks-bridge.bin")).digest("hex");
  const boxBridgeSha = (await boatCommand(box, 'sha256sum "$(command -v dorks-bridge)"')).split(/\s+/)[0];
  assert.equal(boxBridgeSha, workerBridgeSha, "the box runs the Worker's bridge");
  log(`the box's dorks-bridge is the Worker's (sha256 ${boxBridgeSha.slice(0, 12)}), not the snapshot's`);

  await input("agent_ready");
  assert.equal((await view()).session.state, "working", "the instructions are queued: the agent starts on them");
  await input("turn_idle", { queued: false });
  v = await view();
  assert.equal(v.session.state, "idle");
  assert.deepEqual(
    v.timers.map((t) => t.name),
    ["sleep"],
  );
  log("agent_ready (as the bridge will send it) -> working on the instructions, turn_idle -> idle, sleep timer armed");

  // An org MCP server changes while the session is up: its agent is asked to fetch configure again (a command on its stream).
  await ok(
    call("PUT", `/v1/orgs/${org}/api/mcp-servers/ctx`, { token: owner.token, body: { transport: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer x" } } }),
    "mcp server",
  );
  if (S2) {
    const key = S2.kek ? await sessionKey(S2.kek, org, id) : undefined;
    const cmds = await s2Get(`/streams/${encodeURIComponent(sessionStreams(org, id).commands)}/records?seq_num=0&count=20`, key);
    const frames = cmds.body.records.map((r) => JSON.parse(r.body));
    const fc = frames.find((f) => f.t === "fetch_configure");
    assert.ok(fc && /^cfg-[0-9a-f]{32}$/.test(fc.id), JSON.stringify(frames));
    log(`MCP server added -> the awake session got {t: "fetch_configure", id} on its command stream (${frames.length} commands)`);
  }
  // The compare-and-set under contention: 6 concurrent inputs all land, each once.
  const before = v.session.version;
  await Promise.all(Array.from({ length: 6 }, () => input("agent_ready")));
  v = await view();
  assert.equal(v.session.version, before + 6);
  assert.equal(v.jobs.length, 1, "no stray jobs");
  log(`6 concurrent inputs -> version ${before} -> ${v.session.version}, still one job, state ${v.session.state}`);

  await boatCommand(box, "printf persisted > /home/user/dorks-wake-e2e");

  // A message racing a pause (Codex review of #28): sleep_due queues a pause, a message lands at once. Whichever wins in the
  // Queue, the session ends up working on a running box: the pause is cancelled, or it ran and resumed the box.
  await input("sleep_due");
  await input("user_message", { queued: true });
  v = await until("the pause to settle", (x) => x.jobs.filter((j) => j.kind === "pause").every((j) => j.done_at), 3 * 60_000);
  // A pause already running when it was cancelled finishes, sees the new generation and resumes the box: wait for that.
  const seen = [];
  let raced;
  for (let i = 0; i < 90; i++) {
    raced = await boatState(box);
    if (seen.at(-1) !== raced) seen.push(raced);
    if (["ready", "idle", "running"].includes(raced) && i >= 3) break;
    await sleep(2000);
  }
  v = await view();
  assert.equal(v.session.state, "working", JSON.stringify(v.session));
  assert.ok(["ready", "idle", "running"].includes(raced), `the box must be up, Boat says ${raced}`);
  log(
    `sleep_due then a message at once -> session working; Boat went ${seen.join(" -> ")} (${seen.some((s) => s.startsWith("archiv")) ? "the pause had started: it resumed the box" : "the pause was cancelled before it ran"})`,
  );
  await input("turn_idle", { queued: false });

  await sleep(SLEEP_MS + 1000);
  await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent("* * * * *")}`);
  v = await until("sleeping", (x) => x.session.state === "sleeping" || x.session.state === "error", 5 * 60_000);
  assert.equal(v.session.state, "sleeping", JSON.stringify(v));
  log(`cron fired the sleep timer -> pause job -> Boat says ${await boatState(box)} -> sleeping`);

  // The existing box can wake and be deleted after the org removes its snapshot override.
  if (BOAT_SNAPSHOT) await ok(call("DELETE", `/v1/orgs/${org}/runtime/secrets/BOAT_SNAPSHOT`, { token: owner.token }), "remove snapshot");
  // Each resume asks the bridge for its configuration again (jobs.ts askReady): a bridge that slept through the pause says ready.
  const configures = async () => {
    const key = S2.kek ? await sessionKey(S2.kek, org, id) : undefined;
    const cmds = await s2Get(`/streams/${encodeURIComponent(sessionStreams(org, id).commands)}/records?seq_num=0&count=100`, key);
    return cmds.body.records.map((r) => JSON.parse(r.body)).filter((f) => f.t === "fetch_configure").length;
  };
  const configuresBefore = S2 ? await configures() : 0;
  await input("user_message", { queued: true });
  v = await until("the resume", (x) => x.jobs.some((j) => j.kind === "resume" && j.gen === x.session.op_gen && j.done_at) || x.session.state === "error", 5 * 60_000);
  assert.equal(v.session.state, "waking", JSON.stringify(v));
  log(`user_message -> waking -> resume job -> Boat says ${await boatState(box)}`);
  if (S2) {
    assert.equal(await configures(), configuresBefore + 1, "the resume put a fetch_configure on the command stream");
    log("the resume put {t: fetch_configure} on the command stream: a bridge that kept running through the pause answers ready");
  }
  await input("agent_ready");
  await input("turn_idle", { queued: false });
  v = await view();
  assert.equal(v.session.state, "idle");
  assert.equal(v.session.box_id, box, "the same box");
  assert.equal(await boatCommand(box, "cat /home/user/dorks-wake-e2e"), "persisted");
  log("agent_ready -> working (the queued message), turn_idle -> idle on the same box with its workspace intact");

  await ok(call("DELETE", R, { token: owner.token }), "delete");
  const end = Date.now() + 3 * 60_000;
  while ((await call("GET", R, { token: owner.token })).status !== 404) {
    if (Date.now() > end) throw new Error("the session was not deleted");
    await sleep(1000);
  }
  const after = await boatState(box);
  assert.ok(after === 404 || after === "cancelled", `Boat still has the box: ${after}`);
  log(`BOAT_SNAPSHOT removed, then delete -> destroy job -> session gone, Boat answers ${after} for ${box}`);
  if (S2) {
    // As a member's client: one live token for the org feed, then a read. Every transition above published {t: "dork", dorkId}.
    const live = await ok(call("POST", `/v1/realtime/orgs/${org}/live-token`, { token: owner.token }), "live token");
    const res = await fetch(`${live.urls.feed}?seq_num=0&count=1000`, {
      headers: { authorization: `Bearer ${live.token}`, ...(live.encryptionKey ? { "s2-encryption-key": live.encryptionKey } : {}) },
    });
    const feed = (await res.json()).records.map((r) => JSON.parse(r.body));
    const sessions = feed.filter((f) => f.t === "dork");
    assert.ok(sessions.length >= 10 && sessions.every((f) => f.dorkId === id), JSON.stringify(sessions.slice(0, 3)));
    log(`s2: the org feed carried ${sessions.length} {t: "dork"} invalidations, read with a member's live token`);
    const left = await s2Get(`/streams?prefix=${encodeURIComponent(sessionStreams(org, id).prefix)}`);
    assert.ok(
      left.body.streams.every((s) => s.deleted_at),
      JSON.stringify(left.body),
    );
    log("s2: the session's streams are deleted, its tokens revoked");
  }
  R = null;

  // --- The session API (phase 5): apps/server's UI API paths under the org, as @dorks/client calls them.
  const A = `/v1/orgs/${org}/api`;
  if (BOAT_SNAPSHOT) await ok(call("PUT", `/v1/orgs/${org}/runtime/secrets/BOAT_SNAPSHOT`, { token: owner.token, body: { value: BOAT_SNAPSHOT } }), "snapshot again");
  const created = await ok(call("POST", `${A}/dorks`, { token: owner.token, body: { message: "Reply with one word: ready." } }), "POST /api/dorks");
  R = `/v1/dev/runtime/orgs/${org}/sessions/${created.id}`;
  const list = await ok(call("GET", `${A}/dorks`, { token: owner.token }), "GET /api/dorks");
  assert.equal(list[0].id, created.id);
  assert.equal(list[0].createdBy.name, "tess");
  assert.equal(list[0].mode, "chat");
  const stranger = await signUp("vic");
  assert.equal((await call("GET", `${A}/dorks/${created.id}`, { token: stranger.token })).status, 404);
  await ok(call("PATCH", `${A}/dorks/${created.id}`, { token: owner.token, body: { title: "API session" } }), "PATCH");
  const one = await ok(call("GET", `${A}/dorks/${created.id}`, { token: owner.token }), "GET /api/dorks/:id");
  assert.equal(one.title, "API session");
  assert.deepEqual(one.queue, []);
  log(`session API: POST /api/dorks -> ${created.id.slice(0, 8)}; listed with createdBy tess, renamed; a stranger gets 404`);
  v = await until("its box startup", (x) => x.jobs.some((j) => j.kind === "create" && j.done_at) || x.session.state === "error", 5 * 60_000);
  assert.equal(v.session.state, "creating", JSON.stringify(v.session));
  await input("agent_ready");
  await input("turn_idle", { queued: false });
  await ok(call("POST", `${A}/dorks/${created.id}/messages`, { token: owner.token, body: { text: "And again." } }), "message");
  assert.equal((await ok(call("GET", `${A}/dorks/${created.id}`, { token: owner.token }), "get")).state, "working");
  if (S2) {
    const names = sessionStreams(org, created.id);
    const key = S2.kek ? await sessionKey(S2.kek, org, created.id) : undefined;
    const cmds = await s2Get(`/streams/${encodeURIComponent(names.commands)}/records?seq_num=0&count=10`, key);
    const msg = cmds.body.records.map((r) => ({ id: r.headers.find(([k]) => k === "id")?.[1], frame: JSON.parse(r.body) })).find((m) => m.frame.text === "And again.");
    assert.ok(msg && msg.frame.t === "user_message" && msg.frame.id === msg.id, JSON.stringify(msg));
    log(`s2: the message's command frame carries id = its cid (${msg.id.slice(0, 8)}…), by ${msg.frame.by.name}`);
  }
  if (S2) {
    // The outbox's resend (Codex review of #32): the append after acceptance fails once; the cron delivers it, exactly once.
    const key = S2.kek ? await sessionKey(S2.kek, org, created.id) : undefined;
    const texts = async () =>
      (await s2Get(`/streams/${encodeURIComponent(sessionStreams(org, created.id).commands)}/records?seq_num=0&count=50`, key)).body.records.map((r) => JSON.parse(r.body).text);
    await ok(call("POST", "/v1/dev/runtime/faults", { token: owner.token, body: { commandAppend: 1 } }), "arm fault");
    await ok(call("POST", `${A}/dorks/${created.id}/messages`, { token: owner.token, body: { text: "Through the outbox." } }), "message with a failing append");
    let o = (await view()).outbox.find((x) => !x.sent_at);
    assert.ok(o, "accepted but unsent");
    assert.ok(!(await texts()).includes("Through the outbox."), "not on the stream yet");
    log(`a message accepted while its s2 append fails -> 200, outbox row ${o.cid.slice(0, 8)} unsent, not on the command stream`);
    await sleep(31_000); // the cron resends rows older than 30 s
    await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent("* * * * *")}`);
    await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent("* * * * *")}`); // a second pass must not append it again
    const after = await texts();
    assert.equal(after.filter((t) => t === "Through the outbox.").length, 1, JSON.stringify(after));
    assert.ok((await view()).outbox.find((x) => x.cid === o.cid).sent_at, "marked sent");
    log(`cron -> the command is on the stream exactly once, outbox row marked sent (two cron passes)`);
  }
  await ok(call("POST", `${A}/dorks/${created.id}/archive`, { token: owner.token, body: { archived: true } }), "archive");
  v = await until("the archive's pause", (x) => x.jobs.some((j) => j.kind === "pause" && j.done_at), 5 * 60_000);
  const paused = await boatState(v.session.box_id);
  const refusedMsg = await call("POST", `${A}/dorks/${created.id}/messages`, { token: owner.token, body: { text: "Hello?" } });
  assert.equal(refusedMsg.status, 409);
  if (S2) {
    // Refused means never published (Codex review of #32): the command stream holds the accepted message and not this one.
    const key = S2.kek ? await sessionKey(S2.kek, org, created.id) : undefined;
    const cmds = await s2Get(`/streams/${encodeURIComponent(sessionStreams(org, created.id).commands)}/records?seq_num=0&count=50`, key);
    const texts = cmds.body.records.map((r) => JSON.parse(r.body).text).filter(Boolean);
    assert.ok(texts.includes("And again.") && !texts.includes("Hello?"), JSON.stringify(texts));
    log(`s2: the refused message is not on the command stream (${JSON.stringify(texts)})`);
  }
  const archivedList = await ok(call("GET", `${A}/dorks?archived=true`, { token: owner.token }), "archived list");
  assert.ok(archivedList.some((d) => d.id === created.id && d.archived));
  log(`session API: message -> working; archive -> pause job, Boat says ${paused}; a message now -> 409 archived; listed under ?archived=true`);
  const apiBox = v.session.box_id;
  await ok(call("DELETE", `${A}/dorks/${created.id}`, { token: owner.token }), "DELETE /api/dorks/:id");
  for (let i = 0; (await call("GET", `${A}/dorks/${created.id}`, { token: owner.token })).status !== 404; i++) {
    if (i > 120) throw new Error("not deleted");
    await sleep(1000);
  }
  for (let i = 0; ![404, "cancelled"].includes(await boatState(apiBox)); i++) {
    if (i > 60) throw new Error("box not deleted");
    await sleep(1000);
  }
  log(`session API: DELETE -> session gone, Boat answers 404 for ${apiBox}`);
  R = null;
  log("runtime e2e passed");
} catch (e) {
  console.error(e);
  console.error("--- wrangler log (tail) ---\n" + (globalThis.wlog ?? "").slice(-3000));
  process.exitCode = 1;
} finally {
  if (R && owner) (await call("DELETE", R, { token: owner.token }).catch(() => {}), await sleep(5000));
  // Deleting the org deletes its live (feed, presence) streams too (src/realtime deleteOrg).
  if (orgId && owner) await call("POST", "/api/auth/organization/delete", { token: owner.token, body: { organizationId: orgId } }).catch(() => {});
  wrangler?.kill();
  rmSync(ENV_FILE, { force: true });
  rmSync(STATE, { recursive: true, force: true });
}
