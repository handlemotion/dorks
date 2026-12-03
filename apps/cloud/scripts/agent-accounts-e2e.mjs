// Team and personal subscriptions (src/runtime/agentAccounts.ts) against wrangler dev --local, started here: no s2 and no real Boat,
// the bridge's configure is called directly. A member saves their own Claude token and Devin login from the team's Settings
// (?account=personal), picks which Claude their sessions use (PUT /api/agent-accounts), and configure hands each session the team's or
// that member's own, never the other as a fallback. From apps/cloud: pnpm exec node scripts/agent-accounts-e2e.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

const WR = "wrangler";
const PORT = 8794,
  BASE = `http://localhost:${PORT}`;
const ENV_FILE = ".dev.vars.accounts-e2e",
  STATE = `.wrangler/accounts-e2e-${randomBytes(3).toString("hex")}`;
const KEY = randomBytes(32).toString("base64");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hmac = (k, m) => createHmac("sha256", k).update(m).digest("hex");
const results = [];
const pass = (what, d = {}) => (results.push(what), console.log("PASS", what, JSON.stringify(d)));
async function call(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), "expo-origin": "dorks://", ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const t = await res.text();
  let b;
  try {
    b = t ? JSON.parse(t) : null;
  } catch {
    b = t;
  }
  return { status: res.status, body: b };
}
const ok = async (p, what) => {
  const r = await p;
  assert.ok(r.status >= 200 && r.status < 300, `${what}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
let wrangler;
try {
  const vars = readFileSync(".dev.vars.example", "utf8")
    .replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${randomBytes(32).toString("base64")}`)
    .replace(/^BETTER_AUTH_URL=.*$/m, `BETTER_AUTH_URL=${BASE}`)
    .replace(/^DEV_PLAN=.*$/m, "DEV_PLAN=teams")
    .replace(/^(S2_|ORG_SECRETS_KEK|BRIDGE_SECRET_KEY|RUNTIME_SLEEP_MS).*$/gm, "");
  writeFileSync(ENV_FILE, `${vars}\nORG_SECRETS_KEK=${randomBytes(32).toString("base64")}\nBRIDGE_SECRET_KEY=${KEY}\nRUNTIME_SLEEP_MS=3600000\n`, { mode: 0o600 });
  execFileSync(WR, ["d1", "migrations", "apply", "dorks-cloud", "--local", "--persist-to", STATE], { stdio: "ignore" });
  wrangler = spawn(WR, ["dev", "--local", "--port", String(PORT), "--persist-to", STATE, "--env-file", ENV_FILE], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  });
  let wlog = "";
  wrangler.stdout.on("data", (d) => (wlog += d));
  wrangler.stderr.on("data", (d) => (wlog += d));
  process.on("exit", (code) => code && console.error(wlog.split("\n").slice(-30).join("\n")));
  for (let i = 0; i < 120; i++) {
    if (
      await fetch(BASE + "/").then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await sleep(500);
  }
  const d1 = (sql) => execFileSync(WR, ["d1", "execute", "dorks-cloud", "--local", "--persist-to", STATE, "--command", sql], { stdio: "ignore" });
  const signUp = async (who) => {
    const email = `${who}-${randomBytes(3).toString("hex")}@e2e.test`;
    const res = await fetch(BASE + "/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", "expo-origin": "dorks://" },
      body: JSON.stringify({ email, password: "e2e-password-123", name: who }),
    });
    assert.equal(res.status, 200, await res.clone().text());
    return { token: res.headers.get("set-auth-token"), id: (await res.json()).user.id, email };
  };
  const alice = await signUp("alice"),
    bob = await signUp("bob");
  const team = (await ok(call("POST", "/api/auth/organization/create", { token: alice.token, body: { name: "Team", slug: `team-${randomBytes(3).toString("hex")}` } }), "team")).id;
  const inv = await ok(call("POST", "/api/auth/organization/invite-member", { token: alice.token, body: { email: bob.email, role: "member", organizationId: team } }), "invite");
  await ok(call("POST", "/api/auth/organization/accept-invitation", { token: bob.token, body: { invitationId: inv.id } }), "accept");
  const TEAM_CLAUDE = "team-claude-" + randomBytes(6).toString("hex"),
    BOB_CLAUDE = "bob-claude-" + randomBytes(6).toString("hex");
  for (const [k, value] of Object.entries({ BOAT_API_KEY: "fake-boat-key", BOAT_SNAPSHOT: "fake-snapshot", CLAUDE_CODE_OAUTH_TOKEN: TEAM_CLAUDE }))
    await ok(call("PUT", `/v1/orgs/${team}/runtime/secrets/${k}`, { token: alice.token, body: { value } }), k);
  const api = (p, org = team) => `/v1/orgs/${org}/api${p}`;
  const settings = (u) => ok(call("GET", api("/settings"), { token: u.token }), "settings");

  let s = await settings(bob);
  assert.deepEqual(s.accounts.use, { claude: "shared", codex: "shared" });
  assert.equal(s.accounts.team.claudeToken, true);
  assert.equal(s.accounts.own.claudeToken, false);
  assert.equal(s.devinAvailable, true);
  assert.equal(s.antigravityAvailable, false);
  assert.equal(s.accounts.own.antigravityToken, undefined);
  assert.equal(s.claudeToken, true);
  pass("team settings: accounts with team and own, Devin offered, Antigravity's Google sign-in not", { use: s.accounts.use });

  const denied = await call("PUT", api("/settings"), { token: bob.token, body: { claudeToken: BOB_CLAUDE } });
  assert.equal(denied.status, 403);
  await ok(call("PUT", api("/settings") + "?account=personal", { token: bob.token, body: { claudeToken: BOB_CLAUDE } }), "own claude");
  s = await settings(bob);
  assert.equal(s.accounts.own.claudeToken, true);
  assert.equal(s.accounts.use.claude, "shared");
  const places = await ok(call("GET", "/v1/orgs", { token: bob.token }), "orgs");
  const bobPersonal = (places.orgs ?? places).find((o) => o.personal)?.id;
  assert.ok(bobPersonal, "bob has a personal workspace");
  const ps = await ok(call("GET", api("/settings", bobPersonal), { token: bob.token }), "personal settings");
  assert.equal(ps.claudeToken, true);
  assert.equal(ps.accounts, undefined);
  pass("a member saves their own Claude token from the team (team's save stays owner-only); it is their personal workspace's", { teamPut: denied.status });

  const proof = (id, path, body) => {
    const ts = String(Date.now());
    const dig = `POST ${path} ${createHash("sha256").update(body).digest("hex")}`;
    return `DorksBridge ${ts}.${hmac(hmac(KEY, `bridge|${id}`), `bridge|${ts}|${dig}`)}`;
  };
  const configure = async (id) => {
    d1(`update runtime_sessions set state = 'idle' where id = '${id}'`);
    const path = `/v1/bridge/${id}/rpc`,
      body = JSON.stringify({ op: "configure", args: {} });
    return call("POST", path, { body, headers: { authorization: proof(id, path, body) } });
  };
  const start = async (u, provider = "claude") => call("POST", api("/dorks"), { token: u.token, body: { message: "hi", provider } });

  const s1 = await ok(start(bob), "bob session");
  let cfg = (await ok(configure(s1.id), "configure")).result;
  assert.equal(cfg.env.CLAUDE_CODE_OAUTH_TOKEN, TEAM_CLAUDE);
  pass("bob on the team's subscription: configure hands the team's Claude token");

  const bad = await call("PUT", api("/agent-accounts"), { token: bob.token, body: { claude: "mine" } });
  assert.equal(bad.status, 400);
  const personalPick = await call("PUT", api("/agent-accounts", bobPersonal), { token: bob.token, body: { claude: "personal" } });
  assert.equal(personalPick.status, 400);
  await ok(call("PUT", api("/agent-accounts"), { token: bob.token, body: { claude: "personal" } }), "pick own");
  s = await settings(bob);
  assert.equal(s.accounts.use.claude, "personal");
  const s2 = await ok(start(bob), "bob session 2");
  cfg = (await ok(configure(s2.id), "configure 2")).result;
  assert.equal(cfg.env.CLAUDE_CODE_OAUTH_TOKEN, BOB_CLAUDE);
  const as = (await settings(alice)).accounts.use.claude;
  const s3 = await ok(start(alice), "alice session");
  cfg = (await ok(configure(s3.id), "configure alice")).result;
  assert.equal(cfg.env.CLAUDE_CODE_OAUTH_TOKEN, TEAM_CLAUDE);
  pass("bob picks his own: his sessions get his token, alice's still the team's", { aliceUse: as, badPick: bad.status, personalWorkspacePick: personalPick.status });

  // Bob's own Claude gone while he picked it: refused with a message that names it, never the team's token instead.
  await ok(call("PUT", api("/settings") + "?account=personal", { token: bob.token, body: { claudeToken: "" } }), "drop own claude");
  const refused = await start(bob);
  assert.equal(refused.status, 412);
  const c2 = await configure(s2.id);
  assert.equal(c2.status, 412);
  pass("own subscription picked but not connected: no session, and no fallback to the team's", { message: refused.body.error.message });

  // Devin: always the member's own.
  const noDevin = await start(bob, "devin");
  assert.equal(noDevin.status, 412);
  await ok(call("PUT", api("/settings") + "?account=personal", { token: bob.token, body: { devinCredentials: '[auth]\ntoken = "bob-devin"' } }), "own devin");
  assert.equal((await settings(bob)).devinReady, true);
  assert.equal((await settings(alice)).devinReady, false);
  const dv = await ok(start(bob, "devin"), "devin session");
  cfg = (await ok(configure(dv.id), "configure devin")).result;
  assert.ok(cfg.devinCredentials.includes("bob-devin"));
  assert.ok(!JSON.stringify(cfg.env).includes("bob-devin"));
  pass("Devin in a team: bob connects his own from the team and his session gets it; alice is not ready");

  // Antigravity: bob's own Google sign-in (his personal workspace's) never serves a team session; only the team's Gemini key does.
  await ok(call("PUT", api("/settings") + "?account=personal", { token: bob.token, body: { antigravityToken: "bob-google-token" } }), "own agy");
  assert.equal((await start(bob, "antigravity")).status, 412);
  await ok(call("PUT", `/v1/orgs/${team}/runtime/secrets/GEMINI_API_KEY`, { token: alice.token, body: { value: "team-gemini" } }), "gemini");
  const ag = await ok(start(bob, "antigravity"), "antigravity session");
  cfg = (await ok(configure(ag.id), "configure antigravity")).result;
  assert.equal(cfg.env.ANTIGRAVITY_OAUTH_TOKEN, undefined);
  assert.ok(!JSON.stringify(cfg).includes("bob-google-token"));
  assert.equal(cfg.env.GEMINI_API_KEY, "team-gemini");
  pass("Antigravity in a team: never a member's Google sign-in, only the team's Gemini key");

  // Codex: a member cannot sign the team's in; the own route reaches the sign-in (which needs Boat, absent here).
  const teamCodex = await call("POST", api("/codex/sign-in"), { token: bob.token, body: {} });
  const ownCodex = await call("POST", api("/codex/sign-in") + "?account=personal", { token: bob.token, body: {} });
  assert.equal(teamCodex.status, 403);
  assert.notEqual(ownCodex.status, 403);
  // The own sign-in's sandbox runs on the team's Boat (its fake key answers 401 here), not the member's personal workspace's (none).
  assert.match(ownCodex.body?.error?.message ?? "", /HTTP 401/);
  pass("Codex sign-in: the team's needs an admin; a member's own passes and runs on the team's Boat", { team: teamCodex.status, own: ownCodex.status, ownMessage: ownCodex.body?.error?.message });
  console.log(JSON.stringify({ ok: true, results: results.length }));
} catch (e) {
  console.error("FAIL", e?.stack ?? e);
  process.exitCode = 1;
} finally {
  wrangler?.kill();
  rmSync(ENV_FILE, { force: true });
  rmSync(STATE, { recursive: true, force: true });
}
