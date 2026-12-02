import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { authorizeUrl, clientMetadata, discover, GrantGone, isFresh, MARGIN_MS, oauthClient, randomToken, tokenRequest, type OAuthSealed } from "../../src/runtime/mcpOAuthFlow.ts";
// @ts-expect-error a plain .mjs script
import { startOAuthMcpServer } from "../../scripts/oauth-mcp-server.mjs";

const HOSTED_ORIGIN = "https://cloud.example.test";
const REDIRECT = "http://localhost:8787/oauth/mcp/callback";

test("discovery, registration, PKCE code flow, rotating refresh and a reused refresh token", async () => {
  const srv = await startOAuthMcpServer({ tokenTtl: 120 });
  try {
    assert.equal(await discover(fetch, "https://example.invalid/mcp", {}), null);
    const d = await discover(fetch, srv.url, {});
    assert.ok(d);
    assert.equal(d.issuer, srv.origin);
    assert.equal(d.resource, srv.url);
    assert.equal(d.scope, "notes.read offline_access"); // the challenge's scope, plus offline_access the server offers
    const client = await oauthClient(fetch, d, REDIRECT, "notes");
    assert.deepEqual([client.auth, client.redirectUri], ["none", REDIRECT]);

    const verifier = randomToken();
    const state = randomToken();
    const url = new URL(await authorizeUrl(d, client, verifier, state));
    assert.deepEqual([url.searchParams.get("code_challenge_method"), url.searchParams.get("resource"), url.searchParams.get("state")], ["S256", srv.url, state]);
    const back = new URL((await fetch(url, { redirect: "manual" })).headers.get("location")!);
    assert.equal(back.origin + back.pathname, REDIRECT);
    const code = back.searchParams.get("code")!;

    const o: OAuthSealed = { ...d, client };
    await assert.rejects(tokenRequest(fetch, o, { grant_type: "authorization_code", code, code_verifier: "wrong" }), GrantGone); // PKCE checked (and the code burnt)
    const back2 = new URL((await fetch(await authorizeUrl(d, client, verifier, state), { redirect: "manual" })).headers.get("location")!);
    const t = await tokenRequest(fetch, o, { grant_type: "authorization_code", code: back2.searchParams.get("code")!, code_verifier: verifier }, 1000);
    assert.equal(t.expiresAt, 1000 + 120_000);
    assert.ok(t.refresh);
    assert.equal(isFresh(t, undefined, 1000), true);
    assert.equal(isFresh(t, t.access, 1000), false); // the bridge saw it refused
    assert.equal(isFresh(t, undefined, t.expiresAt! - MARGIN_MS), false); // about to expire

    const mcp = (token: string) =>
      fetch(srv.url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "secret_word" } }),
      });
    assert.match(JSON.stringify(await (await mcp(t.access)).json()), new RegExp(srv.word));
    const t2 = await tokenRequest(fetch, o, { grant_type: "refresh_token", refresh_token: t.refresh! });
    assert.notEqual(t2.refresh, t.refresh);
    assert.equal((await mcp(t2.access)).status, 200);
    // Using the rotated-out refresh token again revokes the grant: why mcp_token refreshes one at a time.
    await assert.rejects(tokenRequest(fetch, o, { grant_type: "refresh_token", refresh_token: t.refresh! }), GrantGone);
    await assert.rejects(tokenRequest(fetch, o, { grant_type: "refresh_token", refresh_token: t2.refresh! }), GrantGone);
    assert.equal(srv.stats.refreshReuse, 1);
  } finally {
    await srv.close();
  }
});

test("the public client ID works with the cloud callback and leaves existing and development registrations intact", async () => {
  const srv = await startOAuthMcpServer({ clientMetadata: clientMetadata(HOSTED_ORIGIN) });
  try {
    const d = await discover(fetch, srv.url, {});
    assert.ok(d);
    const redirect = "https://cloud.example.test/oauth/mcp/callback";
    const client = await oauthClient(fetch, d, redirect, "notes");
    const verifier = randomToken();
    const auth = new URL(await authorizeUrl(d, client, verifier, randomToken()));
    assert.equal(auth.searchParams.get("client_id"), "https://cloud.example.test/oauth/mcp/client-metadata.json");
    const response = await fetch(auth, { redirect: "manual" });
    assert.equal(response.status, 302);
    const callback = new URL(response.headers.get("location")!);
    const grant = { grant_type: "authorization_code", code: callback.searchParams.get("code")!, code_verifier: verifier } as const;
    const tokens = await tokenRequest(fetch, { ...d, client }, grant);
    assert.ok(tokens.refresh);
    assert.equal(srv.stats.registrations, 0);

    const existing = { ...d, client: { id: "registered-client", auth: "none", redirectUri: redirect } } satisfies OAuthSealed;
    assert.equal((await oauthClient(fetch, d, redirect, "notes", existing)).id, "registered-client");
    const devClient = await oauthClient(fetch, d, REDIRECT, "notes");
    assert.equal(devClient.redirectUri, REDIRECT);
    assert.equal(srv.stats.registrations, 1);
  } finally {
    await srv.close();
  }
});

test("Railway sign-in requests the required identity scope and consent for refresh tokens", async () => {
  const d = {
    issuer: "https://backboard.railway.com",
    authorizationEndpoint: "https://backboard.railway.com/oauth/auth",
    resource: "https://mcp.railway.com",
    scope: "workspace:member offline_access",
  };
  const client = { id: clientMetadata(HOSTED_ORIGIN).client_id, auth: "none", redirectUri: REDIRECT } as const;
  const url = new URL(await authorizeUrl(d, client, "verifier", "state"));
  assert.deepEqual(new Set(url.searchParams.get("scope")?.split(" ")), new Set(["workspace:member", "offline_access", "openid"]));
  assert.equal(url.searchParams.get("prompt"), "consent");
});
