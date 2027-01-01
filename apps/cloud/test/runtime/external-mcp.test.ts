// External remote MCP server (/mcp) + OAuth 2.1 (src/mcp/oauth.ts, src/mcp/tools.ts, src/mcp/server.ts).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test, vi } from "vite-plus/test";
import { authorizeUrl, discover, GrantGone, oauthClient, randomToken, tokenRequest, type OAuthSealed } from "../../src/runtime/mcpOAuthFlow.ts";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));

let currentSession: { user: { id: string; name: string; email: string }; session: { id: string; activeOrganizationId: string | null; expiresAt: string } } | null = null;
const startedSessions: { orgId: string; input: Record<string, unknown> }[] = [];
const dispatched: { id: string; event: unknown; opts: unknown }[] = [];
let mockRepos = ["handlemotion/dorks", "handlemotion/eevee"];

vi.mock("../../src/auth.ts", () => ({
  getAuth: () => ({
    api: {
      getSession: async () => currentSession,
    },
  }),
}));

vi.mock("../../src/runtime/engine.ts", () => ({
  SessionRefused: class SessionRefused extends Error {},
  runtimeEngine: (env: { DB: { prepare: (sql: string) => { bind: (...a: unknown[]) => { run: () => Promise<unknown> } } } }) => ({
    startSession: async (orgId: string, input: Record<string, unknown>) => {
      const id = `w_new_${startedSessions.length + 1}`;
      startedSessions.push({ orgId, input });
      await env.DB.prepare(
        "insert into runtime_sessions (id, org_id, title, mode, repo, branch, state, build_id, location, created_by, created_by_name, created_at, last_activity_at) values (?, ?, ?, ?, ?, ?, 'creating', ?, ?, ?, ?, ?, ?)",
      )
        .bind(
          id,
          orgId,
          (input.title as string) || "New worker",
          input.mode ?? "code",
          input.repo ?? null,
          input.repo ? "agent/new" : null,
          input.buildId ?? null,
          input.local ? "local" : (input.location ?? "cloud"),
          (input.by as { id?: string } | undefined)?.id ?? null,
          (input.by as { name?: string } | undefined)?.name ?? null,
          Date.now(),
          Date.now(),
        )
        .run();
      return { id };
    },
  }),
}));

vi.mock("../../src/runtime/lifecycle.ts", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("../../src/runtime/lifecycle.ts");
  return {
    ...actual,
    dispatch: async (_env: unknown, id: string, event: unknown, opts?: unknown) => {
      dispatched.push({ id, event, opts });
      return { ok: true };
    },
  };
});

vi.mock("../../src/runtime/appRoutes.ts", () => ({
  githubRepos: async () => ({ repos: mockRepos, orgs: ["handlemotion"], auth: { state: "connected" } }),
}));

vi.mock("../../src/runtime/events.ts", () => ({
  listEvents: async () => ({
    events: [
      { seq: 2, ts: 2000, type: "turn_complete", outcome: "done", finalMessageId: "m1" },
      { seq: 1, ts: 1000, type: "assistant_message", messageId: "m1", text: "Fixed the auth flow and opened PR #42." },
    ],
    hasMore: false,
  }),
}));

vi.mock("../../src/runtime/prLive.ts", () => ({
  MAX_LIVE_PRS: 20,
  openPrNumbers: async () => [42],
  readMany: async (_env: unknown, _orgId: string, refs: { repo: string; number: number }[]) => ({
    prs: refs.map((r) => ({
      repo: r.repo,
      number: r.number,
      url: `https://github.com/${r.repo}/pull/${r.number}`,
      title: "Add external MCP",
      state: "open",
      draft: false,
      mergeable: "clean",
      ci: "passing",
      review: "approved",
      checks: [],
      headSha: "abc123",
      fetchedAt: Date.now(),
    })),
    errors: [],
  }),
}));

vi.mock("../../src/runtime/roster.ts", () => ({
  rosterPick: async () => ({
    provider: "claude",
    model: "claude-opus-5-5",
    name: "Opus 5.5",
    effort: "high",
    role: "code",
    prefers: null,
  }),
  startChoice: (pick: { provider: string; model: string; effort: string; role: string }) => ({
    provider: pick.provider,
    model: pick.model,
    effort: pick.effort,
    rosterRole: pick.role,
    rosterPrefers: null,
  }),
}));

const { externalMcpRoutes } = await import("../../src/mcp/server.ts");
const { forgetAuth } = await import("../../src/session.ts");
const { roleCache } = await import("../../src/util.ts");

const ORIGIN = "https://api.dorks.build";
const MCP_URL = `${ORIGIN}/mcp`;
const REDIRECT_URI = "https://eevee.example.test/v1/mcp/oauth/callback";
const migrationsDir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);

let db: DatabaseSync;
let env: Record<string, unknown>;

