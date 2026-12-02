// The desktop app's sign-in handoff (src/app-handoff.ts) against a running "wrangler dev --local" (DEV=1, DEV_PASSWORD_SIGNIN=1):
// a browser session (the cookie, from dorks.build's origin, with its CORS preflight) gets a code; the app redeems it with the right
// state for a bearer token that works (GET /v1/orgs); a wrong state, a reuse and a code older than 60 s are refused.
//   node scripts/app-handoff-smoke.mjs [base URL, default http://localhost:8787]
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

const BASE = process.argv[2] ?? "http://localhost:8787";
const ORIGIN = "http://localhost:4321"; // the site's dev server: a web origin under DEV=1, as https://dorks.build in production
const t0 = Date.now();
const log = (m) => console.log(`[${String(Date.now() - t0).padStart(6)} ms] ${m}`);
const nonce = () => randomBytes(24).toString("base64url");

const email = `handoff-${randomBytes(4).toString("hex")}@smoke.test`;
const up = await fetch(BASE + "/api/auth/sign-up/email", {
  method: "POST",
  headers: { "content-type": "application/json", origin: ORIGIN },
  body: JSON.stringify({ email, password: "smoke-password-123", name: "Hana" }),
});
assert.equal(up.status, 200, await up.clone().text());
// The browser keeps the session cookie, not a bearer token.
const cookie = up.headers
  .getSetCookie()
  .map((c) => c.split(";")[0])
  .join("; ");
assert.match(cookie, /session_token=/);

const pre = await fetch(BASE + "/v1/app-handoff", { method: "OPTIONS", headers: { origin: ORIGIN, "access-control-request-method": "POST", "access-control-request-headers": "content-type" } });
assert.ok(pre.status < 300 && pre.headers.get("access-control-allow-origin") === ORIGIN && pre.headers.get("access-control-allow-credentials") === "true", `preflight ${pre.status}`);
const evil = await fetch(BASE + "/v1/app-handoff", { method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" } });
assert.equal(evil.headers.get("access-control-allow-origin"), null);
log("CORS: the site's origin may call with credentials; another origin gets no CORS headers");

const issue = async (state, headers = { cookie }) => {
  const r = await fetch(BASE + "/v1/app-handoff", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, ...headers }, body: JSON.stringify({ state }) });
  return { status: r.status, body: await r.json(), allow: r.headers.get("access-control-allow-origin") };
};
const redeem = async (code, state) => {
  const r = await fetch(BASE + "/v1/app-handoff/redeem", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code, state }) });
  return { status: r.status, body: await r.json() };
};

assert.equal((await issue(nonce(), {})).status, 401, "no session, no code");
assert.equal((await issue("short")).status, 400, "a state that is not a nonce");

const state = nonce();
const got = await issue(state);
assert.equal(got.status, 200, JSON.stringify(got.body));
assert.equal(got.allow, ORIGIN);
assert.ok(typeof got.body.code === "string" && got.body.code.length >= 40 && got.body.expiresAt - Date.now() <= 60_000);
const ok = await redeem(got.body.code, state);
assert.equal(ok.status, 200, JSON.stringify(ok.body));
const orgs = await fetch(BASE + "/v1/orgs", { headers: { authorization: `Bearer ${ok.body.token}` } });
assert.equal(orgs.status, 200);
const list = await orgs.json();
log(`cookie session -> code; redeem with its state -> a new session token; GET /v1/orgs with it -> 200 (${JSON.stringify(list).slice(0, 120)})`);
const browser = await fetch(BASE + "/api/auth/get-session", { headers: { cookie } }).then((r) => r.json());
const app = await fetch(BASE + "/api/auth/get-session", { headers: { authorization: `Bearer ${ok.body.token}` } }).then((r) => r.json());
assert.equal(app.user.email, email);
assert.notEqual(app.session.id, browser.session.id, "the app gets its own session");
log("the app's session is the same user, a session of its own");

const reuse = await redeem(got.body.code, state);
assert.equal(reuse.status, 403);
const wrong = await issue(nonce());
const wrongState = await redeem(wrong.body.code, nonce());
assert.equal(wrongState.status, 403);
assert.equal((await redeem(wrong.body.code, "x".repeat(16))).status, 403, "a wrong state burns the code");
assert.equal((await redeem("not-a-code", state)).status, 403);
log(`refused: reuse ${reuse.status}, wrong state ${wrongState.status} (and the code is burned), unknown code 403`);

const late = nonce();
const old = await issue(late);
log("waiting 61 s for a code to expire");
await new Promise((r) => setTimeout(r, 61_000));
const expired = await redeem(old.body.code, late);
assert.equal(expired.status, 403);
log(`refused after 61 s: ${expired.status} ${expired.body.error?.message ?? JSON.stringify(expired.body)}`);
console.log("app handoff smoke: all checks passed");
