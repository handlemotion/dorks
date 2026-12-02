// Chat images of cloud sessions (src/runtime/chatImages.ts) against a running "wrangler dev --local" (DEV_PASSWORD_SIGNIN=1,
// BRIDGE_SECRET_KEY set in .dev.vars, local migrations applied). Usage: node scripts/chat-images-e2e.mjs [base URL, default http://localhost:8787]
// The composer's upload (POST /v1/orgs/:orgId/api/images) and its read, then the bridge's share_image and get_image ops on a
// session row written straight into the local D1 (no box needed).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { deflateSync, crc32 } from "node:zlib";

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

/** A w×h RGB PNG; `noise` makes it incompressible (a large file). */
function png(w, h, noise = false) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = noise ? randomBytes((w * 3 + 1) * h) : Buffer.alloc((w * 3 + 1) * h, 0x40);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0; // filter byte: none
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: noise ? 0 : 6 })), chunk("IEND", Buffer.alloc(0))]);
}

async function signUp(name) {
  const email = `${name}-${crypto.randomUUID().slice(0, 8)}@images.test`;
  const res = await fetch(BASE + "/api/auth/sign-up/email", { method: "POST", headers: json, body: JSON.stringify({ email, password: "images-password-123", name }) });
  assert.equal(res.status, 200, await res.clone().text());
  return res.headers.get("set-auth-token");
}
const auth = (token) => ({ authorization: `Bearer ${token}` });
const upload = (token, orgId, body, type = "image/png") => fetch(`${BASE}/v1/orgs/${orgId}/api/images`, { method: "POST", headers: { ...auth(token), "content-type": type }, body });
const read = (token, orgId, id) => fetch(`${BASE}/v1/orgs/${orgId}/api/images/${id}`, { headers: auth(token) });

const ada = await signUp("ada");
const bob = await signUp("bob");
const created = await fetch(BASE + "/api/auth/organization/create", {
  method: "POST",
  headers: { ...json, ...auth(ada) },
  body: JSON.stringify({ name: "Images", slug: `images-${crypto.randomUUID().slice(0, 8)}` }),
});
assert.equal(created.status, 200, await created.clone().text());
const orgId = (await created.json()).id;

// --- The composer's upload ---
const small = png(64, 48);
const up = await upload(ada, orgId, small);
assert.equal(up.status, 201, await up.clone().text());
const { id } = await up.json();
assert.match(id, /^[0-9a-f]{32}$/);
const got = await read(ada, orgId, id);
assert.equal(got.status, 200);
assert.equal(got.headers.get("content-type"), "image/png");
assert.ok(Buffer.from(await got.arrayBuffer()).equals(small));
log(`a member uploads a PNG (201 {id: ${id.slice(0, 8)}…}) and reads the same bytes back`);

