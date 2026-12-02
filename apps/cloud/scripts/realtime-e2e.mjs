// The realtime layer end to end against the REAL s2.dev, through the real Worker (wrangler dev --local, started here):
// a simulated bridge writes, two members of a team read over SSE, a third user (another org) tries to get in.
// Checks: reconnect mid-stream without loss or duplicates, a cross-org token refused, an expired token refused, a duplicate
// append after a lost acknowledgement and after a bridge crash deduped, each command delivered once, and cleanup.
//
//   S2_ADMIN_TOKEN=... node scripts/realtime-e2e.mjs
//   doppler run -p dorks-cloud -c dev -- sh -c 'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN S2_TEST_BASIN=$S2_BASIN S2_TEST_CIPHER=1 node scripts/realtime-e2e.mjs'
//
// S2_ADMIN_TOKEN needs basin create/delete (unless S2_TEST_BASIN is given) and token issue/revoke. From it the script issues
// the Worker's own token with the least-privilege scope docs/realtime.md recommends, so the run also proves that scope is
// enough. S2_TEST_BASIN: use this existing basin (its streams under orgs/<test orgs>/ are deleted after); otherwise a
// throwaway basin dorks-rt-e2e-<random> is created and deleted. S2_TEST_CIPHER=1: the basin has (or, if created here, gets)
// stream_cipher aegis-256, and the Worker gets a KEK. Costs a fraction of a cent per run. Never prints a token.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { BridgeWriter, FencedError } from "../src/realtime/bridge.ts";
import { SessionReader } from "../src/realtime/reader.ts";
import { S2, S2Error } from "../src/realtime/s2.ts";
import { sessionStreams } from "../src/realtime/names.ts";
import { Assembler } from "../src/realtime/records.ts";