function makeD1(sqlite: DatabaseSync) {
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (sqlite.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  return {
    prepare: (sql: string) => stmt(sql),
    batch: async (ss: ReturnType<typeof stmt>[]) => Promise.all(ss.map((s) => s.run())),
  };
}

const appFetch = (input: string | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input.toString();
  const req = new Request(url, init);
  return Promise.resolve(externalMcpRoutes.fetch(req, env as never));
};

beforeEach(() => {
  forgetAuth();
  roleCache.clear();
  startedSessions.length = 0;
  dispatched.length = 0;
  mockRepos = ["handlemotion/dorks", "handlemotion/eevee"];
  db = new DatabaseSync(":memory:");
  for (const f of readdirSync(migrationsDir)
    .filter((n) => n.endsWith(".sql"))
    .sort()) {
    db.exec(readFileSync(migrationsDir + f, "utf8"));
  }
  env = {
    DB: makeD1(db),
    BETTER_AUTH_URL: ORIGIN,
    DORKS_WEB_ORIGIN: "https://dorks.build",
  };
  db.prepare('insert into "user" (id, name, email, emailVerified, createdAt, updatedAt) values (?, ?, ?, 1, 0, 0)').run("u1", "Ada", "ada@example.test");
  db.prepare('insert into "organization" (id, name, slug, createdAt, "personalUserId") values (?, ?, ?, 0, ?)').run("org1", "Ada", "ada", "u1");
  db.prepare('insert into "member" (id, "organizationId", "userId", role, "createdAt") values (?, ?, ?, ?, 0)').run("m1", "org1", "u1", "owner");
  db.prepare("insert into builds (id, org_id, name, machine_type, repos, spec_hash, image, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 0, 0)").run(
    "b_dorks",
    "org1",
    "Dorks Build",
    "standard-4",
    JSON.stringify([{ repo: "handlemotion/dorks" }]),
    "hash_1",
    "img_1",
  );
  // Seed one nerd (must stay hidden), one active cloud worker, one archived worker, and another user's local worker (must stay hidden).
  db.prepare(
    "insert into runtime_sessions (id, org_id, title, mode, repo, branch, state, archived, location, created_by, preview, created_at, last_activity_at) values (?, 'org1', ?, ?, ?, ?, ?, ?, ?, ?, ?, 100, 200)",
  ).run("nerd_1", "Dewey", "nerd", null, null, "idle", 0, "cloud", "u1", "I am a coordinator");
  db.prepare(
    "insert into runtime_sessions (id, org_id, title, mode, repo, branch, state, archived, location, created_by, preview, created_at, last_activity_at) values (?, 'org1', ?, ?, ?, ?, ?, ?, ?, ?, ?, 100, 300)",
  ).run("w_1", "Fix OAuth", "code", "handlemotion/dorks", "agent/oauth", "idle", 0, "cloud", "u1", "Opened PR #42");
  db.prepare(
    "insert into runtime_sessions (id, org_id, title, mode, repo, branch, state, archived, location, created_by, preview, created_at, last_activity_at) values (?, 'org1', ?, ?, ?, ?, ?, ?, ?, ?, ?, 100, 150)",
  ).run("w_arch", "Old task", "code", "handlemotion/dorks", "agent/old", "sleeping", 1, "cloud", "u1", "Done");
  db.prepare(
    "insert into runtime_sessions (id, org_id, title, mode, repo, branch, state, archived, location, created_by, preview, created_at, last_activity_at) values (?, 'org1', ?, ?, ?, ?, ?, ?, ?, ?, ?, 100, 250)",
  ).run("w_other_local", "Other Mac", "code", "handlemotion/dorks", "agent/mac", "idle", 0, "local", "u2", "Secret local");
  currentSession = {
    user: { id: "u1", name: "Ada", email: "ada@example.test" },
    session: { id: "s1", activeOrganizationId: "org1", expiresAt: new Date(Date.now() + 3600_000).toISOString() },
  };
});

/** Runs the full OAuth 2.1 flow (discovery -> DCR -> GET consent -> POST approve -> PKCE token exchange) and returns tokens + client. */
async function connectViaOAuth() {
  const d = await discover(appFetch, MCP_URL, {});
  assert.ok(d, "OAuth discovery succeeded");
  assert.equal(d.issuer, ORIGIN);
  assert.equal(d.resource, MCP_URL);

  const client = await oauthClient(appFetch, { ...d, supportsClientMetadata: false }, REDIRECT_URI, "Eevee");
  const verifier = randomToken();
  const state = randomToken();
  const authUrl = await authorizeUrl(d, client, verifier, state);

  // GET /oauth/mcp/authorize validates params and redirects to the React consent page on dorks.build.
  const redirectRes = await appFetch(authUrl);
  assert.equal(redirectRes.status, 302);
  const consentPage = new URL(redirectRes.headers.get("location")!);
  assert.equal(consentPage.origin + consentPage.pathname, "https://dorks.build/oauth/consent");

  // GET /v1/oauth/mcp/consent loads client and workspace details for the signed-in user.
  const consentRes = await appFetch(`${ORIGIN}/v1/oauth/mcp/consent${consentPage.search}`);
  assert.equal(consentRes.status, 200);
  const consent = (await consentRes.json()) as { clientName: string; userEmail: string; orgs: { id: string }[]; selectedOrgId: string };
  assert.equal(consent.clientName, "Dorks");
  assert.equal(consent.userEmail, "ada@example.test");
  assert.equal(consent.selectedOrgId, "org1");

  // POST /v1/oauth/mcp/consent approves and returns the external callback redirectUrl.
  const approveRes = await appFetch(`${ORIGIN}/v1/oauth/mcp/consent`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      decision: "approve",
      orgId: consent.selectedOrgId,
      ...Object.fromEntries(consentPage.searchParams.entries()),
    }),
  });
  assert.equal(approveRes.status, 200);
  const { redirectUrl } = (await approveRes.json()) as { redirectUrl: string };
  const back = new URL(redirectUrl);
  assert.equal(back.origin + back.pathname, REDIRECT_URI);
  assert.equal(back.searchParams.get("state"), state);
  const code = back.searchParams.get("code")!;
  assert.ok(code);

  const sealed: OAuthSealed = { ...d, client };
  const tokens = await tokenRequest(appFetch, sealed, { grant_type: "authorization_code", code, code_verifier: verifier });
  assert.ok(tokens.access && tokens.refresh);
  return { sealed, tokens };
}

