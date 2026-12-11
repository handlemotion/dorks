// The model guide end to end (docs/roster.md) against a running "wrangler dev --local" with DEV=1, DEV_PLAN=teams, HOSTED_CODEX=1 and
// DEV_SESSION_BOAT_URL pointing nowhere (no box is made). A member with only Claude Code connected gets the default guide; a new dork
// (no agent or model named) starts on its pick for running the crew; the owner's guide is saved as text; the dork starts workers of
// different task types through its crew op, as its agent's dork_create does, and each gets the guide's pick; a model the member cannot
// run, or one the guide's rules forbid, is replaced; connecting Codex and a Gemini key moves review to Astra and the next dork onto
// Neon 4; the coordinator's configure carries the guide; with Claude Code gone, a code task runs on the best connected model and the
// result, the stored row and the dork's guide say the guide prefers Claude but it isn't connected.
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
const OWNER_GUIDE = [
  "Neon 4 runs the crew: orchestration and specs, at high or medium effort.",
  "Opus 5.5 is the default for merge-ready code, architecture and everyday UI, at high effort.",
  "Fable 5.2 for creative work, UI systems and polish, at high or medium effort.",
  "Astra 6.2 and Sol 6.2 for review, sweeps, deep dives, research and computer use; Sol 6.1 when 6.2 is busy.",
  "Claude writes all code; OpenAI models only review, research, use the computer and do visual checks.",
  "Keep judgement, architecture and UI on Claude.",
  "No max reasoning.",
].join("\n");
const canRun = (v) => v.models.filter((m) => m.available).map((m) => m.name);

// 1. Nothing saved: the default roster from what is connected (Claude Code only).
const v1 = await ok(call("GET", api("/roster"), { token }), "roster");
assert.deepEqual(v1.connected, { claude: true, codex: false, antigravity: false });
assert.equal(v1.roster.source, "default");
log("default guide from Claude Code alone", { guide: v1.roster.guide, canRun: canRun(v1) });

// 2. A new dork names no agent or model: it runs on the roster's orchestrator pick.
const dork = await ok(call("POST", api("/dorks"), { token, body: { mode: "nerd", title: "Andy", message: "Introduce yourself." } }), "dork");
assert.deepEqual([row(dork.id).provider, row(dork.id).model, row(dork.id).roster_role], ["claude", "opus", "orchestrator"]);
log("a new dork starts on the orchestrator pick", { response: dork, row: row(dork.id) });

// 3. The owner's guide, saved as text.
const v2 = await ok(call("PUT", api("/roster"), { token, body: { guide: OWNER_GUIDE } }), "save guide");
assert.equal(v2.roster.source, "custom");
assert.match(v2.markdown, /Claude writes all code/);
log("owner's guide saved; only Claude can run", { canRun: canRun(v2) });

// 4. The dork starts two workers of different task types, as its agent's dork_create does (the bridge's crew op).
const crew = async (args) => (await ok(rpc(dork.id, "crew", { tool: "dork_create", args }), "dork_create " + JSON.stringify(args))).result;
const code = await crew({ message: "Fix the totals rounding in the invoices page", target: "none", role: "code" });
// A model named on purpose that the member cannot run is refused with what they can run, never swapped for another.
const noSol = await rpc(dork.id, "crew", { tool: "dork_create", args: { message: "Review the invoices change for rounding problems", target: "none", role: "review", model: "gpt-6.2-sol" } });
assert.match(JSON.stringify(noSol.body), /Sol 6\.2 cannot run \(Codex is not connected\).*Models you can run now: Opus 5\.5/);
const noNeon = await rpc(dork.id, "crew", { tool: "dork_create", args: { message: "Write the spec", target: "none", model: "neon-4" } });
assert.match(JSON.stringify(noNeon.body), /Neon 4 cannot run/);
log("worker 1 (code)", { said: code.text ?? code, row: row(code.id ?? code.structured?.id ?? "") });
log("Sol 6.2 and Neon 4 refused while not connected", { sol: noSol.body, neon: noNeon.body });

