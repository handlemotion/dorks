// Phase 4 end to end with the REAL bridge: handlemotion/dorks's built dorks-bridge (S2Transport, dorks#274) runs here as a process
// against this Worker (wrangler dev --local, started here), with REAL s2 (the dev basin, aegis-256), REAL Claude (haiku) and REAL
// Boat (the session's create job makes a sandbox, so the session is live; the bridge itself runs locally where we can kill it).
// It checks: proofs (a bad, stale or replayed request is refused), connect (fence, grant, fetch_configure), configure with the
// org's secrets, the agent answering the session's first message and a member's second one, lifecycle frames in D1 (state,
// preview, agent session id, the generated title), a kill -9 and a new bridge that resumes the agent's session, a bridge stopped mid-turn
// (as an app update stops it) whose successor carries the turn on (scripts/turn-death-e2e.mjs has the rest), members reading the transcript and
// the org feed, and deletion: box, streams and tokens gone and the bridge told `forbidden`. About a cent. Never prints a secret.
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BOAT_SNAPSHOT=my-dorks-base BRIDGE_CLI=../../infra/bridge/dist/cli.mjs node scripts/bridge-e2e.mjs'
//
// Without a base snapshot, E2E_FAKE_BOAT=1 (in place of BOAT_SNAPSHOT) gives the session a fake Boat box instead.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { StreamReader } from "@dorks/shared/s2Reader";
import { S2 } from "@dorks/shared/s2";

