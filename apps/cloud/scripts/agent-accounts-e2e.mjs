// Whose subscription signs a team's workers in (src/runtime/agentAccounts.ts, src/runtime/claudeSignIn.ts) against wrangler dev
// --local, started here: no s2 and no real Boat, the bridge's configure is called directly. Claude Code is always the member's own: a
// team's token is never handed out, a worker whose member has none asks with a card and starts once they answer it, and an old team
// token becomes its saver's own. Hosted Codex is off (no HOSTED_CODEX): no cloud Codex worker starts or configures, and its sign-in
// is refused. Devin is the member's own login. From apps/cloud: pnpm exec node scripts/agent-accounts-e2e.mjs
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
  const LEGACY_CLAUDE = "sk-ant-oat01-team-" + randomBytes(6).toString("hex"),
    BOB_CLAUDE = "sk-ant-oat01-bob-" + randomBytes(6).toString("hex");
  // The team's old shared token, saved by alice (an owner) before Claude Code became each member's own.
  for (const [k, value] of Object.entries({ BOAT_API_KEY: "fake-boat-key", BOAT_SNAPSHOT: "fake-snapshot", CLAUDE_CODE_OAUTH_TOKEN: LEGACY_CLAUDE }))
    await ok(call("PUT", `/v1/orgs/${team}/runtime/secrets/${k}`, { token: alice.token, body: { value } }), k);
  const api = (p, org = team) => `/v1/orgs/${org}/api${p}`;
  const settings = (u) => ok(call("GET", api("/settings"), { token: u.token }), "settings");
  const rows = (sql) => JSON.parse(execFileSync(WR, ["d1", "execute", "dorks-cloud", "--local", "--persist-to", STATE, "--json", "--command", sql], { encoding: "utf8" }))[0].results;

  let s = await settings(bob);
  assert.deepEqual(s.accounts.use, { codex: "shared" });
  assert.equal(s.accounts.team.claudeToken, undefined);
  assert.equal(s.accounts.own.claudeToken, false);
  assert.equal(s.claudeToken, false, "the team's token is not bob's");
  assert.equal(s.codexHosted, false);
  assert.equal(s.claudeInThread, true, "a Claude worker may start: its thread asks for the token");
  assert.equal(s.codexAccount, null);
  assert.equal(s.devinAvailable, true);
  pass("team settings: no team Claude, bob's Claude is his own (none yet), hosted Codex off", { use: s.accounts.use, codexHosted: s.codexHosted });

  const teamSave = await call("PUT", api("/settings"), { token: alice.token, body: { claudeToken: "sk-ant-oat01-new-team" } });
  assert.equal(teamSave.status, 403);
  assert.match(teamSave.body.error.message, /personal workspace/);
  const bad = await call("PUT", api("/agent-accounts"), { token: bob.token, body: { claude: "shared" } });
  assert.equal(bad.status, 400);
  pass("a team can no longer save a Claude token or pick the team's for Claude", { teamSave: teamSave.status, claudePick: bad.status, message: teamSave.body.error.message });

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
  const cards = (id) => rows(`select id, status from runtime_input_requests where session_id = '${id}' and custody = 'claude_sign_in'`);

  // Bob has no Claude of his own: his worker starts, and its configure waits on a card in its thread instead of the team's token.
  const s1 = await ok(start(bob), "bob session");
  const c1 = await configure(s1.id);
  assert.equal(c1.status, 412);
  assert.ok(!JSON.stringify(c1.body).includes(LEGACY_CLAUDE));
  assert.equal((await configure(s1.id)).status, 412);
  const asked = cards(s1.id);
  assert.equal(asked.length, 1, "asked once, however often configure retries");
  assert.equal(asked[0].status, "pending");
  pass("bob's worker with no Claude of his own: configure waits, one card asks him", { configure: c1.status, message: c1.body.error.message, cards: asked.length });

  const answer = (u, values) => call("POST", api(`/dorks/${s1.id}/inputs/${asked[0].id}`), { token: u.token, body: { values } });
  const byAlice = await answer(alice, { CLAUDE_TOKEN: "sk-ant-oat01-alice" });
  assert.equal(byAlice.status, 403);
  const wrong = await answer(bob, { CLAUDE_TOKEN: "not-a-token" });
  assert.equal(wrong.status, 400);
  const right = await answer(bob, { CLAUDE_TOKEN: BOB_CLAUDE });
  assert.equal(right.status, 200, JSON.stringify(right.body));
  assert.equal(right.body.status, "provided");
  let cfg = (await ok(configure(s1.id), "configure after the card")).result;
  assert.equal(cfg.env.CLAUDE_CODE_OAUTH_TOKEN, BOB_CLAUDE);
  const places = await ok(call("GET", "/v1/orgs", { token: bob.token }), "orgs");
  const bobPersonal = (places.orgs ?? places).find((o) => o.personal)?.id;
  assert.equal((await ok(call("GET", api("/settings", bobPersonal), { token: bob.token }), "personal settings")).claudeToken, true);
  assert.equal((await settings(bob)).claudeToken, true);
  pass("bob answers the card: his own token, saved in his personal workspace, starts the worker", { alice: byAlice.status, wrong: wrong.status, right: right.body.status });

  // Alice saved the old team token: her first worker makes it her own, and the team keeps no copy.
  const s2 = await ok(start(alice), "alice session");
  cfg = (await ok(configure(s2.id), "configure alice")).result;
  assert.equal(cfg.env.CLAUDE_CODE_OAUTH_TOKEN, LEGACY_CLAUDE);
  const teamSecrets = await ok(call("GET", `/v1/orgs/${team}/runtime/secrets`, { token: alice.token }), "team secrets");
  assert.ok(!JSON.stringify(teamSecrets).includes("CLAUDE_CODE_OAUTH_TOKEN"), "the team's copy is gone");
  assert.equal((await settings(alice)).accounts.own.claudeToken, true);
  pass("the old team token becomes its saver's own on her first worker; the team's copy is deleted");

  // An automation's worker (no account_user_id) runs as whoever created it: bob's own, never a team's.
  const s3 = await ok(start(bob), "bob automation-like session");
  d1(`update runtime_sessions set account_user_id = null where id = '${s3.id}'`);
  cfg = (await ok(configure(s3.id), "configure automation")).result;
  assert.equal(cfg.env.CLAUDE_CODE_OAUTH_TOKEN, BOB_CLAUDE);
  pass("a worker with no member runs on its creator's own Claude");

  // A team automation's scheduled run has no member: an owner or admin answers its card, and its next runs sign in as them.
  const ALICE_CLAUDE = "sk-ant-oat01-alice-" + randomBytes(6).toString("hex");
  d1(
    `insert into automations (id, org_id, mode, name, enabled, triggers, instructions, sched_from, created_at, updated_at) values ('auto-e2e', '${team}', 'code', 'Nightly', 1, '[]', 'check', 0, 0, 0)`,
  );
  const scheduled = async (n) => {
    const run = await ok(start(bob), "scheduled run " + n);
    d1(`update runtime_sessions set account_user_id = null, created_by = null where id = '${run.id}'`);
    d1(`insert into automation_runs (id, automation_id, source, summary, dork_id, status, created_at) values ('run-${n}', 'auto-e2e', 'schedule', 'nightly', '${run.id}', 'started', ${n})`);
    return run.id;
  };
  const r1 = await scheduled(1);
  assert.equal((await configure(r1)).status, 412);
  const autoCard = cards(r1)[0];
  const autoAnswer = (u, token) => call("POST", api(`/dorks/${r1}/inputs/${autoCard.id}`), { token: u.token, body: { values: { CLAUDE_TOKEN: token } } });
  const byMember = await autoAnswer(bob, BOB_CLAUDE);
  assert.equal(byMember.status, 403);
  await ok(autoAnswer(alice, ALICE_CLAUDE), "admin answers the automation's card");
  cfg = (await ok(configure(r1), "configure scheduled run")).result;
  assert.equal(cfg.env.CLAUDE_CODE_OAUTH_TOKEN, ALICE_CLAUDE);
  const r2 = await scheduled(2);
  cfg = (await ok(configure(r2), "configure next scheduled run")).result;
  assert.equal(cfg.env.CLAUDE_CODE_OAUTH_TOKEN, ALICE_CLAUDE);
  assert.equal(cards(r2).length, 0, "no card on the next run");
  pass("a team automation's run: an admin answers its card once, its next runs sign in as her", { member: byMember.status });

  // Hosted Codex is off: no new cloud Codex worker, an existing one is told why and not configured, and its sign-in is refused.
  const codexStart = await start(bob, "codex");
  assert.equal(codexStart.status, 412);
  assert.match(codexStart.body.error.message, /Sign in with ChatGPT/);
  d1(`update runtime_sessions set provider = 'codex' where id = '${s3.id}'`);
  const codexCfg = await ok(configure(s3.id), "configure codex");
  assert.equal(codexCfg.result, null);
  const codexSignIn = await call("POST", api("/codex/sign-in"), { token: alice.token, body: {} });
  assert.equal(codexSignIn.status, 403);
  assert.match(codexSignIn.body.error.message, /Sign in with ChatGPT/);
  pass("hosted Codex off: start refused, an existing worker not configured, sign-in refused", { start: codexStart.body.error.message, signIn: codexSignIn.status });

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
  console.log(JSON.stringify({ ok: true, results: results.length }));
} catch (e) {
  console.error("FAIL", e?.stack ?? e);
  process.exitCode = 1;
} finally {
  wrangler?.kill();
  rmSync(ENV_FILE, { force: true });
  rmSync(STATE, { recursive: true, force: true });
}
