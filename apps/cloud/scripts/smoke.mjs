// End-to-end check of the relay against a running "wrangler dev --local" (DEV_PASSWORD_SIGNIN=1 in .dev.vars).
// Plays the phone (several users), a fake Mac, and a team server checking the relay's x-dorks-actor JWT. Teams
// need a paid DEV_PLAN (teams in .dev.vars.example); on local it checks that invitations are refused. Usage: node scripts/smoke.mjs [base URL, default http://localhost:8787]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import WebSocket from "ws";
import { fakeBoat } from "./fake-boat.mjs";

const BASE = process.argv[2] ?? "http://localhost:8787";
const t0 = Date.now();
const log = (msg) => console.log(`[${String(Date.now() - t0).padStart(5)} ms] ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, path, { token, body, headers = {}, signal, redirect } = {}) {
  const res = await fetch(BASE + path, {
    method,
    signal,
    redirect,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined && !(body instanceof Uint8Array) ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
  });
  return res;
}
const json = async (res) => ({ status: res.status, body: await res.json() });

const users = {}; // session token -> { id, email }
const authHeaders = { "expo-origin": "dorks://" };

async function signUp(name) {
  const email = `${name}-${crypto.randomUUID().slice(0, 8)}@smoke.test`;
  // The app's Better Auth Expo client sends its scheme as expo-origin; the server's expo plugin turns it into Origin.
  const res = await call("POST", "/api/auth/sign-up/email", {
    body: { email, password: "smoke-password-123", name },
    headers: { "expo-origin": "dorks://" },
  });
  assert.equal(res.status, 200, await res.clone().text());
  const token = res.headers.get("set-auth-token");
  assert.ok(token, "bearer plugin returns set-auth-token");
  const { user } = await res.json();
  users[token] = { id: user.id, email: user.email };
  return token;
}

// --- The actor JWT: what a team server does with x-dorks-actor (verify against the JWKS, never trust the relay). ---
let jwks;
async function verifyActor(token) {
  jwks ??= (await json(await call("GET", "/api/auth/jwks"))).body;
  const [h, p, s] = token.split(".");
  const header = JSON.parse(Buffer.from(h, "base64url"));
  assert.equal(header.alg, "EdDSA");
  const jwk = jwks.keys.find((k) => k.kid === header.kid);
  assert.ok(jwk, "kid is in the JWKS");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "Ed25519" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("Ed25519", key, Buffer.from(s, "base64url"), Buffer.from(`${h}.${p}`));
  if (!valid) return null;
  const claims = JSON.parse(Buffer.from(p, "base64url"));
  const now = Date.now() / 1000;
  assert.ok(claims.exp > now && claims.exp - now <= 15 * 60, "short-lived");
  assert.equal(claims.iss, BASE);
  return claims;
}
const actorOf = (frame) => frame.headers["x-dorks-actor"];

// --- A fake Mac: answers req frames like apps/server's cloud link would. ---
function connectMac(macToken) {
  const ws = new WebSocket(BASE.replace(/^http/, "ws") + "/v1/mac/connect", {
    headers: { authorization: `Bearer ${macToken}` },
    closeTimeout: 250,
  });
  const mac = { ws, requests: [], cancels: [], closed: null };
  const send = (frame) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(frame));
  const chunk = (id, text) => send({ t: "chunk", id, data: Buffer.from(text).toString("base64") });
  ws.on("message", async (raw) => {
    const frame = JSON.parse(raw.toString());
    if (frame.t === "cancel") return mac.cancels.push(frame.id);
    if (frame.t !== "req") return;
    mac.requests.push(frame);
    const { id, method, path } = frame;
    if (path.startsWith("/api/live")) {
      send({ t: "head", id, status: 200, headers: { "content-type": "text/event-stream" } });
      const forever = path.includes("forever");
      for (let i = 0; forever || i < 4; i++) {
        if (mac.cancels.includes(id) || ws.readyState !== WebSocket.OPEN) return;
        chunk(id, `data: ${JSON.stringify(i === 0 ? { t: "hello", now: Date.now() } : { t: "dorks", i })}\n\n`);
        await sleep(600);
      }
      return send({ t: "end", id });
    }
    if (method === "DELETE" && path.startsWith("/api/dorks/d1/queue/")) {
      send({ t: "head", id, status: 204, headers: {} });
      return send({ t: "end", id });
    }
    if (method === "POST" && path === "/api/slow") {
      await sleep(1500);
      send({ t: "head", id, status: 200, headers: { "content-type": "application/json" } });
      chunk(id, "{}");
      return send({ t: "end", id });
    }
    if (method === "GET" && path.startsWith("/api/dorks")) {
      send({ t: "head", id, status: 200, headers: { "content-type": "application/json" } });
      chunk(id, JSON.stringify([{ id: "d1", title: "Fix the flaky test", state: "idle" }]));
      return send({ t: "end", id });
    }
    if (method === "POST" && path === "/api/images") {
      const bytes = Buffer.from(frame.body ?? "", "base64");
      send({ t: "head", id, status: 200, headers: { "content-type": "application/json" } });
      chunk(id, JSON.stringify({ size: bytes.length, first: bytes[0], last: bytes.at(-1) }));
      return send({ t: "end", id });
    }
    send({ t: "head", id, status: 403, headers: { "content-type": "application/json" } });
    chunk(id, JSON.stringify({ error: { code: "forbidden", message: "Not on the relay allowlist" } }));
    send({ t: "end", id });
  });
  // Like the real Mac, ping every 25 s: the relay closes a socket silent for 70 s (src/relay.ts alarm), which a run slowed
  // past that (a loaded machine) hit at the upload burst below: every upload answered 503 offline instead of 429.
  const pinger = setInterval(() => send({ t: "ping" }), 25_000).unref();
  ws.on("close", (code) => {
    clearInterval(pinger);
    mac.closed = code;
  });
  return new Promise((resolve, reject) => {
    ws.on("open", () => resolve(mac));
    ws.on("unexpected-response", (_req, res) => reject(new Error(`upgrade refused: ${res.statusCode}`)));
    ws.on("error", reject);
  });
}
// Local workerd delivers the close frame at once but ends the TCP connection ~10 s later, and ws reports the close
// code only then. closeTimeout (above) drops the socket 250 ms after the closing handshake instead, so the close code
// (taken from the server's close frame) arrives without that wait.
const waitFor = async (what, check, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (check()) return;
  throw new Error(`timed out waiting for ${what}`);
};

// --- Accounts and pairing ---
const alice = await signUp("alice");
const bob = await signUp("bob");
log("signed up two users with email + password; bearer session tokens received");

const aliceOrgs = (await json(await call("GET", "/v1/orgs", { token: alice }))).body;
assert.equal(aliceOrgs.length, 1);
assert.equal(aliceOrgs[0].personal, true);
assert.equal(aliceOrgs[0].role, "owner");
assert.equal(aliceOrgs[0].active, true);
const alicePersonal = aliceOrgs[0].id;
log(`GET /v1/orgs -> one personal org, owner, active (plan ${aliceOrgs[0].plan})`);

const start = await json(await call("POST", "/v1/pair/start", { body: { name: "Smoke Mac" } }));
assert.equal(start.status, 200);
assert.match(start.body.code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
log(`pair/start -> code issued, expires in ${Math.round((start.body.expiresAt - Date.now()) / 60000)} min`);

const poll = () => call("POST", "/v1/pair/poll", { body: { pollToken: start.body.pollToken } }).then(json);
assert.deepEqual((await poll()).body, { status: "pending" });
log("pair/poll -> pending");

assert.equal((await call("POST", "/v1/pair/claim", { body: { code: start.body.code } })).status, 401);
const typed = start.body.code.replace("-", "").toLowerCase();
const claim = await json(await call("POST", "/v1/pair/claim", { token: alice, body: { code: typed } }));
assert.equal(claim.status, 200, JSON.stringify(claim.body));
assert.equal(claim.body.name, "Smoke Mac");
assert.equal(claim.body.orgId, alicePersonal);
const macId = claim.body.macId;
log(`pair/claim (lower case, no dash) as alice -> mac ${macId.slice(0, 8)}; without a session -> 401`);
assert.equal((await call("POST", "/v1/pair/claim", { token: bob, body: { code: start.body.code } })).status, 404);
log("second claim of the same code (bob) -> 404");

const claimed = await poll();
assert.equal(claimed.body.status, "claimed");
assert.equal(claimed.body.macId, macId);
assert.equal(claimed.body.orgId, alicePersonal);
const macToken = claimed.body.macToken;
assert.equal((await poll()).status, 404);
log("pair/poll -> claimed with the mac token and orgId (alice's personal org), once; next poll -> 404");

const whoami = await json(await call("PATCH", "/v1/mac", { token: macToken, body: {} }));
assert.deepEqual(whoami.body, {
  macId,
  name: "Smoke Mac",
  orgId: alicePersonal,
  kind: "mac",
  pairedBy: { id: users[alice].id, name: "alice", email: users[alice].email },
});
assert.equal((await call("PATCH", "/v1/mac", { token: "nope", body: {} })).status, 401);
log("PATCH /v1/mac with the Mac token -> its org, kind and pairedBy (alice); a bad token -> 401");

// --- Relay ---
const offline = await json(await call("GET", `/v1/macs/${macId}/api/dorks`, { token: alice }));
assert.equal(offline.status, 503);
assert.equal(offline.body.error.code, "offline");
log("relay before the Mac connects -> 503 offline");

let mac = await connectMac(macToken);
log("fake Mac connected over WebSocket");

const macs = await json(await call("GET", "/v1/macs", { token: alice }));
assert.equal(macs.body.length, 1);
assert.equal(macs.body[0].online, true);
assert.equal(macs.body[0].kind, "mac");
assert.equal(macs.body[0].orgId, alicePersonal);
assert.deepEqual(macs.body[0].org, { id: alicePersonal, name: "Personal", logo: null, personal: true });
assert.equal(macs.body[0].role, "owner");
assert.deepEqual((await json(await call("GET", "/v1/macs", { token: bob }))).body, []);
log(`GET /v1/macs -> ${JSON.stringify(macs.body.map(({ name, online }) => ({ name, online })))}; bob sees []`);

const dorks = await json(
  await call("GET", `/v1/macs/${macId}/api/dorks?archived=0&access_token=${alice}`, {
    token: alice,
    headers: { accept: "application/json", cookie: "secret=1", "x-extra": "nope" },
  }),
);
assert.equal(dorks.status, 200);
assert.equal(dorks.body[0].title, "Fix the flaky test");
const seen = mac.requests.at(-1);
assert.equal(seen.path, "/api/dorks?archived=0");
const { "x-dorks-actor": actor, ...crossed } = seen.headers;
assert.deepEqual(crossed, { accept: "application/json" });
const aliceClaims = await verifyActor(actor);
assert.deepEqual(
  { sub: aliceClaims.sub, email: aliceClaims.email, org: aliceClaims.org, role: aliceClaims.role },
  { sub: users[alice].id, email: users[alice].email, org: alicePersonal, role: "owner" },
);
const [ah, ap, as] = actor.split(".");
const forged = Buffer.from(JSON.stringify({ ...aliceClaims, sub: users[bob].id })).toString("base64url");
assert.equal(await verifyActor(`${ah}.${forged}.${as}`), null);
log(`x-dorks-actor verified against /api/auth/jwks: ${JSON.stringify({ name: aliceClaims.name, role: aliceClaims.role, plan: aliceClaims.plan })}; a forged sub fails`);
log(`GET /api/dorks relayed -> 200 ${JSON.stringify(dorks.body)}; Mac saw path "${seen.path}" headers ${JSON.stringify(Object.keys(seen.headers))}`);

const image = new Uint8Array(3 * 1024 * 1024).map((_, i) => i % 251);
const upload = await json(await call("POST", `/v1/macs/${macId}/api/images`, { token: alice, body: image, headers: { "content-type": "image/png" } }));
assert.deepEqual(upload.body, { size: image.length, first: 0, last: image.at(-1) });
log(`POST /api/images with a 3 MB body -> the Mac decoded ${upload.body.size} bytes intact`);

const noContent = await call("DELETE", `/v1/macs/${macId}/api/dorks/d1/queue/q1`, { token: alice });
assert.equal(noContent.status, 204);
assert.equal(await noContent.text(), "");
log("DELETE answered 204 by the Mac -> 204 with no body reaches the phone");

// Uploads count toward the 64 in flight while their bodies are still being read.
const before = mac.requests.length;
const burst = await Promise.all(
  Array.from({ length: 70 }, () =>
    call("POST", `/v1/macs/${macId}/api/slow`, { token: alice, body: new Uint8Array(256 * 1024), headers: { "content-type": "application/octet-stream" } }).then((r) => r.status),
  ),
);
const forwarded = mac.requests.length - before;
assert.ok(forwarded <= 64, `at most 64 forwarded, got ${forwarded}`);
assert.equal(burst.filter((s) => s === 429).length, 70 - forwarded);
log(`70 concurrent uploads -> ${forwarded} reached the Mac, ${70 - forwarded} answered 429`);

const refused = await json(await call("PUT", `/v1/macs/${macId}/api/settings`, { token: alice, body: {} }));
assert.equal(refused.status, 403);
log(`PUT /api/settings -> the Mac's 403 ${refused.body.error.code} passes through`);

// SSE streams chunk by chunk.
const live = await call("GET", `/v1/macs/${macId}/api/live`, { token: alice, headers: { accept: "text/event-stream" } });
assert.equal(live.headers.get("content-type"), "text/event-stream");
const arrivals = [];
const decoder = new TextDecoder();
for await (const part of live.body) {
  arrivals.push(Date.now());
  log(`  /api/live chunk: ${decoder.decode(part).trim()}`);
}
assert.ok(arrivals.length >= 4, "one chunk per message");
assert.ok(arrivals.at(-1) - arrivals[0] > 1500, "chunks arrive over time, not buffered");
log(`/api/live streamed ${arrivals.length} chunks over ${arrivals.at(-1) - arrivals[0]} ms, then ended`);

// The phone closing an SSE stream cancels it on the Mac.
const abort = new AbortController();
const endless = await call("GET", `/v1/macs/${macId}/api/live?forever=1`, { token: alice, signal: abort.signal });
const reader = endless.body.getReader();
await reader.read();
const liveId = mac.requests.at(-1).id;
abort.abort();
await waitFor("cancel frame", () => mac.cancels.includes(liveId));
log('phone aborted an open /api/live -> the Mac got {t: "cancel"} for it');

// Ownership.
const foreign = await json(await call("GET", `/v1/macs/${macId}/api/dorks`, { token: bob }));
assert.equal(foreign.status, 403);
assert.equal((await call("DELETE", `/v1/macs/${macId}`, { token: bob })).status, 403);
log("bob on alice's Mac (relay and DELETE) -> 403");

// A newer socket replaces the older one.
const second = await connectMac(macToken);
await waitFor("4000 close", () => mac.closed === 4000);
log("a second Mac socket replaced the first (closed with 4000)");
mac = second;

// Offline once the socket closes.
mac.ws.close(1000);
await waitFor("Mac close", () => mac.closed !== null);
await sleep(200);
const gone = await json(await call("GET", `/v1/macs/${macId}/api/dorks`, { token: alice }));
assert.equal(gone.status, 503);
log("Mac socket closed -> relay answers 503 offline");

// Revocation from the phone closes the socket with 4401 and kills the token.
mac = await connectMac(macToken);
assert.deepEqual((await json(await call("DELETE", `/v1/macs/${macId}`, { token: alice }))).body, {});
await waitFor("4401 close", () => mac.closed === 4401);
await assert.rejects(connectMac(macToken), /401/);
assert.deepEqual((await json(await call("GET", "/v1/macs", { token: alice }))).body, []);
log("DELETE /v1/macs/:id -> socket closed with 4401, token refused (401), Mac gone from the list");

// The Mac can unpair itself too.
const start2 = (await json(await call("POST", "/v1/pair/start", { body: {} }))).body;
await call("POST", "/v1/pair/claim", { token: alice, body: { code: start2.code } });
const token2 = (await json(await call("POST", "/v1/pair/poll", { body: { pollToken: start2.pollToken } }))).body.macToken;
mac = await connectMac(token2);
assert.equal((await call("DELETE", "/v1/mac", { token: token2 })).status, 200);
await waitFor("4401 close", () => mac.closed === 4401);
log("DELETE /v1/mac with the Mac token -> 4401, unpaired");

// --- Teams ---
const authPost = (path, token, body) => call("POST", "/api/auth" + path, { token, body, headers: authHeaders }).then(json);
const carol = await signUp("carol");
const dave = await signUp("dave");

const personalDelete = await authPost("/organization/delete", alice, { organizationId: alicePersonal });
assert.equal(personalDelete.status, 400, JSON.stringify(personalDelete.body));
log("deleting a personal org -> 400");

const team = await authPost("/organization/create", alice, { name: "Smoke Team", slug: `smoke-${crypto.randomUUID().slice(0, 8)}` });
assert.equal(team.status, 200, JSON.stringify(team.body));
const teamId = team.body.id;
const created = (await json(await call("GET", "/v1/orgs", { token: alice }))).body.find((o) => o.id === teamId);
assert.deepEqual([created.role, created.personal, created.active, created.servers], ["owner", false, true, []]);
const ent = await json(await call("GET", `/v1/orgs/${teamId}/entitlements`, { token: alice }));
assert.equal(ent.status, 200);
assert.equal(ent.body.members, 1);
assert.deepEqual([created.runtime, created.cloudAvailable, ent.body.orgRuntime], ["cloud", true, true]);
assert.deepEqual(Object.keys(ent.body).sort(), [
  "cloudCredit",
  "includedMinutes",
  "maxConcurrentSandboxes",
  "memberLimit",
  "members",
  "orgRuntime",
  "overage",
  "periodEnd",
  "plan",
  "prodlike",
  "trial",
  "usedMinutes",
]);
assert.deepEqual(Object.keys(ent.body.overage).sort(), ["capCents", "enabled", "spentCents"]);
assert.equal((await call("GET", `/v1/orgs/${teamId}/entitlements`, { token: bob })).status, 404);
log(`alice created "Smoke Team" (organization/create) -> she is its owner, it is active, no servers yet; entitlements ${JSON.stringify(ent.body)}; bob (not a member) -> 404`);

const plugins = `/v1/orgs/${teamId}/api/mcp-servers`;
assert.deepEqual((await json(await call("GET", plugins, { token: alice }))).body, []);
assert.equal((await call("GET", plugins, { token: bob })).status, 404);

const invite = (email) => authPost("/organization/invite-member", alice, { email, role: "member", organizationId: teamId });
if (ent.body.memberLimit < 3) {
  const refusedInvite = await invite(users[bob].email);
  assert.equal(refusedInvite.status, 403);
  assert.equal(refusedInvite.body.code, "MEMBER_LIMIT_REACHED");
  log(`plan ${ent.body.plan} is for ${ent.body.memberLimit} person: inviting bob -> 403 MEMBER_LIMIT_REACHED. Set DEV_PLAN=teams for the team checks.`);
  for (const name of ["Free Mac One", "Free Mac Two"]) {
    const pair = await json(await call("POST", "/v1/pair/start", { body: { name } }));
    assert.equal(pair.status, 200);
    const claim = await json(await call("POST", "/v1/pair/claim", { token: alice, body: { code: pair.body.code, orgId: teamId } }));
    assert.equal(claim.status, 200);
    assert.equal(claim.body.orgId, teamId);
  }
  const paired = (await json(await call("GET", "/v1/orgs", { token: alice }))).body.find((o) => o.id === teamId);
  assert.deepEqual([paired.runtime, paired.cloudAvailable, paired.servers.map((m) => m.name)], ["cloud", true, ["Free Mac One", "Free Mac Two"]]);
  log("Free workspace: two paired Macs and cloud access in the same organization");
} else {
  const bobInvite = await invite(users[bob].email);
  assert.equal(bobInvite.status, 200, JSON.stringify(bobInvite.body));
  const carolInvite = await invite(users[carol].email);
  assert.equal(carolInvite.status, 200);
  const room = ent.body.memberLimit - 3; // alice plus two open invitations
  // The fillers stay under the limit, so they can go in parallel; the over-limit invite below is sent after all of them.
  const fillers = await Promise.all(Array.from({ length: room }, (_, i) => invite(`filler${i}-${crypto.randomUUID().slice(0, 6)}@smoke.test`)));
  for (const res of fillers) assert.equal(res.status, 200);
  const overLimit = await invite(users[dave].email);
  assert.equal(overLimit.status, 403);
  assert.equal(overLimit.body.code, "MEMBER_LIMIT_REACHED");
  assert.match(overLimit.body.message, /fair-use/);
  log(`invited bob, carol and ${room} more; at the fair-use limit of ${ent.body.memberLimit} (members + open invitations) inviting dave -> 403 MEMBER_LIMIT_REACHED "${overLimit.body.message}"`);

  const wrongRecipient = await authPost("/organization/accept-invitation", carol, { invitationId: bobInvite.body.id });
  assert.equal(wrongRecipient.status, 403);
  const accepted = await authPost("/organization/accept-invitation", bob, { invitationId: bobInvite.body.id });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  log("carol accepting bob's invitation -> 403; bob accepts his -> member");

  assert.deepEqual((await json(await call("GET", plugins, { token: bob }))).body, []);
  assert.equal((await call("PUT", `${plugins}/notes`, { token: bob, body: { transport: "stdio", command: "notes" } })).status, 403);
  assert.equal((await call("POST", `${plugins}/notes/oauth`, { token: bob, body: {} })).status, 403);
  log("MCP plugins: owner and member can read, an outsider sees 404 and member writes are refused");

  const members = (await json(await call("GET", `/api/auth/organization/list-members?organizationId=${teamId}`, { token: bob }))).body.members;
  assert.deepEqual(members.map((m) => m.role).sort(), ["member", "owner"]);
  const bobMember = members.find((m) => m.userId === users[bob].id);
  log(`list-members (as bob) -> ${members.map((m) => `${m.user.name}:${m.role}`).join(", ")}`);

  // Pairing into the team: an owner/admin only.
  const teamStart = (await json(await call("POST", "/v1/pair/start", { body: { name: "Team Server" } }))).body;
  const bobClaim = await call("POST", "/v1/pair/claim", { token: bob, body: { code: teamStart.code, orgId: teamId } });
  assert.equal(bobClaim.status, 403);
  const teamClaim = await json(await call("POST", "/v1/pair/claim", { token: alice, body: { code: teamStart.code, orgId: teamId } }));
  assert.equal(teamClaim.body.orgId, teamId);
  const teamMacId = teamClaim.body.macId;
  const teamToken = (await json(await call("POST", "/v1/pair/poll", { body: { pollToken: teamStart.pollToken } }))).body.macToken;
  const teamMac = await connectMac(teamToken);
  log("pairing into the team: bob (member) -> 403, alice (owner) -> attached to the team");

  const bobMacs = (await json(await call("GET", "/v1/macs", { token: bob }))).body;
  assert.deepEqual(
    bobMacs.map((m) => ({ id: m.id, org: m.org.name, personal: m.org.personal, role: m.role, online: m.online })),
    [{ id: teamMacId, org: "Smoke Team", personal: false, role: "member", online: true }],
  );
  // Creating the team made it alice's active org: a claim without orgId lands there.
  assert.equal((await json(await call("GET", "/v1/orgs", { token: alice }))).body.find((o) => o.active)?.id, teamId);
  const activeStart = (await json(await call("POST", "/v1/pair/start", { body: { name: "Active Org Mac" } }))).body;
  const activeClaim = await json(await call("POST", "/v1/pair/claim", { token: alice, body: { code: activeStart.code } }));
  assert.equal(activeClaim.body.orgId, teamId);
  assert.equal((await call("DELETE", `/v1/macs/${activeClaim.body.macId}`, { token: alice })).status, 200);
  const personalStart = (await json(await call("POST", "/v1/pair/start", { body: { name: "Alice's Mac" } }))).body;
  await call("POST", "/v1/pair/claim", { token: alice, body: { code: personalStart.code, orgId: alicePersonal } });
  log("a claim without orgId attaches to the active org (the new team); with orgId, to that org");
  const switcher = (await json(await call("GET", "/v1/orgs", { token: alice }))).body;
  for (const o of switcher) {
    assert.deepEqual(Object.keys(o).sort(), ["active", "cloudAvailable", "id", "logo", "name", "personal", "plan", "role", "runtime", "servers", "slug"]);
    assert.equal(o.cloudAvailable, true);
    for (const s of o.servers) assert.deepEqual(Object.keys(s).sort(), ["kind", "lastSeenAt", "macId", "name", "online"]);
  }
  assert.equal(switcher.find((o) => !o.personal).servers[0].macId, teamMacId);
  assert.deepEqual(
    switcher.map((o) => ({ name: o.name, personal: o.personal, role: o.role, runtime: o.runtime, servers: o.servers.map((s) => [s.name, s.kind, s.online]) })),
    [
      // Both organizations run on the Worker and list their paired Macs as available machines.
      { name: "Personal", personal: true, role: "owner", runtime: "cloud", servers: [["Alice's Mac", "mac", false]] },
      { name: "Smoke Team", personal: false, role: "owner", runtime: "cloud", servers: [["Team Server", "mac", true]] },
    ],
  );
  const bobSwitcher = (await json(await call("GET", "/v1/orgs", { token: bob }))).body;
  assert.deepEqual(
    bobSwitcher.map((o) => [o.personal, o.role, o.plan, o.servers.length]),
    [
      [true, "owner", ent.body.plan, 0],
      [false, "member", ent.body.plan, 1],
    ],
  );
  log(
    `GET /v1/orgs (the switcher): ${switcher.map((o) => `${o.name} [${o.servers.map((s) => `${s.name}:${s.kind}:${s.online ? "online" : "offline"}`).join(", ")}]`).join("; ")}; bob sees his personal org and the team as member`,
  );
  const aliceMacs = (await json(await call("GET", "/v1/macs", { token: alice }))).body;
  assert.deepEqual(
    aliceMacs.map((m) => m.org.personal),
    [true, false],
    "personal machines first, then team servers",
  );
  log(`GET /v1/macs: bob sees only the team server; alice sees ${aliceMacs.map((m) => `${m.org.name}/${m.name}`).join(", ")}`);

  const bobRelay = await call("GET", `/v1/macs/${teamMacId}/api/dorks`, { token: bob });
  assert.equal(bobRelay.status, 200);
  const bobClaims = await verifyActor(actorOf(teamMac.requests.at(-1)));
  assert.deepEqual({ sub: bobClaims.sub, org: bobClaims.org, role: bobClaims.role }, { sub: users[bob].id, org: teamId, role: "member" });
  assert.equal((await call("DELETE", `/v1/macs/${teamMacId}`, { token: bob })).status, 403);
  log("bob relays to the team server -> 200, actor JWT {sub: bob, org: team, role: member}; bob DELETE -> 403");

  const promoted = await authPost("/organization/update-member-role", alice, { memberId: bobMember.id, role: "admin", organizationId: teamId });
  assert.equal(promoted.status, 200, JSON.stringify(promoted.body));
  await call("GET", `/v1/macs/${teamMacId}/api/dorks`, { token: bob });
  assert.equal((await verifyActor(actorOf(teamMac.requests.at(-1)))).role, "admin");
  log("alice made bob admin -> his next relayed request carries role admin");

  const removed = await authPost("/organization/remove-member", alice, { memberIdOrEmail: bobMember.id, organizationId: teamId });
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal((await call("GET", `/v1/macs/${teamMacId}/api/dorks`, { token: bob })).status, 403);
  assert.deepEqual((await json(await call("GET", "/v1/macs", { token: bob }))).body, []);
  log("alice removed bob -> his relay to the team server -> 403, and it left his /v1/macs");

  const deleted = await authPost("/organization/delete", alice, { organizationId: teamId });
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  await waitFor("4401 close", () => teamMac.closed === 4401);
  await assert.rejects(connectMac(teamToken), /401/);
  log("alice deleted the team -> its server socket closed with 4401, token refused");
}

// --- Self-healing: rows the pre-teams code wrote after migration 0003 (no personal org, Macs with org_id NULL) ---
// Writes to the local D1 directly, so it runs only against a local wrangler dev.
if (/localhost|127\.0\.0\.1/.test(BASE)) {
  const erin = await signUp("erin");
  const erinId = users[erin].id;
  const tokens = [crypto.randomUUID(), crypto.randomUUID()];
  const hash = (t) => createHash("sha256").update(t).digest("hex");
  const q = (s) => s.replace(/'/g, "''");
  const sql = [
    // As if erin signed up under the old code: no personal org, a session without an active org.
    `delete from "member" where "userId" = '${q(erinId)}'`,
    `delete from "organization" where "personalUserId" = '${q(erinId)}'`,
    `update "session" set "activeOrganizationId" = null where "userId" = '${q(erinId)}'`,
    // Two Macs she paired under the old code: org_id NULL.
    ...tokens.map(
      (t, i) => `insert into macs (id, user_id, name, token_hash, created_at) values ('orphan-${i}-${hash(t).slice(0, 8)}', '${q(erinId)}', 'Old Mac ${i}', '${hash(t)}', ${Date.now() + i})`,
    ),
  ].join("; ");
  execFileSync("wrangler", ["d1", "execute", "dorks-cloud", "--local", "--command", sql], { stdio: "ignore" });
  const nulls = () =>
    JSON.parse(execFileSync("wrangler", ["d1", "execute", "dorks-cloud", "--local", "--json", "--command", `select count(*) as n from macs where user_id = '${q(erinId)}' and org_id is null`]))[0]
      .results[0].n;
  assert.equal(nulls(), 2);

  // The Mac-token path heals first: the Mac learns an org (her personal one, created now).
  const healedMac = (await json(await call("PATCH", "/v1/mac", { token: tokens[1], body: {} }))).body;
  assert.ok(healedMac.orgId, "orphan Mac got an org");
  assert.equal(healedMac.pairedBy.id, erinId);
  // The session path: her orgs list shows the personal org, active, with both old Macs in it.
  const erinOrgs = (await json(await call("GET", "/v1/orgs", { token: erin }))).body;
  assert.equal(erinOrgs.length, 1);
  assert.deepEqual([erinOrgs[0].id, erinOrgs[0].personal, erinOrgs[0].active, erinOrgs[0].role], [healedMac.orgId, true, true, "owner"]);
  assert.deepEqual(
    erinOrgs[0].servers.map((s) => s.name),
    ["Old Mac 0", "Old Mac 1"],
  );
  assert.equal(nulls(), 0);
  const orphanMac = await connectMac(tokens[0]);
  orphanMac.ws.close(1000);
  log("pre-teams rows: a user without a personal org and two Macs with org_id NULL -> PATCH /v1/mac and GET /v1/orgs heal them into her new personal org (active); none left NULL");
} else log("skipped the self-healing check (needs the local D1)");

// --- Billing (Stripe test mode, through @better-auth/stripe). One plan, Dorks Teams, monthly or yearly. Needs STRIPE_SECRET_KEY in this
// script's env too (node --env-file=.dev.vars scripts/smoke.mjs), scripts/stripe-setup.mjs run once, and "stripe listen" forwarding
// webhooks to /api/auth/stripe/webhook with its secret in .dev.vars. Without a key it checks billing answers 503.
const waitUntil = async (what, check, ms = 30_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`timed out waiting for ${what}`);
};
const PRODLIKE = { spans: 1_000_000, errors: 1_000, hostedStorageGb: 2, hostedComputeCuHours: 20 };
const OFF = { cloudCredit: false, includedMinutes: 0, usedMinutes: 0, overage: { enabled: false, capCents: 0, spentCents: 0 }, maxConcurrentSandboxes: 0 };
{
  const plans = (await json(await call("GET", "/v1/billing/plans"))).body;
  assert.deepEqual(Object.keys(plans.plans).sort(), ["local", "teams"], "one paid plan");
  assert.deepEqual(
    { ...plans.plans.teams, memberLimit: undefined },
    { name: "Dorks Teams", monthlyCents: 1000, yearlyCents: 9600, memberLimit: undefined, prodlike: PRODLIKE, includedMinutes: 0, maxConcurrentSandboxes: 0 },
  );
  assert.equal(plans.overage, undefined);
  for (const gone of ["cloud-trial", "overage", "usage", "dev-usage", "dev-cloud-trial"])
    assert.equal(
      (await call(gone === "usage" ? "GET" : gone === "overage" ? "PUT" : "POST", `/v1/billing/orgs/${alicePersonal}/${gone}`, { token: alice, ...(gone === "usage" ? {} : { body: {} }) })).status,
      404,
      gone,
    );
  log(`billing plans: ${JSON.stringify(plans.plans.teams)}; the Cloud trial, overage and usage routes are gone (404)`);
}
if (!process.env.STRIPE_SECRET_KEY) {
  assert.equal((await call("POST", `/v1/billing/orgs/${alicePersonal}/checkout`, { token: alice, body: {} })).status, 503);
  log("billing: no STRIPE_SECRET_KEY here -> checkout 503; skipping the Stripe checks");
} else {
  const { default: Stripe } = await import("stripe");
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  assert.match(process.env.STRIPE_SECRET_KEY, /^(sk|rk)_test_/, "the smoke test only runs against Stripe test mode");
  const forged = await call("POST", "/api/auth/stripe/webhook", {
    body: { type: "customer.subscription.deleted" },
    headers: { "stripe-signature": `t=${Math.floor(Date.now() / 1000)},v1=${"0".repeat(64)}` },
  });
  assert.equal(forged.status, 400);
  log("a webhook with a forged Stripe signature -> 400 (constructEventAsync with SubtleCrypto)");
  const teamsPlan = (await json(await call("GET", "/v1/billing/plans"))).body.plans.teams;

  const owner = await signUp("olivia");
  const member = await signUp("max");
  const org = await authPost("/organization/create", owner, { name: "Billing Team", slug: `billing-${crypto.randomUUID().slice(0, 8)}` });
  assert.equal(org.status, 200, JSON.stringify(org.body));
  const orgId = org.body.id;
  const entitlements = async (token = owner) => (await json(await call("GET", `/v1/orgs/${orgId}/entitlements`, { token }))).body;
  assert.deepEqual(await entitlements(), {
    plan: "local",
    memberLimit: 1,
    members: 1,
    orgRuntime: true,
    periodEnd: null,
    trial: null,
    prodlike: { spans: 0, errors: 0, hostedStorageGb: 0, hostedComputeCuHours: 0 },
    ...OFF,
  });
  const localInvite = await authPost("/organization/invite-member", owner, { email: users[member].email, role: "member", organizationId: orgId });
  assert.equal(localInvite.body.code, "MEMBER_LIMIT_REACHED");
  assert.equal((await call("POST", `/v1/billing/orgs/${orgId}/checkout`, { token: member, body: { plan: "teams" } })).status, 404);
  assert.equal((await call("POST", `/v1/billing/orgs/${orgId}/checkout`, { token: owner, body: { plan: "collab" } })).status, 400);
  const cloudRefused = await json(await call("POST", `/v1/billing/orgs/${orgId}/checkout`, { token: owner, body: { plan: "cloud" } }));
  assert.deepEqual([cloudRefused.status, cloudRefused.body.error.message], [400, "Dorks Cloud is no longer offered: subscribe to Dorks Teams"]);
  log(`new team -> local; invite -> 403 "${localInvite.body.message}"; a non-member's checkout -> 404; plan "collab" -> 400; plan "cloud" -> 400`);

  const sessionOf = async (url) => stripe.checkout.sessions.retrieve(url.match(/\/(cs_test_[A-Za-z0-9]+)/)[1], { expand: ["line_items"] });
  // Yearly: the plugin's annual price.
  const yearly = await json(await call("POST", `/v1/billing/orgs/${orgId}/checkout`, { token: owner, body: { plan: "teams", annual: true } }));
  assert.equal(yearly.status, 200, JSON.stringify(yearly.body));
  const csYear = await sessionOf(yearly.body.url);
  assert.deepEqual(
    csYear.line_items.data.map((li) => [li.price.lookup_key, li.price.recurring.interval, li.price.unit_amount]),
    [["dorks_teams_yearly", "year", teamsPlan.yearlyCents]],
  );
  // Monthly (the default): the flat price, quantity 1.
  const checkout = await json(await call("POST", `/v1/billing/orgs/${orgId}/checkout`, { token: owner, body: { plan: "teams" } }));
  assert.equal(checkout.status, 200, JSON.stringify(checkout.body));
  const cs = await sessionOf(checkout.body.url);
  assert.equal(cs.mode, "subscription");
  assert.equal(cs.client_reference_id, orgId);
  assert.equal(cs.allow_promotion_codes, true, "customers can enter promotion codes");
  const lineItems = cs.line_items.data.map((li) => [li.price.lookup_key, li.quantity, String(li.price.unit_amount_decimal)]);
  assert.deepEqual(lineItems, [["dorks_teams_monthly", 1, String(teamsPlan.monthlyCents)]]);
  const customer = await stripe.customers.retrieve(cs.customer);
  assert.equal(customer.metadata.organizationId, orgId);
  log(`checkout teams annual -> dorks_teams_yearly ${teamsPlan.yearlyCents}¢/year; monthly -> ${JSON.stringify(lineItems)}, for the org's own customer ${customer.id}`);

  // Paying on Checkout's hosted page needs a browser; a subscription made with the API for the same customer (as
  // from the Dashboard) goes through the same webhook path: customer.subscription.created -> the plugin's row.
  const pm = await stripe.paymentMethods.attach("pm_card_visa", { customer: customer.id });
  const sub = await stripe.subscriptions.create({ customer: customer.id, default_payment_method: pm.id, items: [{ price: cs.line_items.data[0].price.id, quantity: 1 }] });
  assert.equal(sub.status, "active");
  const onTeams = await waitUntil("teams entitlements", async () => ((await entitlements()).plan === "teams" ? entitlements() : null));
  assert.deepEqual(
    { ...onTeams, periodEnd: undefined },
    { plan: "teams", memberLimit: teamsPlan.memberLimit, members: 1, orgRuntime: true, periodEnd: undefined, trial: null, prodlike: PRODLIKE, ...OFF },
  );
  assert.ok(onTeams.periodEnd > Date.now() + 27 * 86400_000, "a monthly period");
  log(`paid (test card) -> webhook -> ${JSON.stringify(onTeams)}`);

  const inv = await authPost("/organization/invite-member", owner, { email: users[member].email, role: "member", organizationId: orgId });
  assert.equal(inv.status, 200, JSON.stringify(inv.body));
  assert.equal((await authPost("/organization/accept-invitation", member, { invitationId: inv.body.id })).status, 200);
  assert.equal((await entitlements(member)).members, 2);
  log("max joined the Teams org -> members 2 (one flat price, no seats)");

  // Monthly -> yearly, in place (the plugin swaps the price on the same subscription).
  const toYearly = await json(await call("POST", `/v1/billing/orgs/${orgId}/checkout`, { token: owner, body: { plan: "teams", annual: true } }));
  assert.equal(toYearly.status, 200, JSON.stringify(toYearly.body));
  const switched = await waitUntil("yearly in place", async () => {
    const s = await stripe.subscriptions.retrieve(sub.id);
    return s.items.data[0].price.lookup_key === "dorks_teams_yearly" ? s : null;
  });
  assert.equal(switched.items.data.length, 1);
  assert.equal((await entitlements()).plan, "teams");
  log("monthly -> yearly: the same subscription, now on dorks_teams_yearly; still teams");

  const portal = await json(await call("POST", `/v1/billing/orgs/${orgId}/portal`, { token: owner, body: {} }));
  assert.equal(portal.status, 200, JSON.stringify(portal.body));
  assert.match(portal.body.url, /^https:\/\/billing\.stripe\.com\//);
  assert.equal((await call("POST", `/v1/billing/orgs/${orgId}/portal`, { token: member, body: {} })).status, 403);
  log("owner -> customer portal URL; member -> 403");

  await stripe.subscriptions.cancel(sub.id);
  const localAgain = await waitUntil("local after cancel", async () => ((await entitlements()).plan === "local" ? entitlements() : null));
  assert.equal(localAgain.orgRuntime, true);
  assert.equal((await call("GET", `/v1/orgs/${orgId}/api/dorks`, { token: owner })).status, 200);
  assert.equal((await call("GET", `/v1/orgs/${orgId}/api/dorks`, { token: member })).status, 404);
  log("subscription canceled in Stripe -> customer.subscription.deleted -> back to local");
}

// --- Trials (src/billing-trials.ts): Dorks Teams' 14 days. A retired Dorks Cloud subscription reads as Teams.
{
  const plans = (await json(await call("GET", "/v1/billing/plans"))).body;
  assert.deepEqual(plans.trials, { teams: { kind: "teams_days", days: 14, cardRequired: true, convertsAutomatically: true } });
  const owner = await signUp("tina");
  const mkOrg = async (name) => (await authPost("/organization/create", owner, { name, slug: `trial-${crypto.randomUUID().slice(0, 8)}` })).body.id;
  const org = await mkOrg("Trial Team");
  const ent = async (o = org) => (await json(await call("GET", `/v1/orgs/${o}/entitlements`, { token: owner }))).body;
  const trials = async (o = org) => (await json(await call("GET", `/v1/billing/orgs/${o}/trials`, { token: owner }))).body;
  const t0 = await trials();
  assert.deepEqual([Object.keys(t0).sort(), t0.teams.eligible, t0.current], [["current", "teams"], true, null]);
  log(`trials: ${JSON.stringify(plans.trials)}; a new org may start the Teams trial`);

  if (BASE.includes("localhost")) {
    const iso = (ms) => new Date(ms).toISOString();
    const d1 = (sql) => execFileSync("wrangler", ["d1", "execute", "dorks-cloud", "--local", "--command", sql], { stdio: "ignore" });
    // Teams while trialing, as the plugin's webhook writes it: entitlements are Teams with trial {kind: teams_days, endsAt}.
    const teamsOrg = await mkOrg("Teams Trial Team");
    const endsAt = Date.now() + 14 * 86_400_000;
    d1(
      `insert into "subscription" (id, plan, "referenceId", status, "periodStart", "periodEnd", "trialStart", "trialEnd") values ('trial-${teamsOrg}', 'teams', '${teamsOrg}', 'trialing', '${iso(Date.now())}', '${iso(endsAt)}', '${iso(Date.now())}', '${iso(endsAt)}')`,
    );
    const t = await ent(teamsOrg);
    assert.deepEqual([t.plan, t.orgRuntime, t.trial.kind, Math.abs(t.trial.endsAt - endsAt) < 1000], ["teams", true, "teams_days", true]);
    assert.deepEqual([(await trials(teamsOrg)).teams.eligible, (await trials(teamsOrg)).teams.code], [false, "trial_used"]);
    log(`a trialing Teams subscription -> plan teams, trial ${JSON.stringify(t.trial)}; its /trials: teams trial_used`);
    // A Dorks Cloud subscription from before the plan was retired: Teams, with no cloud credit.
    const cloudOrg = await mkOrg("Legacy Cloud Team");
    d1(
      `insert into "subscription" (id, plan, "referenceId", status, "periodStart", "periodEnd") values ('legacy-${cloudOrg}', 'cloud', '${cloudOrg}', 'active', '${iso(Date.now())}', '${iso(endsAt)}')`,
    );
    const legacy = await ent(cloudOrg);
    assert.deepEqual([legacy.plan, legacy.orgRuntime, legacy.cloudCredit, legacy.prodlike.spans], ["teams", true, false, PRODLIKE.spans]);
    const grant = await json(await call("POST", `/v1/dev/cloud-credit/${cloudOrg}/grant`, { body: {} }));
    assert.equal(grant.status, 403, JSON.stringify(grant.body));
    log(`a legacy Dorks Cloud subscription -> plan teams, no cloud credit; a sandbox grant on Dorks' Boat account -> 403 "${grant.body.error.message}"`);
  }
}

if (process.env.STRIPE_SECRET_KEY) {
  // --- The Teams trial through Stripe (test mode): Checkout shows 14 days, once per org and account.
  const { default: Stripe } = await import("stripe");
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
  const owner = await signUp("tess");
  const tessId = users[owner].id;
  const mkOrg = async (token, name) => (await authPost("/organization/create", token, { name, slug: `strial-${crypto.randomUUID().slice(0, 8)}` })).body.id;
  const ent = async (o, token = owner) => (await json(await call("GET", `/v1/orgs/${o}/entitlements`, { token }))).body;
  const checkout = (o, body, token = owner) => call("POST", `/v1/billing/orgs/${o}/checkout`, { token, body }).then(json);
  const sessionOf = (u) => stripe.checkout.sessions.retrieve(u.match(/\/(cs_test_[A-Za-z0-9]+)/)[1], { expand: ["line_items"] });

  const a = await mkOrg(owner, "Teams Trial A");
  const ca = await checkout(a, { plan: "teams", trial: true });
  assert.equal(ca.status, 200, JSON.stringify(ca.body));
  assert.deepEqual(ca.body.trial, { kind: "teams_days", days: 14 });
  const csA = await sessionOf(ca.body.url);
  assert.deepEqual([csA.mode, csA.amount_total, csA.payment_method_collection, csA.allow_promotion_codes], ["subscription", 0, "always", true]);
  log(`teams checkout -> trial {teams_days, 14}; Stripe Checkout ${csA.id.slice(0, 16)}… is due $0 today, card always collected`);
  const customerA = csA.customer;
  const pmA = await stripe.paymentMethods.attach("pm_card_visa", { customer: customerA });
  const teamsPrice = csA.line_items.data[0].price.id;
  const subA = await stripe.subscriptions.create({
    customer: customerA,
    default_payment_method: pmA.id,
    items: [{ price: teamsPrice, quantity: 1 }],
    trial_period_days: 14,
    metadata: { referenceId: a, userId: tessId },
  });
  assert.equal(subA.status, "trialing");
  const trialing = await waitUntil("teams trial entitlements", async () => {
    const e = await ent(a);
    return e.plan === "teams" && e.trial ? e : null;
  });
  assert.equal(trialing.trial.kind, "teams_days");
  assert.ok(Math.abs(trialing.trial.endsAt - subA.trial_end * 1000) < 1000);
  log(`trialing subscription -> entitlements plan teams, orgRuntime ${trialing.orgRuntime}, trial ${JSON.stringify(trialing.trial)}`);
  const recorded = await waitUntil("trial recorded", async () => {
    const t = (await json(await call("GET", `/v1/billing/orgs/${a}/trials`, { token: owner }))).body;
    return t.teams.eligible ? null : t;
  });
  assert.equal(recorded.teams.code, "trial_used");

  const b = await mkOrg(owner, "Teams Trial B");
  const refused = await checkout(b, { plan: "teams", trial: true });
  assert.deepEqual([refused.status, refused.body.error.code], [409, "trial_used"]);
  const paid = await checkout(b, { plan: "teams" });
  assert.equal(paid.body.trial, null);
  assert.equal((await sessionOf(paid.body.url)).amount_total, 1000);
  log(`tess's second org: trial: true -> 409 "${refused.body.error.message}"; plain checkout -> no trial, $10.00 due`);
  // Two checkouts open at once could both trial: the webhook ends the second one at once.
  const customerB = (await sessionOf(paid.body.url)).customer;
  const pmB = await stripe.paymentMethods.attach("pm_card_visa", { customer: customerB });
  const subB = await stripe.subscriptions.create({
    customer: customerB,
    default_payment_method: pmB.id,
    items: [{ price: teamsPrice, quantity: 1 }],
    trial_period_days: 14,
    metadata: { referenceId: b, userId: tessId },
  });
  const ended = await waitUntil("second trial ended", async () => {
    const s = await stripe.subscriptions.retrieve(subB.id);
    return s.status === "active" ? s : null;
  });
  assert.equal(ended.trial_end <= Math.ceil(Date.now() / 1000), true);
  log("a second trialing subscription for tess (a race past the checkout check) -> the webhook ended its trial at once (active, charged)");
  await stripe.subscriptions.cancel(subA.id);
  await stripe.subscriptions.cancel(subB.id);
}

// --- The org runtime (src/runtime, docs/org-runtime.md): org secrets, and a session's lifecycle through D1, the Queue and back.
// Needs ORG_SECRETS_KEK for the secrets (CI sets one). The create job is refused (the team has no
// Boat key here), which is what this checks: the refusal travels from the Queue consumer into the session. scripts/automations-e2e.mjs
// runs real sandboxes.
{
  const owner = await signUp("rita");
  const outsider = await signUp("olga");
  const team = await authPost("/organization/create", owner, { name: "Runtime Team", slug: `smoke-rt-${crypto.randomUUID().slice(0, 8)}` });
  assert.equal(team.status, 200, JSON.stringify(team.body));
  const org = team.body.id;
  const S = `/v1/orgs/${org}/runtime/secrets`;
  const plan = (await json(await call("GET", `/v1/orgs/${org}/entitlements`, { token: owner }))).body.plan;
  const put = await json(await call("PUT", `${S}/BOAT_ORG`, { token: owner, body: { value: "smoke-secret-value" } }));
  if (put.status === 503) log("runtime secrets: ORG_SECRETS_KEK not set -> 503 not_configured (CI sets one)");
  else {
    assert.equal(put.status, 200, JSON.stringify(put.body));
    const listed = await json(await call("GET", S, { token: owner }));
    assert.deepEqual(
      listed.body.secrets.map((s) => s.name),
      ["BOAT_ORG"],
    );
    assert.ok(!JSON.stringify(listed.body).includes("smoke-secret-value"), "values never leave the Worker");
    assert.equal((await call("PUT", `${S}/bad-name`, { token: owner, body: { value: "x" } })).status, 400);
    assert.equal((await call("GET", S, { token: outsider })).status, 404);
    assert.equal((await call("PUT", `${S}/BOAT_ORG`, { token: outsider, body: { value: "x" } })).status, 404);
    assert.equal((await call("DELETE", `${S}/BOAT_ORG`, { token: owner })).status, 200);
    assert.equal((await call("DELETE", `${S}/BOAT_ORG`, { token: owner })).status, 404);
    log("runtime secrets: set, listed by name only (value never returned), bad name 400, outsider 404, deleted");

    // Connect Boat (src/runtime/boatAuth.ts): the sign-in's token is not a secret anyone sets by hand; the sign-in itself starts
    // only for an owner or admin, and only with the OAuth app's secret on this server (503 not_configured without it).
    assert.equal((await call("PUT", `${S}/BOAT_OAUTH`, { token: owner, body: { value: "{}" } })).status, 400);
    assert.equal((await call("POST", `/v1/orgs/${org}/api/boat/sign-in`, { token: outsider, body: {} })).status, 404);
    const boat = await json(await call("POST", `/v1/orgs/${org}/api/boat/sign-in`, { token: owner, body: { returnTo: "https://evil.example/x" } }));
    if (boat.status === 503) assert.equal(boat.body.error.code, "not_configured");
    else {
      assert.equal(boat.status, 200, JSON.stringify(boat.body));
      const u = new URL(boat.body.boatSignIn.url);
      assert.deepEqual([u.searchParams.get("code_challenge_method"), new URL(u.searchParams.get("redirect_uri")).pathname], ["S256", "/v1/boat/callback"]);
      const settings = await json(await call("GET", `/v1/orgs/${org}/api/settings`, { token: owner }));
      assert.deepEqual([settings.body.boatKey, settings.body.boatSignIn], [false, { state: "signed_out" }]);
      const cb = await call("GET", `/v1/boat/callback?state=${u.searchParams.get("state")}&error=access_denied`, { redirect: "manual" });
      assert.equal(cb.status, 400, "no returnTo (evil.example was dropped): a page, not a redirect");
      assert.equal((await call("GET", `/v1/boat/callback?state=${u.searchParams.get("state")}&code=x`)).status, 400, "a state works once");
    }
    assert.equal((await call("DELETE", `/v1/orgs/${org}/api/boat/sign-in`, { token: owner })).status, 200);
    // The base snapshot (src/runtime/baseSnapshot.ts): nobody sets one. Once Boat is connected, the checklist's "Prepare Boat" is done
    // (baseSnapshotId and GET /api/snapshot name Dorks' published snapshot, never its share code); a pasted one overrides it.
    {
      const A = `/v1/orgs/${org}/api`;
      const before = (await json(await call("GET", `${A}/snapshot`, { token: owner }))).body;
      assert.deepEqual([before.state, before.snapshot, before.cannotBuildReason], ["none", null, "Connect Boat first."]);
      assert.equal((await json(await call("GET", `${A}/settings`, { token: owner }))).body.baseSnapshotId, null);
      assert.equal((await call("PUT", `${A}/settings`, { token: owner, body: { boatKey: "boat_smoke_key" } })).status, 200);
      const snap = (await json(await call("GET", `${A}/snapshot`, { token: owner }))).body;
      const view = (await json(await call("GET", `${A}/settings`, { token: owner }))).body;
      if (snap.state === "none") assert.match(snap.cannotBuildReason, /not available on this server/); // a deployment without BOAT_BASE_SHARE
      else {
        assert.deepEqual([snap.state, snap.managed, snap.canBuild, view.baseSnapshotId], ["ready", true, false, snap.snapshot]);
        assert.ok(!/bsh_/.test(JSON.stringify([snap, view])), "the share code never reaches the app");
        assert.ok(!/BOAT_SNAPSHOT/.test(JSON.stringify(snap)), "no BOAT_SNAPSHOT in what users see");
        // Settings › Base snapshot saves the field as shown: Dorks' name is no override.
        assert.equal((await call("PUT", `${A}/settings`, { token: owner, body: { baseSnapshotId: snap.snapshot } })).status, 200);
        assert.ok(!(await json(await call("GET", S, { token: owner }))).body.secrets.some((s) => s.name === "BOAT_SNAPSHOT"));
        assert.equal((await call("PUT", `${A}/settings`, { token: owner, body: { baseSnapshotId: "my-own-base" } })).status, 200);
        const own = (await json(await call("GET", `${A}/snapshot`, { token: owner }))).body;
        assert.deepEqual([own.state, own.snapshot, own.managed], ["ready", "my-own-base", false]);
        assert.equal((await call("PUT", `${A}/settings`, { token: owner, body: { baseSnapshotId: "" } })).status, 200);
        assert.equal((await json(await call("GET", `${A}/snapshot`, { token: owner }))).body.snapshot, snap.snapshot);
      }
      assert.equal((await call("PUT", `${A}/settings`, { token: owner, body: { boatKey: "" } })).status, 200);
      log(
        `base snapshot: none before Boat; ${snap.state === "ready" ? `ready on connect (${snap.snapshot}, managed, nothing to build), no share code shown; a pasted one overrides, Dorks' name or "" clears it` : "no BOAT_BASE_SHARE here"}`,
      );
    }
    log(
      `connect boat: BOAT_OAUTH not settable (400), outsider 404, sign-in ${boat.status === 503 ? "503 without the OAuth app's secret" : "PKCE link, state used once, foreign returnTo dropped"}, disconnect 200`,
    );
  }

  // The Verification's setup (src/prodlike/setup.ts) without Neon: what a team sees before connecting, and who may do what.
  if (plan === "local") {
    const A = `/v1/orgs/${org}/api`;
    assert.equal((await json(await call("GET", `${A}/prodlike/data`, { token: owner }))).body.allowed, false);
    assert.equal((await call("POST", `${A}/prodlike/data/neon/connect`, { token: owner, body: {} })).status, 403);
    assert.equal((await call("GET", `${A}/automations`, { token: owner })).status, 403);
    log("Free workspace: Verification and hosted automations require Teams");
  } else if (put.status === 200) {
    const T = `/v1/orgs/${org}/api/prodlike/data`;
    const v = await json(await call("GET", T, { token: owner }));
    assert.equal(v.status, 200, JSON.stringify(v.body));
    assert.equal(v.body.allowed, true);
    assert.deepEqual([v.body.mode, v.body.neon.connected, v.body.productions, v.body.refresh], [null, false, 0, null]);
    assert.ok(!("source" in v.body), "production is per build, not on the org's view");
    assert.equal((await call("GET", T, { token: outsider })).status, 404, "another org's member sees nothing");
    const noOauth = await json(await call("POST", `${T}/neon/connect`, { token: owner, body: {} }));
    assert.equal(noOauth.status, v.body.neon.oauthAvailable ? 200 : 503);
    assert.equal((await call("PUT", `${T}/neon`, { token: owner, body: { apiKey: "not a key!" } })).status, 400);
    // A build's production (per build): 404 for a build that is not this org's; a Neon project before connecting Neon is refused.
    assert.equal((await call("GET", `${T}/build/nope`, { token: owner })).status, 404);
    const B = (await json(await call("POST", `/v1/orgs/${org}/api/builds`, { token: owner, body: { name: `Prodlike ${Date.now()}` } }))).body.id;
    const pv = await json(await call("GET", `${T}/build/${B}`, { token: owner }));
    assert.deepEqual([pv.status, pv.body.state, pv.body.source], [200, "none", null]);
    assert.equal((await call("GET", `${T}/build/${B}`, { token: outsider })).status, 404);
    assert.ok([409, 503].includes((await call("PUT", `${T}/build/${B}/source`, { token: owner, body: { projectId: "p1" } })).status));
    assert.equal((await call("POST", `${T}/build/${B}/copies`, { token: owner })).status, 409);
    assert.equal((await call("DELETE", `${T}/build/${B}`, { token: owner })).status, 404);
    assert.equal((await call("DELETE", T, { token: owner })).status, 404);
    // A manual data source must name its scrubbed parent (fail closed): without one boxes would branch from production.
    const noParent = await json(
      await call("PUT", `/v1/orgs/${org}/api/data-source`, {
        token: owner,
        body: { provider: "neon", config: { projectId: "p1", database: "app", role: "dorks_box" }, credential: "neon_smoke_key_0123456789" },
      }),
    );
    assert.equal(noParent.status, 400);
    assert.match(noParent.body.error.message, /parentBranchId is required/);
    log(
      "twin engine: view before setup (no production on it), outsider 404, Neon sign-in 503 without a client, bad key 400, a build's production: none, outsider 404, no source before connecting, copy 409, remove 404; delete 404, data source without a scrubbed parent 400",
    );
    // The month's allowance (src/prodlike/limits.ts): read from prodlike_trace_usage, paused past a limit.
    assert.deepEqual(
      [v.body.allowance.spans, v.body.allowance.errors, v.body.allowance.hosted, v.body.allowance.paused],
      [{ used: 0, limit: 1_000_000 }, { used: 0, limit: 1_000 }, null, { traces: null, data: null }],
    );
    if (BASE.includes("localhost")) {
      const hour = Math.floor(Date.now() / 3_600_000) - 1;
      execFileSync(
        "wrangler",
        [
          "d1",
          "execute",
          "dorks-cloud",
          "--local",
          "--command",
          `insert into prodlike_trace_usage (org_id, hour, spans, errors, recorded_at) values ('${org}', ${hour}, 400000, 12, 0), ('${org}', ${hour - 1}, 650000, 3, 0)`,
        ],
        { stdio: "ignore" },
      );
      const over = (await json(await call("GET", T, { token: owner }))).body.allowance;
      const monthHours = new Date().getUTCDate() === 1 && new Date().getUTCHours() < 2; // the rows may fall in last month
      if (!monthHours) {
        assert.deepEqual([over.spans.used, over.errors.used], [1_050_000, 15]);
        assert.match(over.paused.traces, /This month's 1,000,000 spans for production-like testing are used up.*They resume on/);
        const traces = (await json(await call("GET", `/v1/orgs/${org}/api/prodlike`, { token: owner }))).body;
        assert.equal(traces.allowance.paused.traces, over.paused.traces);
        log(`prodlike allowance: 1,050,000 of 1,000,000 spans -> paused: "${over.paused.traces}"`);
      }
    }
  }

  // MCP servers for the org's sessions (src/runtime/mcp.ts): views carry names, never values; configure gets them sealed-then-opened.
  if (put.status === 200) {
    const M = `/v1/orgs/${org}/api/mcp-servers`;
    const web = await json(
      await call("PUT", `${M}/ctx`, { token: owner, body: { transport: "http", url: "https://mcp.example.com/mcp?key=k-secret", headers: { Authorization: "Bearer h-secret" } } }),
    );
    assert.equal(web.status, 200, JSON.stringify(web.body));
    assert.equal((await call("PUT", `${M}/local`, { token: owner, body: { transport: "stdio", command: "npx", args: ["-y", "srv"], env: { API_KEY: "e-secret" } } })).status, 200);
    const views = (await json(await call("GET", M, { token: owner }))).body;
    assert.deepEqual(
      views.map((v) => v.name),
      ["ctx", "local"],
    );
    assert.equal(views[0].url, "https://mcp.example.com/mcp?…");
    assert.deepEqual(views[0].headerNames, ["Authorization"]);
    assert.ok(!/secret/.test(JSON.stringify(views)), "no value in the views");
    // An edit that sends the redacted URL back and null for the header keeps both saved values.
    assert.equal((await call("PUT", `${M}/ctx`, { token: owner, body: { transport: "http", url: views[0].url, headers: { Authorization: null } } })).status, 200);
    const configs = (await json(await call("GET", `/v1/dev/runtime/orgs/${org}/mcp-configs`, { token: owner }))).body;
    assert.deepEqual(configs[0], { name: "ctx", transport: "http", url: "https://mcp.example.com/mcp?key=k-secret", headers: { Authorization: "Bearer h-secret" } });
    assert.deepEqual(configs[1], { name: "local", transport: "stdio", command: "npx", args: ["-y", "srv"], env: { API_KEY: "e-secret" } });
    assert.equal((await call("PUT", `${M}/Bad Name`, { token: owner, body: { transport: "stdio", command: "x" } })).status, 400);
    assert.equal((await call("PUT", `${M}/dorks`, { token: owner, body: { transport: "stdio", command: "x" } })).status, 400);
    assert.equal((await call("GET", M, { token: outsider })).status, 404);
    assert.equal((await call("DELETE", `${M}/local`, { token: owner })).status, 200);
    assert.equal((await call("DELETE", `${M}/local`, { token: owner })).status, 404);
    log(
      "runtime MCP servers: http (key in URL, header) and stdio (env) saved; views show names and a redacted URL only; an edit with null keeps the token; configure opens them; bad/reserved name 400, outsider 404, delete",
    );
  }
  const viaEngine = await json(await call("POST", `/v1/dev/runtime/orgs/${org}/sessions`, { token: owner, body: { engine: true } }));
  assert.equal(viaEngine.status, 412, JSON.stringify(viaEngine.body));
  assert.equal(viaEngine.body.error.code, "refused");
  log(`runtime engine: startSession refused up front -> 412 ("${viaEngine.body.error.message}")`);
  const created = await json(await call("POST", `/v1/dev/runtime/orgs/${org}/sessions`, { token: owner, body: { title: "smoke session" } }));
  {
    assert.equal(created.status, 200, JSON.stringify(created.body));
    const R = `/v1/dev/runtime/orgs/${org}/sessions/${created.body.id}`;
    assert.equal((await call("GET", R, { token: outsider })).status, 404);
    let view;
    for (let i = 0; i < 100; i++) {
      view = (await json(await call("GET", R, { token: owner }))).body;
      if (view.session.state !== "creating") break;
      await sleep(100);
    }
    assert.equal(view.session.state, "error", JSON.stringify(view));
    assert.match(view.session.last_error, /not configured on this server|no Boat API key|not connected Boat|no base snapshot|has not published its base snapshot/);
    assert.equal(view.jobs.length, 1);
    assert.equal(view.jobs[0].kind, "create");
    assert.ok(view.jobs[0].done_at && view.jobs[0].error);
    assert.equal(view.timers.length, 0, "the failure cancelled the watchdog");

    // Secure inputs (src/runtime/inputs-api.ts): the card lists the request (no values); only its starter or an owner/admin answers.
    if (put.status === 200 && plan === "teams") {
      const I = `/v1/orgs/${org}/api/dorks/${created.body.id}/inputs`;
      const member = await signUp("milo");
      const inv = await authPost("/organization/invite-member", owner, { email: users[member].email, role: "member", organizationId: org });
      assert.equal((await authPost("/organization/accept-invitation", member, { invitationId: inv.body.id })).status, 200);
      const asked = await json(
        await call("POST", `/v1/dev/runtime/orgs/${org}/sessions/${created.body.id}/inputs`, {
          token: owner,
          body: { title: "Stripe key", fields: [{ name: "stripe_key", label: "Key", kind: "secret" }] },
        }),
      );
      assert.equal(asked.status, 200, JSON.stringify(asked.body));
      const seen = (await json(await call("GET", I, { token: member }))).body;
      assert.equal(seen.inputs.length, 1);
      assert.equal(seen.canAnswer, false);
      assert.equal((await call("POST", `${I}/${asked.body.requestId}`, { token: member, body: { values: { stripe_key: "sk_x" } } })).status, 403);
      assert.equal((await call("GET", I, { token: outsider })).status, 404);
      assert.equal((await call("POST", `${I}/${asked.body.requestId}`, { token: owner, body: { values: { nope: "x" } } })).status, 400);
      const answered = await json(await call("POST", `${I}/${asked.body.requestId}`, { token: owner, body: { values: { stripe_key: "sk_live_smoke" } } }));
      assert.equal(answered.status, 200, JSON.stringify(answered.body));
      assert.ok(!JSON.stringify(answered.body).includes("sk_live_smoke"));
      assert.equal((await call("POST", `${I}/${asked.body.requestId}`, { token: owner, body: { dismiss: true } })).status, 409);
      assert.deepEqual((await json(await call("GET", I, { token: owner }))).body.inputs, []);
      log("runtime inputs: the card lists the request to a member (canAnswer false, answer 403), outsider 404, bad field 400; the owner answers (no value echoed), again -> 409, list empty");
    }
    assert.equal((await call("DELETE", R, { token: owner })).status, 200);
    let gone = false;
    for (let i = 0; i < 100 && !gone; i++) {
      gone = (await call("GET", R, { token: owner })).status === 404;
      if (!gone) await sleep(100);
    }
    assert.ok(gone, "the destroy job deleted the session");
    log(`runtime sessions: start -> create job on the Queue -> refused (no Boat key) -> op_failed -> error ("${view.session.last_error}"), watchdog cancelled; delete -> destroy job -> gone`);
  }
}

log("smoke passed");
// Exit now: sockets left open by the fake Macs (and fetch keep-alive) would hold the process ~10 s more.
process.exit(0);
