// Sign in with GitHub through the Dorks Agents App: who signs in (a personal account, with GitHub's verified primary email or its
// noreply address, never an unverified one), and the account row keeps no GitHub token. No network.
import assert from "node:assert/strict";
import { test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {} }));
const { adoptGithubSignIn, githubUserInfo } = await import("../../src/github/signIn.ts");

const env = { GITHUB_API_URL: "https://api.github.test" } as never;
const user = { id: 7, login: "octocat", name: "The Octocat", type: "User", avatar_url: "https://avatars.test/7" };

function stubGithub(routes: Record<string, unknown>) {
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const path = new URL(String(url)).pathname;
    return path in routes ? Response.json(routes[path]) : new Response("{}", { status: 404 });
  }) as never;
  return () => (globalThis.fetch = real);
}

test("user info: the verified primary email, else GitHub's noreply address, unverified", async () => {
  let restore = stubGithub({
    "/user": user,
    "/user/emails": [
      { email: "other@example.com", primary: false, verified: true },
      { email: "octo@example.com", primary: true, verified: true },
    ],
  });
  try {
    const info = await githubUserInfo(env, "ghu_x");
    assert.deepEqual(info?.user, { name: "The Octocat", email: "octo@example.com", image: "https://avatars.test/7", emailVerified: true });
  } finally {
    restore();
  }
  restore = stubGithub({ "/user": user, "/user/emails": [{ email: "victim@example.com", primary: true, verified: false }] });
  try {
    const info = await githubUserInfo(env, "ghu_x");
    assert.equal(info?.user.email, "7+octocat@users.noreply.github.com", "an unverified address is never presented");
    assert.equal(info?.user.emailVerified, false);
  } finally {
    restore();
  }
  restore = stubGithub({ "/user": { ...user, type: "Organization" } });
  try {
    assert.equal(await githubUserInfo(env, "ghu_x"), null, "only a personal account signs in");
  } finally {
    restore();
  }
});

test("account hook: a GitHub sign-in's tokens leave the account row, even when saving the grant fails; others are left alone", async () => {
  const writes: { sql: string; args: unknown[] }[] = [];
  const db = {
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => ({
        first: async () => (sql.includes('from "organization"') ? { id: "own" } : null),
        run: async () => (writes.push({ sql, args }), { meta: { changes: 1 } }),
      }),
    }),
  };
  const restore = stubGithub({ "/user": user });
  try {
    const account = { id: "acc1", providerId: "github", userId: "u1", accessToken: "ghu_token", refreshToken: "ghr_refresh", accessTokenExpiresAt: new Date(Date.now() + 8 * 3600_000) };
    await adoptGithubSignIn({ ...(env as object), DB: db } as never, account);
    const strip = writes.find((w) => w.sql.startsWith('update "account"'));
    assert.ok(strip, "tokens cleared");
    assert.deepEqual(strip.args, ["acc1"]);

    writes.length = 0;
    await adoptGithubSignIn({ ...(env as object), DB: db } as never, { ...account, providerId: "google" });
    assert.deepEqual(writes, [], "another provider's account is not touched");
  } finally {
    restore();
  }
});
