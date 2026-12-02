// MCP OAuth sign-in for cloud orgs (src/runtime/mcpOAuth.ts) end to end, against a REAL OAuth 2.1 + MCP server run here
// (scripts/oauth-mcp-server.mjs: RFC 9728 + 8414 discovery, RFC 7591 registration, PKCE S256, resource indicators, rotating refresh
// tokens that revoke the grant when reused), the real Worker (wrangler dev --local, started here), REAL s2, REAL Boat (the session's
// create job makes a sandbox), REAL Claude (haiku) and the REAL bridge (handlemotion/dorks's dorks-bridge, S2Transport) run here as a
// process, as scripts/bridge-e2e.mjs does: the sandbox cannot reach this machine's wrangler dev or the local OAuth server, so the
// bridge runs where it can. It checks: saving the server marks it signed_out; owners/admins only; the sign-in (authorize URL, the
// Worker's callback, single use); configure hands the bridge `oauth: true` and no token; `mcp_token` refreshing once for six parallel
// callers (the D1 lease); the agent calling the server's tool through the bridge's proxy; a revoked grant signing it out; a second
// sign-in reusing the registration; sign-out; the org's deletion clearing the pending sign-ins. Never prints a secret.
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BOAT_SNAPSHOT=my-dorks-base BRIDGE_CLI=../../infra/bridge/dist/cli.mjs E2E_PORT=8797 node scripts/mcp-oauth-e2e.mjs'
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SessionReader } from "../src/realtime/reader.ts";
import { startOAuthMcpServer } from "./oauth-mcp-server.mjs";
import { S2 } from "../src/realtime/s2.ts";

const { S2_ADMIN_TOKEN, S2_BASIN, BOAT_API_KEY, BOAT_ORG = "", BOAT_SNAPSHOT, CLAUDE_CODE_OAUTH_TOKEN, BRIDGE_CLI } = process.env;
for (const [k, v] of Object.entries({ S2_ADMIN_TOKEN, S2_BASIN, BOAT_API_KEY, BOAT_SNAPSHOT, CLAUDE_CODE_OAUTH_TOKEN, BRIDGE_CLI })) if (!v) throw new Error(`${k} is required`);
const PORT = Number(process.env.E2E_PORT ?? 8797);
const BASE = `http://localhost:${PORT}`;
const ENV_FILE = ".dev.vars.mcp-oauth-e2e";
const STATE = `.wrangler/mcp-oauth-e2e-${randomBytes(4).toString("hex")}`;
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
  const res = await fetch(`https://boat.dev/api/v1/sandboxes/${id}`, { headers: { authorization: `Bearer ${BOAT_API_KEY}`, ...(BOAT_ORG ? { "x-boat-org": BOAT_ORG } : {}) } });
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
const home = mkdtempSync(join(tmpdir(), "mcp-oauth-e2e-home-"));
const bstate = mkdtempSync(join(tmpdir(), "mcp-oauth-e2e-state-"));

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
  });
  const n = bridges.length + 1;
  child.stdout.on("data", (d) => bridgeLogs.push(`[bridge ${n}] ${d}`));
  child.stderr.on("data", (d) => bridgeLogs.push(`[bridge ${n}] ${d}`));
  child.exited = new Promise((r) => child.on("exit", (code, signal) => r({ code, signal })));
  bridges.push(child);
  return child;
}

