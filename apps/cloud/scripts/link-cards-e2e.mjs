// Link cards (src/runtime/linkCards.ts) against a running "wrangler dev --local" (DEV_PASSWORD_SIGNIN=1, BRIDGE_SECRET_KEY set in
// .dev.vars, local migrations applied), with the internet reachable. Usage: node scripts/link-cards-e2e.mjs [base URL, default http://localhost:8787]
// Members' GET /v1/orgs/:orgId/api/links?url= (the web's LinkCard), its guard and cache, then the bridge's share_link op (link_share) on a
// session row written straight into the local D1 (no box needed).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash, createHmac } from "node:crypto";

const BASE = process.argv[2] ?? "http://localhost:8787";
const log = (m) => console.log("  ok", m);
const json = { "content-type": "application/json", "expo-origin": "dorks://" };
const vars = Object.fromEntries(
  readFileSync(new URL("../.dev.vars", import.meta.url), "utf8")
    .split("\n")
    .filter((l) => /^\w+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
);
assert.ok(vars.BRIDGE_SECRET_KEY, "set BRIDGE_SECRET_KEY in .dev.vars");

async function signUp(name) {
  const email = `${name}-${crypto.randomUUID().slice(0, 8)}@links.test`;
  const res = await fetch(BASE + "/api/auth/sign-up/email", { method: "POST", headers: json, body: JSON.stringify({ email, password: "links-password-123", name }) });
  assert.equal(res.status, 200, await res.clone().text());
  return res.headers.get("set-auth-token");
}
const auth = (token) => ({ authorization: `Bearer ${token}` });
const ada = await signUp("ada");
const bob = await signUp("bob");
const created = await fetch(BASE + "/api/auth/organization/create", {
  method: "POST",
  headers: { ...json, ...auth(ada) },
  body: JSON.stringify({ name: "Links", slug: `links-${crypto.randomUUID().slice(0, 8)}` }),
});
assert.equal(created.status, 200, await created.clone().text());
const orgId = (await created.json()).id;
const card = async (token, url) => {
  const t = Date.now();
  const res = await fetch(`${BASE}/v1/orgs/${orgId}/api/links?url=${encodeURIComponent(url)}`, { headers: auth(token) });
  return { status: res.status, body: await res.json(), ms: Date.now() - t };
};

// --- Real pages ---
for (const url of ["https://github.com/cloudflare/workerd", "https://developers.cloudflare.com/workers/", "https://www.rfc-editor.org/rfc/rfc9110"]) {
  const r = await card(ada, url);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.unfurled, true, `${url}: ${JSON.stringify(r.body)}`);
  assert.ok(r.body.title);
  log(`${url} -> ${JSON.stringify(r.body)} (${r.ms} ms)`);
}
const again = await card(ada, "https://github.com/cloudflare/workerd#readme");
assert.equal(again.body.url, "https://github.com/cloudflare/workerd#readme");
log(`the same page again, with a #fragment, comes from D1 (${again.ms} ms)`);

// --- Fallbacks: the guard and unreadable pages ---
for (const url of [
  "http://127.0.0.1:8787/",
  "http://localhost/",
  "http://169.254.169.254/latest/meta-data/",
  "http://[::1]/",
  "http://2130706433/",
  "http://localtest.me/",
  "https://github.com/cloudflare/workerd/pull/999999999",
  "https://example.com:8443/",
]) {
  const r = await card(ada, url);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.unfurled, false, `${url}: ${JSON.stringify(r.body)}`);
  assert.equal(r.body.title, undefined);
  log(`${url} -> fallback ${JSON.stringify(r.body)}`);
}

// --- Refusals ---
assert.equal((await card(ada, "javascript:alert(1)")).status, 400);
assert.equal((await card(ada, "")).status, 400);
assert.equal((await card(bob, "https://github.com/cloudflare/workerd")).status, 404);
log("a non-web URL is 400, a non-member 404");

// --- The bridge's share_link, on a session row of the org ---
const sid = crypto.randomUUID().replaceAll("-", "").slice(0, 24);
const now = Date.now();
execFileSync(
  "wrangler",
  [
    "d1",
    "execute",
    "dorks-cloud",
    "--local",
    "--command",
    `insert into runtime_sessions (id, org_id, title, state, created_at, last_activity_at) values ('${sid}', '${orgId}', 'links', 'idle', ${now}, ${now})`,
  ],
  { stdio: "ignore" },
);
const secret = createHmac("sha256", vars.BRIDGE_SECRET_KEY).update(`bridge|${sid}`).digest("hex");
async function rpc(op, args) {
  const path = `/v1/bridge/${sid}/rpc`;
  const body = JSON.stringify({ op, args });
  const ts = String(Date.now());
  const digest = `POST ${path} ${createHash("sha256").update(body).digest("hex")}`;
  const proof = createHmac("sha256", secret).update(`bridge|${ts}|${digest}`).digest("hex");
  const res = await fetch(BASE + path, { method: "POST", headers: { "content-type": "application/json", authorization: `DorksBridge ${ts}.${proof}` }, body });
  return { status: res.status, body: await res.json() };
}
const shared = await rpc("share_link", { url: "https://github.com/cloudflare/workers-sdk" });
assert.equal(shared.status, 200, JSON.stringify(shared.body));
assert.equal(shared.body.result.card.unfurled, true);
assert.match(shared.body.result.card.imageId ?? "", /^[0-9a-f]{32}$/, "a share keeps the page's picture");
assert.ok(!JSON.stringify(shared.body.result).includes("githubassets"), "the card never names the third-party picture");
log(`share_link -> ${JSON.stringify(shared.body.result)}`);
const pic = await fetch(`${BASE}/v1/orgs/${orgId}/api/images/${shared.body.result.card.imageId}?w=640`, { headers: auth(ada) });
assert.equal(pic.status, 200);
assert.match(pic.headers.get("content-type") ?? "", /^image\/(png|jpeg|webp|gif)$/);
log(`its picture is a chat image a member loads from Dorks (${pic.headers.get("content-type")}, ${(await pic.arrayBuffer()).byteLength} bytes)`);
const viewed = await card(ada, "https://github.com/cloudflare/workers-sdk");
assert.equal(viewed.body.imageId, shared.body.result.card.imageId);
log("a member reading the card gets the same picture id");
assert.equal((await fetch(`${BASE}/v1/orgs/${orgId}/api/images/${shared.body.result.card.imageId}`, { headers: auth(bob) })).status, 404);
log("a non-member cannot load the picture");
const blocked = await rpc("share_link", { url: "http://localhost:3000/" });
assert.equal(blocked.body.result.card.unfurled, false);
assert.match(blocked.body.result.reason, /public internet/);
log(`share_link of a box URL -> ${JSON.stringify(blocked.body.result)}`);
assert.equal((await rpc("share_link", { url: "ftp://example.com/" })).status, 400);
log("share_link of a non-web URL is 400");
console.log("link cards: all ok");