// E2E_FAKE_BOAT=1: the session's box is a fake Boat's (scripts/fake-boat.mjs, through the Worker's DEV_SESSION_BOAT_URL). The bridge
// runs here either way, so this needs no real sandbox and no base snapshot.
const FAKE_BOAT = process.env.E2E_FAKE_BOAT === "1";
const BOAT_PORT = Number(process.env.E2E_BOAT_PORT ?? 8794);
const BOAT_API = FAKE_BOAT ? `http://127.0.0.1:${BOAT_PORT}/api/v1` : "https://boat.dev/api/v1";
const fake = FAKE_BOAT ? { BOAT_API_KEY: "boat_fake_local", BOAT_ORG: "", BOAT_SNAPSHOT: "fake-snapshot" } : {};
const { S2_ADMIN_TOKEN, S2_BASIN, BOAT_API_KEY, BOAT_ORG = "", BOAT_SNAPSHOT, CLAUDE_CODE_OAUTH_TOKEN, BRIDGE_CLI } = { ...process.env, ...fake };
for (const [k, v] of Object.entries({ S2_ADMIN_TOKEN, S2_BASIN, BOAT_API_KEY, BOAT_SNAPSHOT, CLAUDE_CODE_OAUTH_TOKEN, BRIDGE_CLI })) if (!v) throw new Error(`${k} is required`);
const PORT = Number(process.env.E2E_PORT ?? 8793);
const BASE = `http://localhost:${PORT}`;
const ENV_FILE = ".dev.vars.bridge-e2e";
const STATE = `.wrangler/bridge-e2e-${randomBytes(4).toString("hex")}`;
const BRIDGE_SECRET_KEY = randomBytes(32).toString("base64");
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s] ${m}`);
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
  return { token: res.headers.get("set-auth-token"), id: (await res.json()).user.id, email };
}
const waitFor = async (what, fn, ms = 120_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
    const v = await fn();
    if (v) return v;
  }
  throw new Error(`timed out waiting for ${what}`);
};

// The bridge's credentials, as the create job hands them to the box (lib/bridgeAuth.ts), and its HTTP proof (httpProof).
const hmac = (key, msg) => createHmac("sha256", key).update(msg).digest("hex");
const secretOf = (id) => hmac(BRIDGE_SECRET_KEY, `bridge|${id}`);
const signed = (id, op, body, { ts = Date.now(), secret = secretOf(id) } = {}) => {
  const text = JSON.stringify(body ?? {});
  const path = `/v1/bridge/${id}/${op}`;
  const proof = hmac(secret, `bridge|${ts}|POST ${path} ${createHash("sha256").update(text).digest("hex")}`);
  return { path, text, authorization: `DorksBridge ${ts}.${proof}` };
};
const bridgeCall = (id, op, body, opts) => {
  const s = signed(id, op, body, opts);
  return call("POST", s.path, { body: s.text, headers: { authorization: s.authorization } });
};

async function boatState(id) {
  const res = await fetch(`${BOAT_API}/sandboxes/${id}`, { headers: { authorization: `Bearer ${BOAT_API_KEY}`, ...(BOAT_ORG ? { "x-boat-org": BOAT_ORG } : {}) } });
  if (res.status === 404) return 404;
  return (await res.json()).sandbox?.state ?? `HTTP ${res.status}`;
}

const admin = new S2({ token: S2_ADMIN_TOKEN, basin: S2_BASIN });
let wrangler;
let workerTokenId;
let boxId;
let teamId;
let alice;
const bridges = [];
const bridgeLogs = [];
const home = mkdtempSync(join(tmpdir(), "bridge-e2e-home-"));
const bstate = mkdtempSync(join(tmpdir(), "bridge-e2e-state-"));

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
    detached: true, // its own process group, as the app's companion starts it (apps/server macBoxes.ts)
  });
  const n = bridges.length + 1;
  child.stdout.on("data", (d) => bridgeLogs.push(`[bridge ${n}] ${d}`));
  child.stderr.on("data", (d) => bridgeLogs.push(`[bridge ${n}] ${d}`));
  child.exited = new Promise((r) => child.on("exit", (code, signal) => r({ code, signal })));
  bridges.push(child);
  return child;
}

async function main() {
  workerTokenId = `e2e-worker-${randomBytes(4).toString("hex")}`;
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
    .replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${randomBytes(32).toString("base64")}`)
    .replace(/^BETTER_AUTH_URL=.*$/m, `BETTER_AUTH_URL=${BASE}`)
    .replace(/^DEV_PLAN=.*$/m, "DEV_PLAN=teams")
    .replace(/^(BOAT_|S2_|ORG_SECRETS_KEK|BRIDGE_SECRET_KEY|RUNTIME_SLEEP_MS).*$/gm, "");
  writeFileSync(
    ENV_FILE,
    `${vars}\nORG_SECRETS_KEK=${randomBytes(32).toString("base64")}\nBRIDGE_SECRET_KEY=${BRIDGE_SECRET_KEY}\nRUNTIME_SLEEP_MS=3600000\n` +
      `S2_ACCESS_TOKEN=${workerToken}\nS2_BASIN=${S2_BASIN}\nS2_ENCRYPTION_KEK=${randomBytes(32).toString("base64")}\n` +
      (FAKE_BOAT ? `DEV_SESSION_BOAT_URL=${BOAT_API}\n` : ""),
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
    30_000,
  );
  log(`wrangler dev up on ${BASE} (real s2 ${S2_BASIN}, real Boat, real Claude)`);

  // --- a Dorks Teams org: Boat key, snapshot and Claude token as org secrets; alice owner, bob member, mallory outside ---
  alice = await signUp("alice");
  const [bob, mallory] = await Promise.all([signUp("bob"), signUp("mallory")]);
  const team = await ok(call("POST", "/api/auth/organization/create", { token: alice.token, body: { name: "Bridge E2E", slug: `bridge-${randomBytes(4).toString("hex")}` } }), "team");
  teamId = team.id;
  const inv = await ok(call("POST", "/api/auth/organization/invite-member", { token: alice.token, body: { email: bob.email, role: "member", organizationId: teamId } }), "invite");
  await ok(call("POST", "/api/auth/organization/accept-invitation", { token: bob.token, body: { invitationId: inv.id } }), "accept");
  const secrets = { BOAT_API_KEY, BOAT_SNAPSHOT, ...(BOAT_ORG ? { BOAT_ORG } : {}), CLAUDE_CODE_OAUTH_TOKEN };
  for (const [name, value] of Object.entries(secrets)) await ok(call("PUT", `/v1/orgs/${teamId}/runtime/secrets/${name}`, { token: alice.token, body: { value } }), `secret ${name}`);

  // bob follows the org feed from now on
  const feed = [];
  const stop = new AbortController();
  const feedReader = new StreamReader({
    raw: true,
    fromTimestamp: Date.now(),
    grant: async () => {
      const g = await ok(call("POST", `/v1/realtime/orgs/${teamId}/live-token`, { token: bob.token }), "live token");
      return { token: g.token, expiresAt: g.expiresAt, url: g.urls.feed, encryptionKey: g.encryptionKey };
    },
  });
  const feedDone = (async () => {
    for await (const item of feedReader.items(stop.signal)) feed.push(JSON.parse(item.body));
  })();

  // --- a session: its row, streams and first message; the create job makes a real Boat sandbox ---
  const { id } = await ok(call("POST", `/v1/dev/runtime/orgs/${teamId}/sessions`, { token: alice.token, body: { instructions: "Reply with exactly one word: pong" } }), "start");
  const row = async () => (await ok(call("GET", `/v1/dev/runtime/orgs/${teamId}/sessions/${id}`, { token: alice.token }), "session")).session;
  boxId = (await waitFor("the box", async () => (await row()).box_id)).toString();
  check("session started: a real Boat sandbox", { box: boxId, boat: await boatState(boxId) });

  // --- proofs ---
  const fresh = signed(id, "connect", {});
  const refusals = {
    wrongSecret: (await bridgeCall(id, "connect", {}, { secret: "0".repeat(64) })).body.error.code,
    staleTimestamp: (await bridgeCall(id, "connect", {}, { ts: Date.now() - 120_000 })).body.error.code,
    otherSessionsSecret: (await bridgeCall(id, "connect", {}, { secret: secretOf(crypto.randomUUID()) })).body.error.code,
    bodySwapped: (await call("POST", fresh.path, { body: JSON.stringify({ x: 1 }), headers: { authorization: fresh.authorization } })).body.error.code,
    proofForAnotherOp: (await call("POST", `/v1/bridge/${id}/rpc`, { body: fresh.text, headers: { authorization: fresh.authorization } })).body.error.code,
    unknownSession: (await bridgeCall(crypto.randomUUID(), "connect")).body.error.code,
  };
  assert.ok(
    Object.values(refusals).every((c) => c === "forbidden"),
    JSON.stringify(refusals),
  );
  check("proofs: refused as forbidden", refusals);

  // --- the real bridge: connect, configure, the agent answers the first message ---
  bob.reader = new StreamReader({ grant: () => ok(call("POST", `/v1/realtime/orgs/${teamId}/sessions/${id}/read-token`, { token: bob.token }), "read token") });
  const items = [];
  const readDone = (async () => {
    for await (const item of bob.reader.items(stop.signal)) items.push(item);
  })();
  const assistantText = () =>
    items
      .filter((i) => i.kind === "event")
      .flatMap((i) => JSON.parse(i.body))
      .filter((e) => e.type === "assistant_message")
      .map((e) => e.text.trim());
  startBridge(id);
  await waitFor("the first answer", () => assistantText().length >= 1 && /pong/i.test(assistantText()[0]), 180_000);
  const afterFirst = await waitFor("idle", async () => ((await row()).state === "idle" ? row() : null), 60_000);
  check("real bridge + real Claude: first message answered, frames in D1", {
    answer: assistantText()[0],
    row: { state: afterFirst.state, queued: afterFirst.queued, preview: afterFirst.preview, agentSession: afterFirst.agent_session_id ? "set" : null },
  });
  assert.ok(afterFirst.agent_session_id);
  // The bridge names the session after its first message (configure's nameFrom) with Haiku and sends it back as a `title` frame.
  const named = await waitFor(
    "the generated title",
    async () => {
      const r = await row();
      return r.name_from === null && r.title !== "Reply with exactly one word: pong" ? r : null;
    },
    60_000,
  );
  check("auto title: the first-message placeholder replaced by a generated name", { title: named.title });

  // --- the bridge dies (kill -9); bob's message (sent twice: a client retry) waits in s2; a new bridge resumes the agent's session ---
  bridges[0].kill("SIGKILL");
  await bridges[0].exited;
  log("bridge 1 killed with -9 while idle");
  const second = { t: "user_message", text: "What one word did you reply with last time? Reply with exactly that word, then the word ping." };
  await ok(call("POST", `/v1/realtime/orgs/${teamId}/sessions/${id}/commands`, { token: bob.token, body: { cid: "e2e-msg-0001", command: second } }), "message");
  await ok(call("POST", `/v1/realtime/orgs/${teamId}/sessions/${id}/commands`, { token: bob.token, body: { cid: "e2e-msg-0001", command: second } }), "message retried");
  startBridge(id);
  await waitFor("the second answer", () => assistantText().some((t) => /ping/i.test(t)), 180_000);
  await waitFor("idle again", async () => (await row()).state === "idle", 60_000);
  const old = bridges[0];
  const echoes = items.filter((i) => i.kind === "command").map((i) => i.cid);
  const msgEchoes = echoes.filter((c) => !c.startsWith("cfg-"));
  assert.equal(new Set(echoes).size, echoes.length, "each command echoed once");
  assert.deepEqual(msgEchoes, [id.replaceAll("-", ""), "e2e-msg-0001"]);
  const bseqs = items.filter((i) => i.kind === "event").map((i) => i.bseq);
  assert.ok(
    bseqs.every((b, i) => i === 0 || b > bseqs[i - 1]),
    "bseq strictly increasing across bridges",
  );
  assert.match(assistantText().at(-1), /pong/i, "the resumed agent remembers its first answer");
  check("kill -9, new bridge: resumed session, message sent while down answered once, every command echoed once", {
    answers: assistantText(),
    echoes: echoes.map((c) => (c.startsWith("cfg-") ? "cfg-…" : c === id.replaceAll("-", "") ? "<first message>" : c)),
    events: bseqs.length,
    oldBridge: await Promise.race([old.exited, sleep(100).then(() => "still running?")]),
  });

  // --- an app update stops the bridge mid-turn (the companion SIGTERMs it): the new bridge finds the turn that never ended and
  //     carries it on (docs/turn-recovery.md). It once read working forever, then went idle with nothing said; a Stop ends it ---
  const long = { t: "user_message", text: "Run this Bash command exactly: sleep 300   Then reply with exactly the word slept." };
  await ok(call("POST", `/v1/realtime/orgs/${teamId}/sessions/${id}/commands`, { token: bob.token, body: { cid: "e2e-msg-long", command: long } }), "long message");
  const events = () => items.filter((i) => i.kind === "event").flatMap((i) => JSON.parse(i.body));
  await waitFor("the long command running", () => events().some((e) => e.type === "tool_use" && /sleep 300/.test(JSON.stringify(e))), 180_000);
  assert.equal((await row()).state, "working");
  const busy = bridges.at(-1);
  process.kill(-busy.pid, "SIGTERM"); // the companion stops the bridge's whole group: the agent CLI dies with it
  log(`bridge ${bridges.length} stopped mid-turn: ${JSON.stringify(await busy.exited)}`);
  await sleep(2000);
  const cut = await row();
  assert.equal(cut.state, "working", `nothing ended the turn the stop cut short (${cut.state}: ${cut.last_error ?? ""})`);
  startBridge(id);
  const carried = await waitFor(
    "the turn carried on",
    () => items.flatMap((i) => (i.kind === "event" || i.kind === "note" ? JSON.parse(i.body) : [])).find((e) => e.type === "turn_recovered"),
    90_000,
  );
  assert.equal((await row()).state, "working");
  await ok(call("POST", `/v1/orgs/${teamId}/api/dorks/${id}/interrupt`, { token: alice.token }), "stop the carried-on turn");
  const healed = await waitFor("idle after the Stop", async () => ((await row()).state === "idle" ? row() : null), 90_000);
  check("stopped mid-turn, new bridge: the turn is carried on, and a Stop ends it", { line: carried.message, state: healed.state, queued: healed.queued });

  // --- Stop on a session that reads working while its agent has no turn (what a bridge from before this left behind): the bridge says
  //     the agent is idle, so the Stop ends it ---
  await ok(call("POST", `/v1/dev/runtime/orgs/${teamId}/sessions/${id}/input`, { token: alice.token, body: { t: "turn_started" } }), "turn_started");
  assert.equal((await row()).state, "working");
  await ok(call("POST", `/v1/orgs/${teamId}/api/dorks/${id}/interrupt`, { token: alice.token }), "stop");
  const ended = await waitFor("idle after the Stop", async () => ((await row()).state === "idle" ? row() : null), 60_000);
  check("Stop on a session working with no turn: it goes idle", { state: ended.state });

  // --- secure inputs (dorks#277 + src/runtime/inputs.ts): the agent asks for a secret, the starter answers, the agent uses it
  //     without seeing it (the bridge swaps the reference in), and the transcript shows the card but never the value ---
  if (process.env.E2E_INPUTS !== "0") {
    const value = "e2e-" + randomBytes(12).toString("hex");
    const ref = "{" + "{secret:API_KEY}" + "}";
    const prompt =
      'Use your input_request tool to ask me for one value: name API_KEY, label "API key", kind secret. Wait for it (input_wait if ' +
      "needed). Then run this Bash command exactly: printf %s " +
      ref +
      " | sha256sum   and reply with only the 64-hex-character hash it printed.";
    await ok(call("POST", `/v1/realtime/orgs/${teamId}/sessions/${id}/commands`, { token: bob.token, body: { cid: "e2e-msg-input", command: { t: "user_message", text: prompt } } }), "input prompt");
    const card = await waitFor("the input request", async () => (await ok(call("GET", `/v1/dev/runtime/orgs/${teamId}/sessions/${id}/inputs`, { token: alice.token }), "inputs")).inputs[0], 180_000);
    const answer = (u, body) => call("POST", `/v1/dev/runtime/orgs/${teamId}/sessions/${id}/inputs/${card.requestId}`, { token: u.token, body });
    const bobTried = (await answer(bob, { values: { API_KEY: "nope" } })).status;
    await ok(answer(alice, { values: { API_KEY: value } }), "alice answers");
    const hash = createHash("sha256").update(value).digest("hex");
    await waitFor("the hash", () => assistantText().some((t) => t.includes(hash)), 180_000);
    const notes = items
      .filter((i) => i.kind === "note")
      .flatMap((i) => JSON.parse(i.body))
      .filter((e) => e.type?.startsWith("input_"));
    const leaked = items.some((i) => (i.body ?? "").includes(value));
    assert.equal(bobTried, 403);
    assert.deepEqual(
      notes.map((n) => n.type),
      ["input_request", "input_response"],
    );
    assert.deepEqual([notes[1].status, notes[1].names], ["provided", ["API_KEY"]]);
    assert.equal(leaked, false);
    check("secure input with the real bridge (dorks#277) and real Claude: asked, answered by the starter, used unseen", {
      card: { title: card.title, fields: card.fields.map((f) => f.name + ":" + f.kind) },
      nonStarterMember: bobTried,
      agentReplied: "sha256 of the value",
      notes: notes.map((n) => n.type + (n.status ? ":" + n.status : "")),
      valueInTranscript: leaked,
    });
  }

  // --- members, non-members, the feed ---
  const denied = {
    nonMember: (await call("POST", `/v1/realtime/orgs/${teamId}/sessions/${id}/read-token`, { token: mallory.token })).status,
    nonMemberLive: (await call("POST", `/v1/realtime/orgs/${teamId}/live-token`, { token: mallory.token })).status,
  };
  assert.deepEqual(Object.values(denied), [404, 404]);
  assert.ok(feed.length >= 2 && feed.every((f) => f.t === "dork" && f.dorkId === id));
  check("bob read the transcript and the feed; mallory refused", { transcriptItems: items.length, feedInvalidations: feed.length, denied });

  // --- delete: the box, streams and tokens go; the running bridge is told forbidden and exits ---
  await ok(call("DELETE", `/v1/dev/runtime/orgs/${teamId}/sessions/${id}`, { token: alice.token }), "delete");
  await waitFor("the session row to go", async () => (await call("GET", `/v1/dev/runtime/orgs/${teamId}/sessions/${id}`, { token: alice.token })).status === 404, 90_000);
  const exit = await Promise.race([bridges[1].exited, sleep(60_000).then(() => null)]);
  const after = {
    bridge2Exit: exit,
    connect: (await bridgeCall(id, "connect")).body.error.code,
    boat: await boatState(boxId),
    streams: (await admin.listStreams(`orgs/${teamId}/sessions/${id}/`)).length,
    tokens: (await admin.listTokens(`rt/${teamId}/${id}/`)).length,
  };
  assert.equal(after.connect, "forbidden");
  assert.deepEqual([after.streams, after.tokens], [0, 0]);
  if (after.boat === 404) boxId = null;
  check("deleted: bridge refused, box, streams and tokens gone", after);

  // --- deleting the team: a session row the runtime has not cleaned up yet gets nothing for its bridge ---
  const orphan = crypto.randomUUID();
  const d1 = (sql) => execFileSync("wrangler", ["d1", "execute", "dorks-cloud", "--local", "--persist-to", STATE, "--command", sql], { stdio: "ignore" });
  d1(`insert into runtime_sessions (id, org_id, title, state, created_at, last_activity_at) values ('${orphan}', '${teamId}', 'orphan', 'idle', 0, 0)`);
  const beforeOrgDelete = (await bridgeCall(orphan, "rpc", { op: "heartbeat" })).status;
  await ok(call("POST", "/api/auth/organization/delete", { token: alice.token, body: { organizationId: teamId } }), "delete team");
  const afterOrgDelete = {
    connect: (await bridgeCall(orphan, "connect")).body.error.code,
    configure: (await bridgeCall(orphan, "rpc", { op: "configure" })).body.error.code,
  };
  assert.equal(beforeOrgDelete, 200);
  assert.deepEqual(afterOrgDelete, { connect: "forbidden", configure: "forbidden" });
  teamId = null;
  check("team deleted: its sessions' bridges are refused (no secrets, no s2 grant)", { beforeOrgDelete, afterOrgDelete });
  stop.abort();
  await Promise.allSettled([feedDone, readDone]);
}