const ADMIN = process.env.S2_ADMIN_TOKEN;
if (!ADMIN) throw new Error("S2_ADMIN_TOKEN is required");
const PORT = Number(process.env.E2E_PORT ?? 8788);
const BASE = `http://localhost:${PORT}`;
const OWN_BASIN = !process.env.S2_TEST_BASIN;
const BASIN = process.env.S2_TEST_BASIN || `dorks-rt-e2e-${randomBytes(4).toString("hex")}`;
const CIPHER = process.env.S2_TEST_CIPHER === "1";
const ENV_FILE = ".dev.vars.e2e";
// A fresh local state per run: Better Auth's JWKS in D1 is encrypted with this run's random BETTER_AUTH_SECRET.
const STATE = `.wrangler/e2e-state-${randomBytes(4).toString("hex")}`;
const t0 = Date.now();
const log = (msg) => console.log(`[${String(Date.now() - t0).padStart(6)} ms] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, detail) => (results.push({ name, ...detail }), log(`PASS ${name} ${JSON.stringify(detail)}`));

const admin = new S2({ token: ADMIN, basin: BASIN });
let workerTokenId = null;
let wrangler = null;
const orgsToDelete = [];

async function retry(fn, what, tries = 20) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= tries || !(e instanceof S2Error) || ![404, 409, 503].includes(e.status)) throw e;
      log(`waiting for ${what} (${e.code})`);
      await sleep(1000);
    }
  }
}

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
  const { user } = await res.json();
  return { token: res.headers.get("set-auth-token"), id: user.id, email };
}

async function main() {
  // --- s2: the basin and the Worker's least-privilege token ---
  if (OWN_BASIN) {
    await admin.ensureBasin({
      create_stream_on_append: false,
      create_stream_on_read: false,
      default_stream_config: { storage_class: "express" },
      ...(CIPHER ? { stream_cipher: "aegis-256" } : {}),
    });
    log(`created basin ${BASIN}${CIPHER ? " (aegis-256)" : ""}`);
  } else log(`using basin ${BASIN}`);
  workerTokenId = `e2e-worker-${randomBytes(4).toString("hex")}`;
  const workerToken = await admin.issueToken(
    workerTokenId,
    {
      basins: { exact: BASIN },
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
    // It must outlive every token it issues (bridge tokens: 1 h): s2 refuses a longer expiry with permission_denied.
    new Date(Date.now() + 3 * 60 * 60_000),
  );
  log("issued the Worker's scoped token (basin exact, streams orgs/*, tokens rt/*, 3 h)");

  // --- the Worker ---
  const kek = CIPHER ? randomBytes(32).toString("base64") : "";
  const vars = readFileSync(".dev.vars.example", "utf8")
    .replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${randomBytes(32).toString("base64")}`)
    .replace(/^BETTER_AUTH_URL=.*$/m, `BETTER_AUTH_URL=${BASE}`)
    .replace(/^S2_.*$/gm, "");
  writeFileSync(ENV_FILE, `${vars}\nS2_ACCESS_TOKEN=${workerToken}\nS2_BASIN=${BASIN}\nS2_EVENTS_RETENTION_DAYS=1\n${kek ? `S2_ENCRYPTION_KEK=${kek}\n` : ""}`, { mode: 0o600 });
  if (
    await fetch(BASE + "/").then(
      () => true,
      () => false,
    )
  )
    throw new Error(`port ${PORT} is already in use (a leftover wrangler dev?)`);
  execFileSync("wrangler", ["d1", "migrations", "apply", "dorks-cloud", "--local", "--persist-to", STATE], { stdio: "ignore" });
  wrangler = spawn("wrangler", ["dev", "--local", "--port", String(PORT), "--persist-to", STATE, "--env-file", ENV_FILE], {
    stdio: ["ignore", "pipe", "pipe"],
    // Only the env file configures the Worker: no S2_* from this shell (e.g. the admin token) reaches it.
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("S2_"))), WRANGLER_SEND_METRICS: "false" },
  });
  globalThis.wlog = "";
  wrangler.stdout.on("data", (d) => (globalThis.wlog += d));
  wrangler.stderr.on("data", (d) => (globalThis.wlog += d));
  for (let i = 0; ; i++) {
    if (
      await fetch(BASE + "/").then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    if (i > 150) throw new Error("wrangler dev did not start:\n" + globalThis.wlog.slice(-2000));
    await sleep(200);
  }
  log(`wrangler dev up on ${BASE}`);

  // --- users: alice and bob in one team, mallory in her own org ---
  const [alice, bob, mallory] = await Promise.all([signUp("alice"), signUp("bob"), signUp("mallory")]);
  const team = await ok(call("POST", "/api/auth/organization/create", { token: alice.token, body: { name: "E2E Team", slug: `e2e-${randomBytes(4).toString("hex")}` } }), "create team");
  const inv = await ok(call("POST", "/api/auth/organization/invite-member", { token: alice.token, body: { email: bob.email, role: "member", organizationId: team.id } }), "invite");
  await ok(call("POST", "/api/auth/organization/accept-invitation", { token: bob.token, body: { invitationId: inv.id } }), "accept");
  const orgs = await ok(call("GET", "/v1/orgs", { token: mallory.token }), "mallory orgs");
  const malloryOrg = orgs[0].id;
  orgsToDelete.push(team.id, malloryOrg);
  const ORG = team.id;
  // A runtime session (src/runtime): its row, its streams and its first command (the instructions). Without a Boat key its
  // create job fails, which leaves the row and the streams: all this test needs, since the bridge is played here.
  const SESSION = (await ok(call("POST", `/v1/dev/runtime/orgs/${ORG}/sessions`, { token: alice.token, body: { instructions: "e2e" } }), "start session")).id;
  const START_CID = SESSION.replaceAll("-", "");
  log(`team ${ORG} (alice owner, bob member), mallory's org ${malloryOrg}, session ${SESSION}`);

  // --- the bridge connects (what the org runtime does when it starts the sandbox) ---
  let lostAcks = 0;
  const flakyFetch = async (url, init) => {
    const res = await fetch(url, init);
    if (lostAcks > 0 && init?.method === "POST" && String(url).endsWith("events/records")) {
      lostAcks--;
      await res.arrayBuffer();
      throw new TypeError("fetch failed (simulated: the acknowledgement was lost)");
    }
    return res;
  };
  const connect = async () => {
    const g = await ok(call("POST", `/v1/dev/realtime/orgs/${ORG}/sessions/${SESSION}/bridge`), "bridge connect");
    const s2 = new S2({ token: g.token, basin: g.basin, basinUrl: g.basinUrl, encryptionKey: g.encryptionKey ?? undefined, fetch: flakyFetch });
    const w = await BridgeWriter.open({
      s2,
      streams: g.streams,
      fence: g.fence,
      refreshToken: async () => (await ok(call("POST", `/v1/dev/realtime/orgs/${ORG}/sessions/${SESSION}/bridge-token`), "bridge token")).token,
    });
    return { g, w, s2 };
  };
  const b1 = await connect();
  assert.equal(b1.w.lastBseq, 0);
  check("bridge connected", { fence: "set", tokenScope: "append+read+check-tail on " + b1.g.streams.prefix, encrypted: !!b1.g.encryptionKey });

  // --- two members read over SSE; alice's connection is dropped every 150 items ---
  const grantFor = (user) => async () => ok(call("POST", `/v1/realtime/orgs/${ORG}/sessions/${SESSION}/read-token`, { token: user.token }), "read token");
  const readers = { alice: new SessionReader({ grant: grantFor(alice) }), bob: new SessionReader({ grant: grantFor(bob) }) };
  const seen = { alice: [], bob: [] };
  const stop = new AbortController();
  const reading = Object.entries(readers).map(async ([who, r]) => {
    for await (const item of r.items(stop.signal)) {
      seen[who].push(item);
      if (who === "alice" && seen.alice.length % 150 === 0) r.dropConnection();
    }
  });

  // --- events: 600 small, one of ~700 KB (3 parts), with a lost acknowledgement in the middle ---
  const ev = (n) => ({ bseq: n, body: JSON.stringify({ type: "assistant", n, text: `line ${n}` }) });
  const big = { bseq: 301, body: JSON.stringify({ type: "tool_result", output: "x".repeat(700_000) }) };
  for (let n = 1; n <= 300; n += 50) await b1.w.append(Array.from({ length: 50 }, (_, i) => ev(n + i)));
  lostAcks = 1;
  await b1.w.append([big, ...Array.from({ length: 49 }, (_, i) => ev(302 + i))]);
  check("lost acknowledgement retried without a duplicate", { retries: b1.w.stats.retries, dedupedRetries: b1.w.stats.dedupedRetries });
  assert.equal(b1.w.stats.dedupedRetries, 1);

  // --- commands: bob sends a message (and his client retries it), the bridge consumes it, then crashes ---
  const cmd = (user, cid, command) => ok(call("POST", `/v1/realtime/orgs/${ORG}/sessions/${SESSION}/commands`, { token: user.token, body: { cid, command } }), "command");
  await cmd(bob, "e2e-cmd-0001", { t: "message", text: "hello" });
  await cmd(bob, "e2e-cmd-0001", { t: "message", text: "hello" });
  await cmd(alice, "e2e-cmd-0002", { t: "interrupt" });
  const delivered = [];
  const cmdStop = new AbortController();
  for await (const c of b1.w.commands(cmdStop.signal)) {
    if (c.cid === START_CID) {
      await b1.w.ack(c); // the session's instructions, sent by startSession
      continue;
    }
    delivered.push(c.cid);
    if (delivered.length === 2) break; // the sandbox dies with e2e-cmd-0002 delivered but not acked
    await b1.w.ack(c);
    await b1.w.append(Array.from({ length: 50 }, (_, i) => ev(351 + i)));
  }

  // --- a new bridge: the old one is fenced out, the new one resumes after event 400 and command 1 ---
  const b2 = await connect();
  await assert.rejects(b1.w.append([ev(401)]), FencedError);
  assert.equal(b2.w.lastBseq, 400);
  await b2.w.append(Array.from({ length: 450 }, (_, i) => ev(1 + i))); // it resends all it has: 1..400 dropped, 401..450 written
  for await (const c of b2.w.commands(cmdStop.signal)) {
    delivered.push(c.cid); // e2e-cmd-0002 again: redelivered, not lost
    await b2.w.ack(c);
    break;
  }
  await cmd(alice, "e2e-cmd-0002", { t: "interrupt" }); // a late retry
  await cmd(bob, "e2e-cmd-0003", { t: "message", text: "again" });
  for await (const c of b2.w.commands(cmdStop.signal)) {
    delivered.push(c.cid);
    await b2.w.ack(c);
    break;
  }
  await b2.w.append(Array.from({ length: 150 }, (_, i) => ev(451 + i)));
  await b2.w.flush();
  assert.deepEqual(delivered, ["e2e-cmd-0001", "e2e-cmd-0002", "e2e-cmd-0002", "e2e-cmd-0003"]);
  check("bridge crash: old bridge fenced (412), resend deduped; the unacked command redelivered, duplicates by cid skipped", {
    resumedAfterBseq: 400,
    delivered,
  });

  // --- readers caught up: 600 events + 3 command echoes, in order, exactly once, for both ---
  const want = 600 + 4;
  for (let i = 0; i < 300 && (seen.alice.length < want || seen.bob.length < want); i++) await sleep(100);
  const shape = (items) => items.map((i) => (i.kind === "command" ? i.cid : i.bseq));
  assert.deepEqual(shape(seen.alice), shape(seen.bob));
  const bseqs = seen.alice.filter((i) => i.kind === "event").map((i) => i.bseq);
  assert.deepEqual(
    bseqs,
    Array.from({ length: 600 }, (_, i) => i + 1),
  );
  assert.equal(seen.alice.find((i) => i.bseq === 301).body, big.body);
  assert.deepEqual(
    seen.alice.filter((i) => i.kind === "command").map((i) => i.cid),
    [START_CID, "e2e-cmd-0001", "e2e-cmd-0002", "e2e-cmd-0003"],
  );
  const echoAt = shape(seen.alice).indexOf("e2e-cmd-0001");
  check("two members read everything once, in order, across reconnects", {
    items: seen.alice.length,
    aliceConnections: readers.alice.stats.connections,
    bobConnections: readers.bob.stats.connections,
    bigEventBytes: big.body.length,
    firstCommandEchoedAfterBseq: shape(seen.alice)[echoAt - 1],
  });
  assert.ok(readers.alice.stats.connections >= 4);

  // --- tenancy: mallory ---
  const denied = await call("POST", `/v1/realtime/orgs/${ORG}/sessions/${SESSION}/read-token`, { token: mallory.token });
  assert.equal(denied.status, 404);
  const deniedCmd = await call("POST", `/v1/realtime/orgs/${ORG}/sessions/${SESSION}/commands`, { token: mallory.token, body: { cid: "e2e-evil-0001", command: {} } });
  assert.equal(deniedCmd.status, 404);
  const own = await ok(call("POST", `/v1/realtime/orgs/${malloryOrg}/live-token`, { token: mallory.token }), "mallory's own token");
  own.stream = own.streams.feed;
  const asMallory = new S2({ token: own.token, basin: BASIN, encryptionKey: own.encryptionKey ?? undefined });
  const victim = sessionStreams(ORG, SESSION);
  const refusals = {};
  for (const [what, p] of Object.entries({
    readOtherOrgEvents: () => asMallory.read(victim.events, { seqNum: 0 }),
    readOtherOrgCommands: () => asMallory.read(victim.commands, { seqNum: 0 }),
    appendOtherOrgCommands: () => asMallory.append(victim.commands, [{ body: "{}" }]),
    appendOwnEvents: () => asMallory.append(own.stream, [{ body: "{}" }]),
    listStreams: () => asMallory.listStreams("orgs/"),
    issueToken: () => asMallory.issueToken(`rt/${malloryOrg}/x`, { streams: { prefix: "" }, ops: ["read"] }, new Date(Date.now() + 60_000)),
  })) {
    try {
      await p();
      refusals[what] = "ALLOWED";
    } catch (e) {
      refusals[what] = e instanceof S2Error ? `${e.status} ${e.code}` : String(e);
    }
  }
  assert.ok(
    Object.values(refusals).every((v) => v !== "ALLOWED"),
    JSON.stringify(refusals),
  );
  check("cross-org: the Worker refuses (404) and s2 refuses mallory's token on org A's streams", { worker: denied.status, s2: refusals });

  // --- a bob token with a 5 s life: an open SSE read past expiry, then a new request ---
  const short = await ok(call("POST", `/v1/dev/realtime/orgs/${ORG}/sessions/${SESSION}/read-token?ttlMs=5000`), "short token");
  const sseAbort = new AbortController();
  const sseRes = await fetch(`${short.url}?seq_num=600&clamp=true`, {
    headers: { authorization: `Bearer ${short.token}`, accept: "text/event-stream", ...(short.encryptionKey ? { "s2-encryption-key": short.encryptionKey } : {}) },
    signal: sseAbort.signal,
  });
  let sseText = "";
  const sseDone = (async () => {
    const dec = new TextDecoder();
    try {
      for await (const chunk of sseRes.body) sseText += dec.decode(chunk);
    } catch {}
  })();
  await sleep(8000);
  await b2.w.append([ev(601)]);
  await sleep(3000);
  sseAbort.abort();
  await sseDone;
  const openPastExpiry = sseText.includes('"b"') && sseText.includes("601");
  const expired = await new S2({ token: short.token, basin: BASIN, encryptionKey: short.encryptionKey ?? undefined }).read(victim.events, { seqNum: 0 }).then(
    () => "ALLOWED",
    (e) => `${e.status} ${e.code}`,
  );
  assert.notEqual(expired, "ALLOWED");
  check("expired token refused", { newRequest: expired, sseOpenedBeforeExpiryStillDelivered: openPastExpiry });

  // --- revocation latency (informational: s2 says up to 10 minutes) ---
  const rev = await ok(call("POST", `/v1/dev/realtime/orgs/${ORG}/sessions/${SESSION}/read-token`), "token to revoke");
  const asRev = new S2({ token: rev.token, basin: BASIN, encryptionKey: rev.encryptionKey ?? undefined });
  await asRev.read(victim.events, { seqNum: 0 }, { count: 1 });
  // An SSE read opened with this token before the revocation: does it keep delivering?
  const revSse = new AbortController();
  const revRes = await fetch(`${rev.url}?seq_num=601&clamp=true`, {
    headers: { authorization: `Bearer ${rev.token}`, accept: "text/event-stream", ...(rev.encryptionKey ? { "s2-encryption-key": rev.encryptionKey } : {}) },
    signal: revSse.signal,
  });
  let revText = "";
  const revDone = (async () => {
    const dec = new TextDecoder();
    try {
      for await (const chunk of revRes.body) revText += dec.decode(chunk);
    } catch {}
  })();
  const ids = await admin.listTokens(`rt/${ORG}/${SESSION}/r.`);
  const t = Date.now();
  await Promise.all(ids.map((x) => admin.revokeToken(x.id)));
  let revokedAfterMs = null;
  while (Date.now() - t < 45_000) {
    const r = await asRev.read(victim.events, { seqNum: 0 }, { count: 1 }).then(
      () => null,
      (e) => e,
    );
    if (r) {
      revokedAfterMs = Date.now() - t;
      break;
    }
    await sleep(3000);
  }
  await b2.w.append([ev(602)]);
  await sleep(3000);
  revSse.abort();
  await revDone;
  const openPastRevocation = revText.includes('"602"') || /"b","602"/.test(revText);
  check("revocation (informational)", {
    revokedTokens: ids.length,
    newRequestsRefusedAfterMs: revokedAfterMs ?? "still accepted after 45 s",
    sseOpenedBeforeRevocationStillDelivered: openPastRevocation,
  });

  stop.abort();
  cmdStop.abort();
  await Promise.allSettled(reading);

  // --- the org's live streams: bob follows feed and presence; mallory is refused ---
  const liveGrant = (user, which) => async () => {
    const g = await ok(call("POST", `/v1/realtime/orgs/${ORG}/live-token`, { token: user.token }), "live token");
    return { token: g.token, expiresAt: g.expiresAt, url: g.urls[which], encryptionKey: g.encryptionKey };
  };
  const liveStop = new AbortController();
  const got = { feed: [], presence: [] };
  const live = ["feed", "presence"].map(async (which) => {
    const r = new SessionReader({ raw: true, fromTimestamp: Date.now() - 60_000, grant: liveGrant(bob, which) });
    for await (const item of r.items(liveStop.signal)) got[which].push(JSON.parse(item.body));
  });
  await sleep(1500);
  await ok(call("POST", `/v1/dev/realtime/orgs/${ORG}/feed`, { body: { t: "dork", dorkId: SESSION } }), "feed");
  await ok(call("POST", `/v1/realtime/orgs/${ORG}/presence`, { token: alice.token, body: { sessionId: SESSION } }), "presence");
  for (let i = 0; i < 100 && (!got.feed.length || !got.presence.length); i++) await sleep(100);
  liveStop.abort();
  await Promise.allSettled(live);
  // dispatch (src/runtime/lifecycle.ts) also invalidates after each transition of the session (its create job failing here)
  assert.ok(got.feed.length >= 1 && got.feed.every((f) => f.t === "dork" && f.dorkId === SESSION), JSON.stringify(got.feed));
  assert.equal(got.presence[0].by, alice.id);
  const liveDenied = await call("POST", `/v1/realtime/orgs/${ORG}/live-token`, { token: mallory.token });
  assert.equal(liveDenied.status, 404);
  const malLive = await ok(call("POST", `/v1/realtime/orgs/${malloryOrg}/live-token`, { token: mallory.token }), "mallory live");
  const malS2 = new S2({ token: malLive.token, basin: BASIN, encryptionKey: malLive.encryptionKey ?? undefined });
  const liveRefused = await malS2.read(`orgs/${ORG}/live/feed`, { seqNum: 0 }).then(
    () => "ALLOWED",
    (e) => `${e.status} ${e.code}`,
  );
  const liveAppend = await malS2.append(malLive.streams.feed, [{ body: "{}" }]).then(
    () => "ALLOWED",
    (e) => `${e.status} ${e.code}`,
  );
  assert.ok(liveRefused !== "ALLOWED" && liveAppend !== "ALLOWED");
  check("org feed and presence: members read both with one read-only token; another org refused", {
    feed: got.feed.length + " invalidations",
    presenceBy: got.presence[0].by === alice.id ? "alice" : got.presence[0].by,
    worker: liveDenied.status,
    s2: { readOtherOrgFeed: liveRefused, appendOwnFeed: liveAppend },
  });

  // --- cleanup through the Worker ---
  const delSession = await ok(call("DELETE", `/v1/dev/realtime/orgs/${ORG}/sessions/${SESSION}`), "delete session");
  // The team is deleted the way an owner does it (Better Auth); its afterDeleteOrganization hook cleans s2.
  const before = (await admin.listStreams(`orgs/${ORG}/`)).length;
  await ok(call("POST", "/api/auth/organization/delete", { token: alice.token, body: { organizationId: ORG } }), "delete team");
  orgsToDelete.splice(orgsToDelete.indexOf(ORG), 1);
  const teamStreamsLeft = (await admin.listStreams(`orgs/${ORG}/`)).length;
  const teamTokensLeft = (await admin.listTokens(`rt/${ORG}/`)).length;
  assert.equal(teamStreamsLeft, 0);
  assert.equal(teamTokensLeft, 0);
  const delMallory = await ok(call("DELETE", `/v1/dev/realtime/orgs/${malloryOrg}`), "delete org");
  orgsToDelete.splice(0);
  const left = (await admin.listStreams("orgs/")).filter((n) => n.startsWith(`orgs/${ORG}/`) || n.startsWith(`orgs/${malloryOrg}/`));
  check("cleanup", {
    session: delSession,
    teamDeletedViaBetterAuth: { streamsBefore: before, streamsLeft: teamStreamsLeft, tokensLeft: teamTokensLeft },
    malloryOrg: delMallory,
    streamsLeft: left.length,
  });
}

// Never leave a wrangler dev behind (it would hold the port with a revoked token).
process.on("exit", () => wrangler?.kill());
process.on("unhandledRejection", (e) => {
  console.error("unhandled", e);
  wrangler?.kill();
});
let failed = false;
try {
  await main();
} catch (e) {
  failed = true;
  console.error("FAIL", e);
  console.error("--- wrangler dev log (tail) ---\n" + String(globalThis.wlog ?? "").slice(-3000));
} finally {
  try {
    for (const o of orgsToDelete) await fetch(`${BASE}/v1/dev/realtime/orgs/${o}`, { method: "DELETE" }).catch(() => {});
    if (workerTokenId) await admin.revokeToken(workerTokenId).catch(() => {});
    if (OWN_BASIN)
      await admin.deleteBasin().then(
        () => log(`deleted basin ${BASIN}`),
        (e) => log(`could not delete basin: ${e.message}`),
      );
  } finally {
    wrangler?.kill();
    rmSync(ENV_FILE, { force: true });
    rmSync(STATE, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ ok: !failed, basin: BASIN, encrypted: CIPHER, seconds: (Date.now() - t0) / 1000, results }, null, 2));
  process.exit(failed ? 1 : 0);
}
