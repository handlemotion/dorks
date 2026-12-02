// Profile pictures, org logos and sessions (src/profile.ts) against a running "wrangler dev --local" (DEV_PASSWORD_SIGNIN=1).
// Usage: node scripts/profile-e2e.mjs [base URL, default http://localhost:8787] [--keep]: --keep leaves the last avatar and logo in
// place and prints the account, for checking the app against it.
import assert from "node:assert/strict";
import { deflateSync, crc32 } from "node:zlib";

const BASE = process.argv.find((a, i) => i >= 2 && !a.startsWith("--")) ?? "http://localhost:8787";
const keep = process.argv.includes("--keep");
const log = (m) => console.log("  ok", m);
const json = { "content-type": "application/json", "expo-origin": "dorks://" };

/** A w×h RGB PNG with a diagonal gradient: a real image for the Images binding to crop. */
function png(w, h, seed = 0) {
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
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = (x * 255) / w;
      raw[o + 1] = (y * 255) / h;
      raw[o + 2] = (seed * 97) % 256;
    }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

/** Width and height of a WebP (VP8, VP8L or VP8X). */
function webpSize(b) {
  assert.equal(b.subarray(0, 4).toString(), "RIFF");
  assert.equal(b.subarray(8, 12).toString(), "WEBP");
  const kind = b.subarray(12, 16).toString();
  if (kind === "VP8X") return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
  if (kind === "VP8L") {
    const v = b.readUInt32LE(21);
    return [1 + (v & 0x3fff), 1 + ((v >> 14) & 0x3fff)];
  }
  return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
}

const call = (method, path, { token, body, type } = {}) =>
  fetch(BASE + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(type ? { "content-type": type } : body !== undefined ? json : {}) },
    body: body === undefined ? undefined : type ? body : JSON.stringify(body),
  });

async function signUp(name) {
  const email = `${name}-${crypto.randomUUID().slice(0, 8)}@profile.test`;
  const res = await fetch(BASE + "/api/auth/sign-up/email", { method: "POST", headers: json, body: JSON.stringify({ email, password: "profile-password-123", name }) });
  assert.equal(res.status, 200, await res.clone().text());
  return { email, token: res.headers.get("set-auth-token") };
}
async function signIn(email) {
  const res = await fetch(BASE + "/api/auth/sign-in/email", { method: "POST", headers: json, body: JSON.stringify({ email, password: "profile-password-123" }) });
  assert.equal(res.status, 200);
  return res.headers.get("set-auth-token");
}
const me = async (token) => (await (await call("GET", "/api/auth/get-session", { token })).json())?.user;

const ada = await signUp("ada");
const bob = await signUp("bob");

// --- The name: Better Auth's update-user ---
assert.equal((await call("POST", "/api/auth/update-user", { token: ada.token, body: { name: "Ada Lovelace" } })).status, 200);
assert.equal((await me(ada.token)).name, "Ada Lovelace");
log("update-user renames the account");

// --- Avatar upload: cropped to a 512 px square WebP, cached for a year ---
const up = await call("POST", "/v1/me/avatar", { token: ada.token, body: png(900, 600, 1), type: "image/png" });
assert.equal(up.status, 200, await up.clone().text());
const { image } = await up.json();
assert.match(image, /\/v1\/images\/u\/[\w-]+\/[\w-]+\.webp$/);
assert.equal((await me(ada.token)).image, image);
const got = await fetch(image.replace(/^https?:\/\/[^/]+/, BASE));
assert.equal(got.status, 200);
assert.equal(got.headers.get("content-type"), "image/webp");
assert.equal(got.headers.get("cache-control"), "public, max-age=31536000, immutable");
assert.deepEqual(webpSize(Buffer.from(await got.arrayBuffer())), [512, 512]);
log(`a 900×600 PNG is stored as a 512×512 WebP and served with immutable caching (${image})`);

// A new picture replaces the old one, whose object is deleted.
const second = await (await call("POST", "/v1/me/avatar", { token: ada.token, body: png(300, 500, 2), type: "image/png" })).json();
assert.notEqual(second.image, image);
assert.equal((await fetch(image.replace(/^https?:\/\/[^/]+/, BASE))).status, 404);
log("a second upload replaces the first and deletes it");