let srv;
async function main() {
  srv = await startOAuthMcpServer({ tokenTtl: 75 });
  log(`OAuth MCP server on ${srv.url} (tokens live 75 s, so a minute's margin makes them due for refresh after 15 s)`);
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
    30_000,
  );
  log(`wrangler dev up on ${BASE} (real s2 ${S2_BASIN}, real Boat, real Claude)`);

  // --- a Dorks Teams org: Boat key, snapshot and Claude token as org secrets; alice owner, bob member, mallory outside ---
  alice = await signUp("alice");
  const [bob, mallory] = await Promise.all([signUp("bob"), signUp("mallory")]);
  const team = await ok(call("POST", "/api/auth/organization/create", { token: alice.token, body: { name: "MCP OAuth E2E", slug: `mcpoauth-${randomBytes(4).toString("hex")}` } }), "team");
  teamId = team.id;
  const inv = await ok(call("POST", "/api/auth/organization/invite-member", { token: alice.token, body: { email: bob.email, role: "member", organizationId: teamId } }), "invite");
  await ok(call("POST", "/api/auth/organization/accept-invitation", { token: bob.token, body: { invitationId: inv.id } }), "accept");
  const secrets = { BOAT_API_KEY, BOAT_SNAPSHOT, ...(BOAT_ORG ? { BOAT_ORG } : {}), CLAUDE_CODE_OAUTH_TOKEN };
  for (const [name, value] of Object.entries(secrets)) await ok(call("PUT", `/v1/orgs/${teamId}/runtime/secrets/${name}`, { token: alice.token, body: { value } }), `secret ${name}`);

  const P = `/v1/orgs/${teamId}/api/mcp-servers`;
  const stats = () => ({ ...srv.stats });
  const view = async () => (await ok(call("GET", P, { token: bob.token }), "list")).find((s) => s.name === "notes");

  // --- saving it: the server answers 401 with OAuth metadata, so it is signed_out ---
  const put = await ok(call("PUT", `${P}/notes`, { token: alice.token, body: { transport: "http", url: srv.url } }), "put");
  assert.deepEqual(put, { oauth: "signed_out" });
  assert.equal((await view()).oauth, "signed_out");
  const refused = {
    memberStart: (await call("POST", `${P}/notes/oauth`, { token: bob.token, body: { base: BASE } })).status,
    memberSignOut: (await call("DELETE", `${P}/notes/oauth`, { token: bob.token })).status,
    outsider: (await call("POST", `${P}/notes/oauth`, { token: mallory.token, body: { base: BASE } })).status,
    noSuchServer: (await call("POST", `${P}/nope/oauth`, { token: alice.token, body: { base: BASE } })).status,
  };
  assert.deepEqual(refused, { memberStart: 403, memberSignOut: 403, outsider: 404, noSuchServer: 404 });
  check("saved: signed_out; only owners/admins may sign in or out", { put, refused });

  // --- a session (a real Boat sandbox); before the sign-in its configure has no notes server and mcp_token refuses ---
  const { id } = await ok(call("POST", `/v1/dev/runtime/orgs/${teamId}/sessions`, { token: alice.token, body: { instructions: "Reply with exactly one word: ready" } }), "start");
  const row = async () => (await ok(call("GET", `/v1/dev/runtime/orgs/${teamId}/sessions/${id}`, { token: alice.token }), "session")).session;
  boxId = (await waitFor("the box", async () => (await row()).box_id)).toString();
  const configure = async () => (await ok(bridgeCall(id, "rpc", { op: "configure" }), "configure")).result;
  const token = (args) => bridgeCall(id, "rpc", { op: "mcp_token", args });
  const before = { mcpServers: (await configure()).mcpServers ?? null, mcpToken: (await token({ name: "notes" })).body.error };
  assert.equal(before.mcpServers, null);
  assert.equal(before.mcpToken.code, "not_configured");
  check("before the sign-in: configure leaves the server out, mcp_token says to sign in", { box: boxId, boat: await boatState(boxId), ...before });

  // --- the sign-in: the authorize URL, the authorization server's redirect to the Worker's callback, which is single use ---
  const s0 = stats();
  const { url } = await ok(call("POST", `${P}/notes/oauth`, { token: alice.token, body: { base: BASE } }), "start sign-in");
  const au = new URL(url);
  const q = Object.fromEntries(au.searchParams);
  assert.equal(au.origin + au.pathname, `${srv.origin}/authorize`);
  assert.deepEqual([q.response_type, q.code_challenge_method, q.redirect_uri, q.resource, q.scope], ["code", "S256", `${BASE}/oauth/mcp/callback`, srv.url, "notes.read offline_access"]);
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge) && /^[A-Za-z0-9_-]{43}$/.test(q.state));
  assert.equal((await ok(call("GET", `/v1/dev/runtime/remnants/${teamId}`, { token: alice.token }), "remnants")).mcpSignIns, 1);
  const redirect = (await fetch(url, { redirect: "manual" })).headers.get("location");
  assert.ok(redirect?.startsWith(`${BASE}/oauth/mcp/callback?`), redirect);
  const page = await fetch(redirect);
  const html = await page.text();
  assert.equal(page.status, 200, html);
  assert.match(html, /Signed in to notes/);
  const replay = await fetch(redirect);
  assert.equal(replay.status, 400);
  assert.match(await replay.text(), /expired/);
  const forged = await fetch(`${BASE}/oauth/mcp/callback?state=${"x".repeat(43)}&code=abc`);
  assert.equal(forged.status, 400);
  const s1 = stats();
  assert.deepEqual([s1.registrations - s0.registrations, s1.codeExchanges - s0.codeExchanges], [1, 1]);
  assert.equal((await view()).oauth, "signed_in");
  assert.equal((await ok(call("GET", `/v1/dev/runtime/remnants/${teamId}`, { token: alice.token }), "remnants")).mcpSignIns, 0);
  check("sign-in: authorize URL with PKCE S256, resource and scope + offline_access; the Worker's callback swapped the code; single use", {
    authorize: { ...q, code_challenge: "<43 chars>", state: "<43 chars>", client_id: q.client_id.slice(0, 2) + "…" },
    callback: page.status,
    replay: replay.status,
    forgedState: forged.status,
    server: { registrations: s1.registrations, codeExchanges: s1.codeExchanges, scopeAsked: s1.scope, resourceAsked: s1.resource },
    view: "signed_in",
  });

  // --- configure: the server marked oauth, no token in it ---
  const cfg = await configure();
  const notes = cfg.mcpServers?.find((s) => s.name === "notes");
  assert.deepEqual(notes, { name: "notes", transport: "http", url: srv.url, headers: {}, oauth: true });
  assert.ok(!/"(at|rt)_/.test(JSON.stringify(cfg)), "no token in configure");

  // --- mcp_token: a current token; six parallel callers reporting it refused get ONE refresh (the D1 lease) ---
  const first = (await ok(token({ name: "notes" }), "mcp_token")).result;
  assert.match(first.authorization, /^Bearer at_/);
  const r0 = stats().refreshes;
  const stale = first.authorization.slice("Bearer ".length);
  const parallel = await Promise.all(Array.from({ length: 6 }, () => token({ name: "notes", stale })));
  const got = new Set(parallel.map((r) => r.body?.result?.authorization));
  assert.ok(
    parallel.every((r) => r.status === 200),
    JSON.stringify(parallel.map((r) => r.status)),
  );
  assert.equal(got.size, 1);
  assert.ok(![...got][0].endsWith(stale));
  const s2 = stats();
  assert.deepEqual([s2.refreshes - r0, s2.refreshReuse], [1, 0]);
  check("configure has {oauth: true} and no token; mcp_token: six parallel stale callers, one refresh, one new token, no reuse", {
    configure: notes,
    sameToken: got.size === 1,
    refreshes: s2.refreshes - r0,
    refreshReuse: s2.refreshReuse,
    expiresInS: Math.round((parallel[0].body.result.expiresAt - Date.now()) / 1000),
  });

  // --- the real bridge + real Claude: the agent calls the server's tool through the bridge's proxy ---
  const items = [];
  const stop = new AbortController();
  const reader = new SessionReader({ grant: () => ok(call("POST", `/v1/realtime/orgs/${teamId}/sessions/${id}/read-token`, { token: bob.token }), "read token") });
  const readDone = (async () => {
    for await (const item of reader.items(stop.signal)) items.push(item);
  })();
  const assistantText = () =>
    items
      .filter((i) => i.kind === "event")
      .flatMap((i) => JSON.parse(i.body))
      .filter((e) => e.type === "assistant_message")
      .map((e) => e.text.trim());
  const tc0 = stats().toolCalls;
  startBridge(id);
  await waitFor("the first answer", () => assistantText().length >= 1, 180_000);
  await waitFor("idle", async () => (await row()).state === "idle", 60_000);
  await sleep(16_000); // past the token's refresh margin: the bridge's next mcp_token makes the Worker refresh it
  const r1 = stats().refreshes;
  await ok(
    call("POST", `/v1/realtime/orgs/${teamId}/sessions/${id}/commands`, {
      token: bob.token,
      body: { cid: "e2e-msg-tool", command: { t: "user_message", text: "Call the secret_word tool of the notes MCP server, then reply with only the secret word it returned." } },
    }),
    "message",
  );
  await waitFor("the secret word", () => assistantText().some((t) => t.includes(srv.word)), 240_000);
  const toolEvents = items
    .filter((i) => i.kind === "event")
    .flatMap((i) => JSON.parse(i.body))
    .filter((e) => JSON.stringify(e).includes("mcp__notes__secret_word"));
  const s3 = stats();
  const transcript = items.map((i) => i.body ?? "").join("\n");
  const latest = (await ok(token({ name: "notes" }), "mcp_token")).result.authorization.slice(7);
  assert.ok(s3.toolCalls > tc0);
  assert.ok(!transcript.includes(latest) && !transcript.includes(stale) && !/\b(at|rt)_[A-Za-z0-9_-]{20,}/.test(transcript), "no token in the transcript");
  assert.equal(s3.refreshReuse, 0);
  check("real bridge + real Claude: the agent called notes' secret_word through the bridge's OAuth proxy", {
    answer: assistantText().at(-1),
    toolEvents: toolEvents.length,
    serverToolCalls: s3.toolCalls - tc0,
    refreshedForTheBridge: s3.refreshes - r1,
    unauthorizedAtServer: s3.unauthorized,
    tokenInTranscript: false,
  });

  // --- the grant revoked at the server: the next refresh signs the server out ---
  await fetch(`${srv.origin}/_revoke`, { method: "POST" });
  const gone = (await token({ name: "notes", stale: latest })).body.error;
  assert.equal(gone.code, "not_configured");
  assert.match(gone.message, /revoked|expired/);
  assert.equal((await view()).oauth, "signed_out");
  assert.equal((await configure()).mcpServers, undefined);
  check("grant revoked at the server: mcp_token signs it out, configure drops it", { mcpToken: gone, view: "signed_out" });

  // --- a second sign-in reuses the registration; then sign-out by hand ---
  const regs = stats().registrations;
  const again = await ok(call("POST", `${P}/notes/oauth`, { token: alice.token, body: {} }), "sign in again");
  const page2 = await fetch((await fetch(again.url, { redirect: "manual" })).headers.get("location"));
  assert.equal(page2.status, 200);
  assert.equal((await view()).oauth, "signed_in");
  assert.equal(stats().registrations, regs);
  assert.deepEqual(await ok(call("DELETE", `${P}/notes/oauth`, { token: alice.token }), "sign out"), {});
  assert.equal((await view()).oauth, "signed_out");
  assert.equal((await token({ name: "notes" })).body.error.code, "not_configured");
  check("second sign-in reused the client registration; sign-out by hand", { registrations: stats().registrations, after: "signed_out" });

  // --- a sign-in left pending, then the team deleted: no pending sign-in or server remains ---
  await ok(call("POST", `${P}/notes/oauth`, { token: alice.token, body: {} }), "pending sign-in");
  for (const b of bridges) b.kill("SIGKILL");
  stop.abort();
  await Promise.allSettled([readDone]);
  await ok(call("DELETE", `/v1/dev/runtime/orgs/${teamId}/sessions/${id}`, { token: alice.token }), "delete session");
  await waitFor("the session row to go", async () => (await call("GET", `/v1/dev/runtime/orgs/${teamId}/sessions/${id}`, { token: alice.token })).status === 404, 90_000);
  if ((await boatState(boxId)) === 404) boxId = null;
  await ok(call("POST", "/api/auth/organization/delete", { token: alice.token, body: { organizationId: teamId } }), "delete team");
  const left = await waitFor(
    "the org's runtime cleanup",
    async () => {
      const r = await ok(call("GET", `/v1/dev/runtime/remnants/${teamId}`, { token: alice.token }), "remnants");
      return r.mcpServers === 0 && r.mcpSignIns === 0 ? r : null;
    },
    60_000,
  );
  teamId = null;
  check("team deleted: its servers and pending sign-ins are gone", left);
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
      .filter((l) => !/Environment Variable/.test(l))
      .slice(-30)
      .join("\n"),
  );
  console.error(bridgeLogs.join("").split("\n").slice(-40).join("\n"));
} finally {
  try {
    for (const b of bridges) b.kill("SIGKILL");
    if (boxId)
      await fetch(`https://boat.dev/api/v1/sandboxes/${boxId}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${BOAT_API_KEY}`, "x-ascii-confirm-delete": boxId, ...(BOAT_ORG ? { "x-boat-org": BOAT_ORG } : {}) },
      }).catch(() => {});
    if (teamId && alice) await call("POST", "/api/auth/organization/delete", { token: alice.token, body: { organizationId: teamId } }).catch(() => {});
    if (workerTokenId) await admin.revokeToken(workerTokenId).catch(() => {});
  } finally {
    await srv?.close();
    wrangler?.kill();
    rmSync(ENV_FILE, { force: true });
    rmSync(STATE, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    rmSync(bstate, { recursive: true, force: true });
  }
  if (process.env.BRIDGE_LOGS) console.log(bridgeLogs.join(""));
  console.log(JSON.stringify({ ok: !failed, seconds: (Date.now() - t0) / 1000, results }, null, 2));
  process.exit(failed ? 1 : 0);
}