async function rpc(token: string, method: string, params?: Record<string, unknown>, id: number | null = 1) {
  const res = await appFetch(MCP_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", ...(id !== null ? { id } : {}), method, ...(params ? { params } : {}) }),
  });
  return { status: res.status, headers: res.headers, body: res.status === 202 ? null : ((await res.json()) as Record<string, unknown>) };
}

test("unauthenticated /mcp advertises RFC 9728 metadata, /authorize redirects to dorks.build/oauth/consent, and consent API requires sign-in", async () => {
  const res = await appFetch(MCP_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
  });
  assert.equal(res.status, 401);
  const wwwAuth = res.headers.get("www-authenticate") ?? "";
  assert.match(wwwAuth, /resource_metadata="https:\/\/api\.dorks\.build\/\.well-known\/oauth-protected-resource\/mcp"/);

  currentSession = null;
  const d = await discover(appFetch, MCP_URL, {});
  assert.ok(d);
  const client = await oauthClient(appFetch, { ...d, supportsClientMetadata: false }, REDIRECT_URI, "Eevee");
  const authUrl = await authorizeUrl(d, client, randomToken(), randomToken());
  const redirectRes = await appFetch(authUrl);
  assert.equal(redirectRes.status, 302);
  const loc = new URL(redirectRes.headers.get("location")!);
  assert.equal(loc.origin + loc.pathname, "https://dorks.build/oauth/consent");
  assert.equal(loc.searchParams.get("client_id"), client.id);

  const unauthConsent = await appFetch(`${ORIGIN}/v1/oauth/mcp/consent${loc.search}`);
  assert.equal(unauthConsent.status, 401);
});

test("OAuth 2.1 enforces PKCE, rotates refresh tokens, revokes on reuse, and enforces workspace membership", async () => {
  const { sealed, tokens } = await connectViaOAuth();

  // Refresh rotates both tokens and invalidates the old refresh token.
  const rotated = await tokenRequest(appFetch, sealed, { grant_type: "refresh_token", refresh_token: tokens.refresh! });
  assert.notEqual(rotated.refresh, tokens.refresh);
  assert.notEqual(rotated.access, tokens.access);
  assert.equal((await rpc(rotated.access, "ping")).status, 200);

  // Reusing the rotated-out refresh token revokes the entire grant.
  await assert.rejects(tokenRequest(appFetch, sealed, { grant_type: "refresh_token", refresh_token: tokens.refresh! }), GrantGone);
  await assert.rejects(tokenRequest(appFetch, sealed, { grant_type: "refresh_token", refresh_token: rotated.refresh! }), GrantGone);
  assert.equal((await rpc(rotated.access, "ping")).status, 401);

  // Removing the member from the workspace immediately blocks access.
  const fresh = await connectViaOAuth();
  assert.equal((await rpc(fresh.tokens.access, "ping")).status, 200);
  db.prepare('delete from "member" where "userId" = ?').run("u1");
  roleCache.clear();
  assert.equal((await rpc(fresh.tokens.access, "ping")).status, 401);
});