// 5. Connect Codex and a Gemini key: the same asks now get Astra 6.2 for review, and a new dork runs on Neon 4.
await secret("CODEX_AUTH_JSON", JSON.stringify({ tokens: { access_token: "e2e" } }));
await secret("GEMINI_API_KEY", "e2e-placeholder");
const v3 = await ok(call("GET", api("/roster"), { token }), "roster after connecting");
log("Codex and Antigravity connected", { connected: v3.connected, canRun: canRun(v3) });
const review2 = await crew({ message: "Review the invoices change for rounding problems", target: "none" });
const neon = await crew({ message: "Write the spec for the invoices rounding fix", target: "none", model: "neon-4" });
log("worker (model neon-4 starts an Antigravity worker)", { said: neon.text ?? neon, row: row(neon.id ?? "") });
assert.match(JSON.stringify(neon), /Neon 4/);
const code2 = await crew({ message: "Add a test for the totals rounding", target: "none", model: "sol", role: "code" });
log("worker 3 (review, role read from the brief)", { said: review2.text ?? review2 });
log("worker 4 (code, asked for Sol: the guide keeps code on Claude)", { said: code2.text ?? code2 });
assert.match(JSON.stringify(code2), /your guide keeps code on Anthropic/);
const dork2 = await ok(call("POST", api("/dorks"), { token, body: { mode: "nerd", title: "Neo", message: "Introduce yourself." } }), "dork 2");
log("a new dork now runs on Neon 4", { response: dork2, row: row(dork2.id) });

// 6. The coordinator's configure carries the roster guide (only what the member can run).
const cfg = await rpc(dork.id, "configure");
assert.match(cfg.body?.result?.roster ?? "", /# Model guide/);
log("configure", { status: cfg.status, roster: cfg.body?.result?.roster?.split("\n").slice(0, 30), error: cfg.body?.error });
const workers = d1("select title, provider, model, effort, roster_role from runtime_sessions where parent_id = '" + dork.id + "' order by created_at");
log("the dork's workers as stored", workers);

// 7. A rule is a preference among what can run: with Claude Code disconnected, a code task runs on the best connected model (not
// refused), the result says the guide prefers Claude, and the row keeps it for the worker's card. Review still goes to Astra.
await ok(call("DELETE", "/v1/orgs/" + org + "/runtime/secrets/CLAUDE_CODE_OAUTH_TOKEN", { token }), "disconnect Claude Code");
const v4 = await ok(call("GET", api("/roster"), { token }), "guide without Claude");
assert.match(v4.markdown, /## Preferred but not connected/);
assert.match(v4.markdown, /- code: Your guide prefers Claude for code, but Claude Code isn't connected\./);
const moved = await crew({ message: "Add the invoices table and its migration, then open a pr", target: "none" });
assert.match(JSON.stringify(moved), /Your guide prefers Claude for code, but Claude Code isn't connected/);
const movedId = moved.id ?? moved.structured?.id;
const movedRow = d1("select provider, model, effort, roster_role, roster_prefers from runtime_sessions where id = '" + movedId + "'")[0];
// Neon 4: Antigravity is connected too, and the guide keeps OpenAI models off code ("OpenAI models only review"), so Sol is not it.
assert.equal(movedRow.provider, "antigravity");
assert.equal(movedRow.roster_prefers, "claude");
const movedView = await ok(call("GET", api("/dorks/" + movedId), { token }), "worker view");
log("Claude Code disconnected: the code task runs on another connected model and says so", {
  said: moved.text ?? moved,
  row: movedRow,
  rosterPrefers: movedView.rosterPrefers ?? movedView.dork?.rosterPrefers,
  canRun: canRun(v4),
});
const review3 = await crew({ message: "Review the billing API's invoice totals and report what is off", target: "none" });
log("worker 5 (review) still on Astra", { said: review3.text ?? review3 });
assert.match(JSON.stringify(review3), /Astra 6\.2/);

// 8. Nothing connected at all: the guide has nothing to pick from, so the old default stands (the caller's Claude, which the box may
// still run), with no preference note; the guide never refuses a task on its own.
await ok(call("DELETE", "/v1/orgs/" + org + "/runtime/secrets/CODEX_AUTH_JSON", { token }), "disconnect Codex");
await ok(call("DELETE", "/v1/orgs/" + org + "/runtime/secrets/GEMINI_API_KEY", { token }), "disconnect Antigravity");
const v5 = await ok(call("GET", api("/roster"), { token }), "guide with nothing connected");
assert.equal(canRun(v5).length, 0);
const none = await crew({ message: "Add the invoices table and its migration, then open a pr", target: "none" });
assert.doesNotMatch(JSON.stringify(none), /prefers/);
assert.equal(d1("select roster_prefers from runtime_sessions where id = '" + none.id + "'")[0].roster_prefers, null);
log("nothing connected: no pick, the caller's default, no preference note", { said: none });