// --- Limits ---
assert.equal((await call("POST", "/v1/me/avatar", { token: ada.token, body: Buffer.alloc(2 * 1024 * 1024 + 1, 1), type: "image/png" })).status, 413);
assert.equal((await call("POST", "/v1/me/avatar", { token: ada.token, body: Buffer.from("GIF89a..."), type: "image/gif" })).status, 415);
assert.equal((await call("POST", "/v1/me/avatar", { token: ada.token, body: Buffer.from("not really a png at all"), type: "image/png" })).status, 415);
assert.equal((await call("POST", "/v1/me/avatar", { body: png(10, 10), type: "image/png" })).status, 401);
assert.equal((await me(ada.token)).image, second.image);
log("over 2 MB is 413, other types and fake PNGs are 415, no session is 401, and the picture is unchanged");

// --- Sessions ---
const other = await signIn(ada.email);
const listed = await (await call("GET", "/v1/me/sessions", { token: ada.token })).json();
assert.equal(listed.length, 2);
assert.equal(listed.filter((s) => s.current).length, 1);
assert.ok(
  listed.every((s) => !("token" in s)),
  "no tokens in the list",
);
const otherId = (await (await call("GET", "/v1/me/sessions", { token: other })).json()).find((s) => s.current).id;
assert.equal((await call("DELETE", `/v1/me/sessions/${otherId}`, { token: bob.token })).status, 404, "not bob's session");
assert.equal((await call("DELETE", `/v1/me/sessions/${otherId}`, { token: ada.token })).status, 200);
assert.equal((await call("GET", "/v1/me/sessions", { token: other })).status, 401);
const third = await signIn(ada.email);
assert.deepEqual(await (await call("DELETE", "/v1/me/sessions", { token: ada.token })).json(), { signedOut: 1 });
assert.equal((await call("GET", "/v1/me/sessions", { token: third })).status, 401);
assert.equal((await call("GET", "/v1/me/sessions", { token: ada.token })).status, 200);
log("sessions are listed without tokens, one is signed out by id, and 'sign out the others' keeps the caller's");

// --- Org logo: the owner of a team; anyone else is refused ---
const orgRes = await call("POST", "/api/auth/organization/create", { token: ada.token, body: { name: "Analytical Engines", slug: `ae-${crypto.randomUUID().slice(0, 6)}` } });
assert.equal(orgRes.status, 200, await orgRes.clone().text());
const org = await orgRes.json();
assert.equal((await call("POST", `/v1/orgs/${org.id}/logo`, { token: bob.token, body: png(64, 64), type: "image/png" })).status, 404);
const logoRes = await call("POST", `/v1/orgs/${org.id}/logo`, { token: ada.token, body: png(640, 640, 3), type: "image/png" });
assert.equal(logoRes.status, 200, await logoRes.clone().text());
const { logo } = await logoRes.json();
assert.match(logo, /\/v1\/images\/o\//);
const orgs = await (await call("GET", "/v1/orgs", { token: ada.token })).json();
assert.equal(orgs.find((o) => o.id === org.id).logo, logo);
assert.equal((await fetch(logo.replace(/^https?:\/\/[^/]+/, BASE))).status, 200);
log("the owner sets the team's logo (in /v1/orgs); a non-member gets 404");

if (!keep) {
  assert.equal((await call("DELETE", `/v1/orgs/${org.id}/logo`, { token: ada.token })).status, 200);
  assert.equal((await fetch(logo.replace(/^https?:\/\/[^/]+/, BASE))).status, 404);
  assert.equal((await call("DELETE", "/v1/me/avatar", { token: ada.token })).status, 200);
  assert.equal((await me(ada.token)).image, null);
  assert.equal((await fetch(second.image.replace(/^https?:\/\/[^/]+/, BASE))).status, 404);
  log("removing the logo and the avatar deletes their objects");
} else console.log("kept:", { email: ada.email, token: ada.token, orgId: org.id });
console.log("profile e2e: all passed");