test("MCP protocol supports initialize, server/discover, notifications, GET 405, DELETE 200, and worker-first tools/list", async () => {
  const { tokens } = await connectViaOAuth();

  const init = await rpc(tokens.access, "initialize", { protocolVersion: "2025-06-18" });
  assert.equal(init.status, 200);
  const initRes = init.body!.result as { protocolVersion: string; serverInfo: { name: string }; instructions: string };
  assert.equal(initRes.protocolVersion, "2025-06-18");
  assert.equal(initRes.serverInfo.name, "dorks");
  assert.match(initRes.instructions, /worker_create/);

  const disc = await rpc(tokens.access, "server/discover");
  assert.equal((disc.body!.result as { protocolVersion: string }).protocolVersion, "2026-07-28");

  const notif = await rpc(tokens.access, "notifications/initialized", undefined, null);
  assert.equal(notif.status, 202);

  assert.equal((await appFetch(MCP_URL, { method: "GET", headers: { authorization: `Bearer ${tokens.access}` } })).status, 405);
  assert.equal((await appFetch(MCP_URL, { method: "DELETE", headers: { authorization: `Bearer ${tokens.access}` } })).status, 200);

  const list = await rpc(tokens.access, "tools/list");
  const names = (list.body!.result as { tools: { name: string }[] }).tools.map((t) => t.name);
  assert.deepEqual(names, ["worker_create", "worker_list", "worker_get", "worker_read", "worker_send", "worker_stop", "worker_archive", "repo_list", "pr_status"]);
});

test("worker-first tools create workers (never nerds), fuzzy-resolve repos, hide coordinators, and steer/stop/archive", async () => {
  const { tokens } = await connectViaOAuth();
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = await rpc(tokens.access, "tools/call", { name, arguments: args });
    assert.equal(res.status, 200);
    return res.body!.result as { isError?: boolean; content: { text: string }[]; structuredContent: Record<string, unknown> };
  };

  // worker_list hides nerds and other users' local workers.
  const listed = await call("worker_list");
  assert.equal(listed.isError, undefined);
  const listedIds = (listed.structuredContent.workers as { id: string }[]).map((w) => w.id);
  assert.deepEqual(listedIds, ["w_1"]);

  // Trying to inspect a nerd by id returns not_found.
  const nerdGet = await call("worker_get", { id: "nerd_1" });
  assert.equal(nerdGet.isError, true);

  // worker_create resolves short repo name "dorks" -> "handlemotion/dorks" and auto-picks matching build "b_dorks".
  const created = await call("worker_create", { message: "Fix the sidebar spacing", repo: "dorks", title: "Sidebar spacing" });
  assert.equal(created.isError, undefined);
  assert.equal(created.structuredContent.repo, "handlemotion/dorks");
  assert.equal(created.structuredContent.url, `https://dorks.build/ada/dorks?dork=${created.structuredContent.id}`);
  assert.equal(startedSessions.length, 1);
  assert.equal(startedSessions[0]!.input.mode, "code");
  assert.equal(startedSessions[0]!.input.repo, "handlemotion/dorks");
  assert.equal(startedSessions[0]!.input.buildId, "b_dorks");
  assert.equal(startedSessions[0]!.input.parentId, undefined);

  // worker_get returns full last answer from transcript.
  const got = await call("worker_get", { id: "w_1" });
  assert.equal(got.isError, undefined);
  assert.match(got.content[0]!.text, /Fixed the auth flow and opened PR #42/);

  // worker_read returns condensed lines.
  const read = await call("worker_read", { id: "w_1" });
  assert.equal(read.isError, undefined);
  assert.equal((read.structuredContent.lines as unknown[]).length, 2);

  // worker_send delivers a user_message and rejects archived workers.
  const sent = await call("worker_send", { id: "w_1", message: "Also add a unit test" });
  assert.equal(sent.isError, undefined);
  assert.equal(dispatched.at(-1)?.id, "w_1");
  assert.deepEqual(dispatched.at(-1)?.event, { t: "user_message" });
  const sentArch = await call("worker_send", { id: "w_arch", message: "Wake up" });
  assert.equal(sentArch.isError, true);

  // worker_stop and worker_archive dispatch interrupt/archive.
  await call("worker_stop", { id: "w_1" });
  assert.deepEqual(dispatched.at(-1)?.event, { t: "interrupt" });
  await call("worker_archive", { id: "w_1" });
  assert.deepEqual(dispatched.at(-1)?.event, { t: "archive" });

  // repo_list and pr_status work cleanly.
  const repos = await call("repo_list", { query: "eevee" });
  assert.deepEqual(repos.structuredContent.repos, ["handlemotion/eevee"]);
  const prs = await call("pr_status", { prs: ["handlemotion/dorks#42"] });
  assert.equal((prs.structuredContent.prs as { number: number }[])[0]?.number, 42);
});
