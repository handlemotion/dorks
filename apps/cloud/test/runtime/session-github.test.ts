// GitHub for a team session without a repository (src/runtime/github.ts, sessionGithub): a nerd (coordinator) runs gh as the member
// it runs for, like that member's code workers, instead of getting no token (handlemotion/dorks#873). The member's grant, their
// workspace role and the App are fakes; the D1 is a recorder.
import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
const profile = { id: 42, login: "octo", name: "Octo Cat" };
let grant: { token: string; profile: typeof profile } | null;
let member = true;
vi.mock(import("../../src/github/member.ts"), async (orig) => ({
  ...(await orig()),
  personalOwner: async () => null,
  ownGrant: async () => grant as never,
}));
vi.mock(import("../../src/teams.ts"), async (orig) => ({ ...(await orig()), workspaceRole: async () => (member ? "member" : null) as never }));
vi.mock(import("../../src/github/app.ts"), async (orig) => ({
  ...(await orig()),
  installationFor: async () => 1,
  mintInstallationToken: async () => ({ token: "bot-token", expiresAt: 0 }),
  getGithubBot: async () => undefined as never,
}));

const { sessionGithub } = await import("../../src/runtime/github.ts");

let updates: unknown[][];
const env = {
  DB: { prepare: (sql: string) => ({ bind: (...b: unknown[]) => ({ run: async () => (updates.push([sql, ...b]), { meta: { changes: 1 } }) }) }) },
} as never;
const nerd = (extra: Record<string, unknown> = {}) => ({ id: "nerd", org_id: "team", repo: null, account_user_id: "u1", ...extra }) as never;

beforeEach(() => {
  grant = { token: "member-token", profile };
  member = true;
  updates = [];
});

test("a team nerd's configure gets its member's token and commit identity, and records the identity", async () => {
  const gh = await sessionGithub(env, nerd(), { configure: true });
  assert.equal(gh.token, "member-token");
  assert.equal(gh.commitEnv?.GIT_AUTHOR_EMAIL, "42+octo@users.noreply.github.com");
  assert.deepEqual(updates, [["update runtime_sessions set github_user_id = ? where id = ?", 42, "nerd"]]);
});

test("a team nerd's gh_token refresh gets its member's token", async () => {
  const gh = await sessionGithub(env, nerd({ github_user_id: 42 }), { authorEmail: "42+octo@users.noreply.github.com" });
  assert.equal(gh.token, "member-token");
});

test("a nerd configured before it had an identity still gets the token on refresh", async () => {
  assert.equal((await sessionGithub(env, nerd({ github_user_id: null }), { authorEmail: null })).token, "member-token");
});

test("a nerd whose member switched GitHub accounts is told to reconfigure", async () => {
  await assert.rejects(sessionGithub(env, nerd({ github_user_id: 7 }), { authorEmail: null }), /load your GitHub account/);
});

test("without a member grant, or for nobody, a nerd has no token and its configure is not refused", async () => {
  grant = null;
  assert.equal((await sessionGithub(env, nerd(), { configure: true })).token, "");
  grant = { token: "member-token", profile };
  member = false;
  assert.equal((await sessionGithub(env, nerd(), { configure: true })).token, "");
  member = true;
  assert.equal((await sessionGithub(env, nerd({ account_user_id: null }), { configure: true })).token, "");
});
