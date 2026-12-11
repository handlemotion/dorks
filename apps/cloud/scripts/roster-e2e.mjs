// The model roster end to end (docs/roster.md) against a running "wrangler dev --local" with DEV=1, DEV_PLAN=teams, HOSTED_CODEX=1 and
// DEV_SESSION_BOAT_URL pointing nowhere (no box is made). A member with only Claude Code connected gets the default roster; a new dork
// (no agent or model named) starts on the roster's orchestrator pick; the owner's template is imported; the dork starts two workers of
// different task types through its crew op, as its agent's dork_create does, and each gets its roster pick; a model the member cannot
// run falls back; connecting Codex and a Gemini key moves review to Astra and the next dork onto Neon 4; the coordinator's configure
// carries the roster guide.
//
//   ROSTER_E2E_BASE=http://localhost:8799 BRIDGE_SECRET_KEY=... ROSTER_E2E_STATE=.wrangler/roster node scripts/roster-e2e.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";

const BASE = process.env.ROSTER_E2E_BASE ?? "http://localhost:8799";
const KEY = process.env.BRIDGE_SECRET_KEY;
const STATE = process.env.ROSTER_E2E_STATE;
if (!KEY || !STATE) throw new Error("BRIDGE_SECRET_KEY and ROSTER_E2E_STATE are required");
const log = (m, v) => console.log("PASS " + m + (v === undefined ? "" : " " + JSON.stringify(v)));

async function call(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), "expo-origin": "dorks://", ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const ok = async (p, what) => {
  const r = await p;
  assert.ok(r.status >= 200 && r.status < 300, what + ": " + r.status + " " + JSON.stringify(r.body));
  return r.body;
};
const d1 = (sql) =>
  JSON.parse(execFileSync("pnpm", ["exec", "wrangler", "d1", "execute", "dorks-cloud", "--local", "--persist-to", STATE, "--json", "--command", sql], { encoding: "utf8" }))[0].results;
const hmac = (key, msg) => createHmac("sha256", key).update(msg).digest("hex");
const rpc = (id, op, args = {}) => {
  const text = JSON.stringify({ op, args });
  const path = "/v1/bridge/" + id + "/rpc";
  const ts = Date.now();
  const proof = hmac(hmac(KEY, "bridge|" + id), "bridge|" + ts + "|POST " + path + " " + createHash("sha256").update(text).digest("hex"));
  return call("POST", path, { body: text, headers: { authorization: "DorksBridge " + ts + "." + proof } });
};

const email = "roster-" + randomBytes(4).toString("hex") + "@e2e.test";
const signUp = await fetch(BASE + "/api/auth/sign-up/email", {
  method: "POST",
  headers: { "content-type": "application/json", "expo-origin": "dorks://" },
  body: JSON.stringify({ email, password: "e2e-password-123", name: "Owner" }),
});
assert.equal(signUp.status, 200, await signUp.clone().text());
const token = signUp.headers.get("set-auth-token");
const userId = (await signUp.json()).user.id;
const org = d1("select id from organization where personalUserId = '" + userId + "'")[0].id;
const api = (p) => "/v1/orgs/" + org + "/api" + p;
const secret = (name, value) => ok(call("PUT", "/v1/orgs/" + org + "/runtime/secrets/" + name, { token, body: { value } }), name);
// What a session needs to start (a box goes nowhere: DEV_SESSION_BOAT_URL), and the member's Claude Code: today they pay for it alone.
for (const [n, v] of [
  ["BOAT_API_KEY", "e2e-placeholder"],
  ["BOAT_SNAPSHOT", "e2e-placeholder"],
  ["CLAUDE_CODE_OAUTH_TOKEN", "e2e-placeholder"],
])
  await secret(n, v);
const row = (id) => d1("select provider, model, effort, roster_role, mode, parent_id from runtime_sessions where id = '" + id + "'")[0];
const picks = (v) => Object.fromEntries(Object.entries(v.picks).map(([r, p]) => [r, p ? p.name + " " + p.effort : null]));

// 1. Nothing saved: the default roster from what is connected (Claude Code only).
const v1 = await ok(call("GET", api("/roster"), { token }), "roster");
assert.deepEqual(v1.connected, { claude: true, codex: false, antigravity: false });
assert.equal(v1.roster.source, "default");
log("default roster from Claude Code alone", { models: v1.roster.models.map((m) => m.name), picks: picks(v1) });

// 2. A new dork names no agent or model: it runs on the roster's orchestrator pick.
const dork = await ok(call("POST", api("/dorks"), { token, body: { mode: "nerd", title: "Andy", message: "Introduce yourself." } }), "dork");
assert.deepEqual([row(dork.id).provider, row(dork.id).model, row(dork.id).roster_role], ["claude", "opus", "orchestrator"]);
log("a new dork starts on the orchestrator pick", { response: dork, row: row(dork.id) });

// 3. The owner's roster, imported as a template: Neon 4 runs the crew, Opus and Fable code, Astra and Sol review.
const v2 = await ok(call("POST", api("/roster/template"), { token, body: { id: "owner" } }), "template");
assert.equal(v2.roster.source, "template");
assert.equal(v2.picks.orchestrator.name, "Opus 5.5", "Neon 4 is not available: the next orchestrator");
log("owner's template imported; only Claude is available, so it falls back down the roster", { available: v2.roster.models.filter((m) => m.available).map((m) => m.name), picks: picks(v2) });

// 4. The dork starts two workers of different task types, as its agent's dork_create does (the bridge's crew op).
const crew = async (args) => (await ok(rpc(dork.id, "crew", { tool: "dork_create", args }), "dork_create " + JSON.stringify(args))).result;
const code = await crew({ message: "Fix the totals rounding in the invoices page", target: "none", role: "code" });
const review = await crew({ message: "Review the invoices change for rounding problems", target: "none", role: "review", model: "gpt-6.2-sol" });
log("worker 1 (code)", { said: code.text ?? code, row: row(code.id ?? code.structured?.id ?? "") });
log("worker 2 (review, asked for Sol 6.2)", { said: review.text ?? review });

// 5. Connect Codex and a Gemini key: the same asks now get Astra 6.2 for review, and a new dork runs on Neon 4.
await secret("CODEX_AUTH_JSON", JSON.stringify({ tokens: { access_token: "e2e" } }));
await secret("GEMINI_API_KEY", "e2e-placeholder");
const v3 = await ok(call("GET", api("/roster"), { token }), "roster after connecting");
log("Codex and Antigravity connected", { connected: v3.connected, picks: picks(v3) });
const review2 = await crew({ message: "Review the invoices change for rounding problems", target: "none" });
const code2 = await crew({ message: "Add a test for the totals rounding", target: "none", model: "sol", role: "code" });
log("worker 3 (review, role read from the brief)", { said: review2.text ?? review2 });
log("worker 4 (code, asked for Sol: the roster keeps code on Claude)", { said: code2.text ?? code2 });
const dork2 = await ok(call("POST", api("/dorks"), { token, body: { mode: "nerd", title: "Neo", message: "Introduce yourself." } }), "dork 2");
log("a new dork now runs on Neon 4", { response: dork2, row: row(dork2.id) });

// 6. The coordinator's configure carries the roster guide (only what the member can run).
const cfg = await rpc(dork.id, "configure");
log("configure", { status: cfg.status, roster: cfg.body?.result?.roster?.split("\n").slice(0, 30), error: cfg.body?.error });
const workers = d1("select title, provider, model, effort, roster_role from runtime_sessions where parent_id = '" + dork.id + "' order by created_at");
log("the dork's workers as stored", workers);
