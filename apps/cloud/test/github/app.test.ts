// node --test test/github/: the Dorks GitHub App's crypto against Node's own: the App JWT from a PKCS#1 key (as GitHub hands
// it out) and a PKCS#8 one, webhook signatures, and the signed install state. No network.
import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, verify } from "node:crypto";
import { test } from "vite-plus/test";
import { appJwt, GithubAppError, installState, mintInstallationToken, readState, signWebhook, verifyWebhook } from "../../src/github/app.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pkcs1 = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
const pkcs8 = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const env = (pem: string) => ({ GITHUB_APP_ID: "1234567", GITHUB_APP_PRIVATE_KEY: pem, GITHUB_APP_CLIENT_SECRET: "client-secret" }) as never;

for (const [form, pem] of [
  ["PKCS#1", pkcs1],
  ["PKCS#8", pkcs8],
  ["PKCS#1 with escaped newlines", pkcs1.replaceAll("\n", "\\n")],
] as const) {
  test(`App JWT from a ${form} key verifies with the public key`, async () => {
    const now = Date.UTC(2026, 10, 26, 12);
    const jwt = await appJwt(env(pem), now);
    const [h, p, s] = jwt.split(".");
    assert.deepEqual(JSON.parse(Buffer.from(h, "base64url").toString()), { alg: "RS256", typ: "JWT" });
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    assert.deepEqual(claims, { iat: now / 1000 - 60, exp: now / 1000 + 540, iss: "1234567" });
    assert.ok(verify("RSA-SHA256", Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, "base64url")));
  });
}

test("webhook signatures: GitHub's HMAC passes; anything else fails", async () => {
  const body = JSON.stringify({ action: "opened", n: 1 });
  const bytes = new TextEncoder().encode(body).buffer as ArrayBuffer;
  const github = `sha256=${createHmac("sha256", "s3cret").update(body).digest("hex")}`;
  assert.equal(await signWebhook("s3cret", body), github);
  assert.equal(await verifyWebhook("s3cret", bytes, github), true);
  assert.equal(await verifyWebhook("s3cret", bytes, github.toUpperCase().replace("SHA256", "sha256")), true);
  assert.equal(await verifyWebhook("other", bytes, github), false);
  assert.equal(await verifyWebhook("s3cret", new TextEncoder().encode(body + " ").buffer as ArrayBuffer, github), false);
  assert.equal(await verifyWebhook("s3cret", bytes, null), false);
  assert.equal(await verifyWebhook("s3cret", bytes, `sha1=${"0".repeat(40)}`), false);
});

test("install state: round-trips, carries the installation, expires, and cannot be forged", async () => {
  const e = env(pkcs1);
  const now = Date.now();
  const s = await installState(e, "org1", "user1", now);
  assert.deepEqual(await readState(e, s, now), { orgId: "org1", userId: "user1" });
  const withInst = await installState(e, "org1", "user1", now, 42);
  assert.deepEqual(await readState(e, withInst, now), { orgId: "org1", userId: "user1", installationId: 42 });
  assert.equal(await readState(e, s, now + 31 * 60_000), null, "expired after 30 minutes");
  const [, sig] = s.split(".");
  const forged = Buffer.from(JSON.stringify({ o: "victim", u: "user1", e: now + 60_000 })).toString("base64url");
  assert.equal(await readState(e, `${forged}.${sig}`, now), null);
  assert.equal(await readState({ ...(e as object), GITHUB_APP_CLIENT_SECRET: "another" } as never, s, now), null, "another key");
});

test("mintInstallationToken: the org's installation for the repo's owner, scoped to that repository, signed as the App", async () => {
  const fakeDb = {
    prepare: (sql: string) => ({
      bind: (orgId: string, owner: string) => ({
        first: async () => (sql.includes("github_installations") && orgId === "org1" && owner.toLowerCase() === "acme" ? { installation_id: 77 } : null),
      }),
    }),
  };
  const calls: { url: string; init: RequestInit }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ token: "ghs_x", expires_at: "2026-11-26T13:00:00Z" }), { status: 201 });
  }) as never;
  try {
    const e = { ...(env(pkcs1) as object), DB: fakeDb, GITHUB_API_URL: "https://gh.test" } as never;
    assert.deepEqual(await mintInstallationToken(e, "org1", "Acme/app"), { token: "ghs_x", expiresAt: Date.UTC(2026, 10, 26, 13) });
    assert.equal(calls[0].url, "https://gh.test/app/installations/77/access_tokens");
    assert.equal(calls[0].init.method, "POST");
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), { repositories: ["app"] });
    const jwt = (calls[0].init.headers as Record<string, string>).authorization.replace("Bearer ", "");
    const [h, p, s] = jwt.split(".");
    assert.ok(verify("RSA-SHA256", Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, "base64url")));
    await mintInstallationToken(e, "org1", "acme/app", { wholeInstallation: true });
    assert.deepEqual(JSON.parse(String(calls[1].init.body)), {}, "a session's token covers the whole installation");
    await assert.rejects(mintInstallationToken(e, "org2", "acme/app"), (err: unknown) => err instanceof GithubAppError && err.status === 404);
  } finally {
    globalThis.fetch = realFetch;
  }
});