assert.equal((await upload(bob, orgId, small)).status, 404);
assert.equal((await upload(ada, orgId, Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/svg+xml")).status, 415);
assert.equal((await upload(ada, orgId, Buffer.alloc(0))).status, 400);
assert.equal((await upload(ada, orgId, Buffer.alloc(8 * 1024 * 1024 + 1, 1))).status, 413);
log("a non-member gets 404; SVG 415, empty 400, past 8 MB 413");

const big = png(1400, 1000, true);
assert.ok(big.length > 1_900_000);
const bigUp = await upload(ada, orgId, big);
if (bigUp.status === 201) {
  const b = await read(ada, orgId, (await bigUp.json()).id);
  const bytes = Buffer.from(await b.arrayBuffer());
  assert.equal(b.headers.get("content-type"), "image/webp");
  assert.ok(bytes.length <= 1_900_000);
  log(`a ${(big.length / 1e6).toFixed(1)} MB PNG is stored as a ${(bytes.length / 1e6).toFixed(2)} MB WebP (a D1 row holds 2 MB)`);
} else {
  assert.equal(bigUp.status, 413, await bigUp.clone().text());
  log("a PNG past 1.9 MB is refused with 413 (no Images binding here to re-encode it)");
}

// --- The bridge's ops, on a session row of the org ---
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
    `insert into runtime_sessions (id, org_id, title, state, created_at, last_activity_at) values ('${sid}', '${orgId}', 'images', 'idle', ${now}, ${now})`,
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
  assert.equal(res.status, 200, `${op}: ${await res.clone().text()}`);
  return (await res.json()).result;
}

const shot = png(300, 200);
const shared = await rpc("share_image", { data: shot.toString("base64"), caption: "a screenshot" });
assert.match(shared.id, /^[0-9a-f]{32}$/);
assert.deepEqual([shared.width, shared.height], [300, 200]);
const back = await rpc("get_image", { id: shared.id });
assert.equal(back.mime, "image/png");
assert.ok(Buffer.from(back.data, "base64").equals(shot));
assert.equal((await read(ada, orgId, shared.id)).status, 200);
log("share_image stores the agent's screenshot (300×200) for members; get_image hands the same bytes back");

// --- Chat details' Artifacts: the session view lists the shared screenshots, oldest first; attachments stay out ---
const view = async () => {
  const res = await fetch(`${BASE}/v1/orgs/${orgId}/api/dorks/${sid}`, { headers: auth(ada) });
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()).images;
};
const second = await rpc("share_image", { data: png(2400, 1500).toString("base64"), caption: "  a  wide\nscreenshot " });
let images = await view();
assert.deepEqual(
  images.map((i) => [i.id, i.caption, i.width, i.height]),
  [
    [shared.id, "a screenshot", 300, 200],
    [second.id, "a wide screenshot", 2400, 1500],
  ],
);
assert.ok(images.every((i) => typeof i.createdAt === "number"));
const listed = await (await fetch(`${BASE}/v1/orgs/${orgId}/api/dorks`, { headers: auth(ada) })).json();
assert.deepEqual(listed.find((d) => d.id === sid).images, []);
assert.equal((await fetch(`${BASE}/v1/orgs/${orgId}/api/dorks/${sid}`, { headers: auth(bob) })).status, 404);
log("the session view lists both screenshots oldest first with caption and size; the list stays light; a non-member gets 404");

// --- Smaller copies for the tiles (?w=): a WebP made once and stored; an image already narrow is served as it is ---
const full = Buffer.from(await (await read(ada, orgId, second.id)).arrayBuffer());
const thumbRead = async (imageId, w) => {
  const t0 = performance.now();
  const res = await fetch(`${BASE}/v1/orgs/${orgId}/api/images/${imageId}?w=${w}`, { headers: auth(ada) });
  assert.equal(res.status, 200);
  return { type: res.headers.get("content-type"), bytes: Buffer.from(await res.arrayBuffer()), ms: Math.round(performance.now() - t0) };
};
const first = await thumbRead(second.id, 600);
const again = await thumbRead(second.id, 640);
assert.ok(first.bytes.equals(again.bytes));
const stored = JSON.parse(
  execFileSync("wrangler", ["d1", "execute", "dorks-cloud", "--local", "--json", "--command", `select width, mime, length(data) as n from org_image_thumbs where id = '${second.id}'`], {
    encoding: "utf8",
  }),
)[0].results;
assert.deepEqual(
  stored.map((r) => r.width),
  [640],
);
if (first.type === "image/webp") {
  assert.ok(first.bytes.length < full.length);
  log(`?w=600 serves a ${(first.bytes.length / 1e3).toFixed(0)} kB WebP of the ${(full.length / 1e3).toFixed(0)} kB original (${first.ms} ms), stored once and read back (${again.ms} ms)`);
} else {
  assert.ok(first.bytes.equals(full));
  log("?w=600 serves the original (no Images binding here to make a copy), and remembers that");
}
const narrow = await thumbRead(shared.id, 640);
assert.equal(narrow.type, "image/png");
assert.ok(narrow.bytes.equals(shot));
log("a 300 px screenshot asked for at 640 is the original itself");

// --- A looping agent: the session keeps its newest screenshots, with their copies ---
const tiny = png(8, 8).toString("base64");
for (let i = 0; i < 200; i++) await rpc("share_image", { data: tiny });
images = await view();
assert.equal(images.length, 200);
assert.ok(!images.some((i) => i.id === shared.id || i.id === second.id));
assert.equal((await read(ada, orgId, second.id)).status, 404);
const left = JSON.parse(
  execFileSync("wrangler", ["d1", "execute", "dorks-cloud", "--local", "--json", "--command", `select count(*) as n from org_image_thumbs where id = '${second.id}'`], { encoding: "utf8" }),
)[0].results[0].n;
assert.equal(left, 0);
log("past 200 shared screenshots the oldest go, bytes and copies included");

assert.equal(await rpc("get_image", { id }), null);
assert.equal(await rpc("get_image", { id: "../etc" }), null);
log("get_image refuses an upload no message of this session named, and a malformed id");
console.log("chat images e2e passed");