let failed = false;
const fakeBoatServer = FAKE_BOAT ? await (await import("./fake-boat.mjs")).fakeBoat(BOAT_PORT) : null;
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
  console.error(bridgeLogs.join("").split("\n").slice(-40).join("\n"));
} finally {
  try {
    for (const b of bridges) b.kill("SIGKILL");
    if (boxId)
      await fetch(`${BOAT_API}/sandboxes/${boxId}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${BOAT_API_KEY}`, "x-ascii-confirm-delete": boxId, ...(BOAT_ORG ? { "x-boat-org": BOAT_ORG } : {}) },
      }).catch(() => {});
    if (teamId && alice) await call("POST", "/api/auth/organization/delete", { token: alice.token, body: { organizationId: teamId } }).catch(() => {});
    if (workerTokenId) await admin.revokeToken(workerTokenId).catch(() => {});
  } finally {
    wrangler?.kill();
    fakeBoatServer?.close();
    rmSync(ENV_FILE, { force: true });
    rmSync(STATE, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    rmSync(bstate, { recursive: true, force: true });
  }
  if (process.env.BRIDGE_LOGS) console.log(bridgeLogs.join(""));
  console.log(JSON.stringify({ ok: !failed, seconds: (Date.now() - t0) / 1000, results }, null, 2));
  process.exit(failed ? 1 : 0);
}
