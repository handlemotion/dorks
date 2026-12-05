// The install round trip authorizes the installer too: the setup step sends them to the member authorization (PKCE, the account
// picker), and an app that asked for it (`handoff=1`) gets GitHub's code back to finish with its own session. No network.
import assert from "node:assert/strict";
import { test, vi } from "vite-plus/test";
import { installState, readState } from "../../src/github/app.ts";

// The routes' module graph reaches the Workers runtime's Durable Object classes, which Node does not have.
vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {} }));
const { githubRoutes } = await import("../../src/github/routes.ts");

const db = {
  prepare: (sql: string) => ({
    bind: () => ({ first: async () => (sql.includes('from "member"') ? { role: "owner" } : null) }),
  }),
};
const env = {
  DB: db,
  GITHUB_APP_ID: "1",
  GITHUB_APP_SLUG: "dorks-agents",
  GITHUB_APP_CLIENT_ID: "Iv1.client",
  GITHUB_APP_CLIENT_SECRET: "client-secret",
  GITHUB_WEB_URL: "https://github.test",
} as never;

test("setup: on to the member authorization, with PKCE and the account picker, keeping the installation and returnTo", async () => {
  const state = await installState(env, "org1", "user1", Date.now(), undefined, "dorks://github?from=new&handoff=1");
  const res = await githubRoutes.request(`/v1/github/setup?installation_id=42&setup_action=install&state=${encodeURIComponent(state)}`, {}, env);
  assert.equal(res.status, 302);
  const to = new URL(res.headers.get("location")!);
  assert.equal(to.origin + to.pathname, "https://github.test/login/oauth/authorize");
  assert.equal(to.searchParams.get("client_id"), "Iv1.client");
  assert.equal(to.searchParams.get("code_challenge_method"), "S256");
  assert.ok(to.searchParams.get("code_challenge"));
  assert.equal(to.searchParams.get("prompt"), "select_account");
  assert.deepEqual(await readState(env, to.searchParams.get("state")!), { orgId: "org1", userId: "user1", installationId: 42, returnTo: "dorks://github?from=new&handoff=1" });
});

test("callback: an app that asked for the handoff gets the code and state back, unredeemed", async () => {
  const fetches: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => (fetches.push(String(url)), new Response("{}"))) as never;
  try {
    const desktop = await installState(env, "org1", "user1", Date.now(), 42, "dorks://github?from=new&handoff=1");
    const page = await githubRoutes.request(`/v1/github/callback?code=abc&state=${encodeURIComponent(desktop)}`, {}, env);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(html.includes(`location.href="dorks://github?from=new&code=abc&state=${desktop}"`), html);

    const browser = await installState(env, "org1", "user1", Date.now(), 42, "http://127.0.0.1:4747/dorks?handoff=1");
    const redirect = await githubRoutes.request(`/v1/github/callback?code=abc&state=${encodeURIComponent(browser)}`, {}, env);
    assert.equal(redirect.status, 302);
    const to = new URL(redirect.headers.get("location")!);
    assert.equal(to.origin + to.pathname, "http://127.0.0.1:4747/dorks");
    assert.deepEqual([...to.searchParams.keys()], ["code", "state"]);
    assert.equal(to.searchParams.get("state"), browser);
    assert.equal(redirect.headers.get("referrer-policy"), "no-referrer");
    assert.deepEqual(fetches, [], "nothing redeemed on the way");
  } finally {
    globalThis.fetch = real;
  }
});
