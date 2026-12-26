// The dictation routes (src/runtime/dictation-api.ts): a member of a Teams workspace gets a token on Dorks' key,
// reports the recording's end (a log line), and is told plainly when a limit is reached. The session is one this isolate already resolved
// (sessionCache), the database an in-memory SQLite D1 from the real migrations, and Google's HTTP a fake.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test, vi } from "vite-plus/test";
import { d1, OTHER_TABLES } from "./dictation-d1.ts";

// The routes' module graph reaches the Workers runtime's Durable Object classes, which Node does not have.
vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {} }));
const { dictationApi } = await import("../../src/runtime/dictation-api.ts");
const { sessionCache } = await import("../../src/session.ts");
const { roleCache } = await import("../../src/util.ts");

const DORKS_KEY = "dorks-google-key-9876543210";
let db: DatabaseSync;
let env: never;
let google: { url: string; key: string | null }[];
let answer: () => Response;
const realFetch = globalThis.fetch;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec(OTHER_TABLES + `create table "member" ("organizationId" text, "userId" text, role text);`);
  db.exec(`insert into "member" values ('team', 'alice', 'member'), ('team', 'bob', 'member'), ('solo', 'alice', 'owner');
           insert into "subscription" (id, plan, "referenceId", status) values ('sub_team', 'teams', 'team', 'active');`);
  env = { DB: d1(db), DICTATION_GOOGLE_API_KEY: DORKS_KEY } as never;
  roleCache.clear();
  sessionCache.clear();
  for (const user of ["alice", "bob", "mallory"])
    sessionCache.set("Bearer " + user, { user: { id: user, name: user, email: user + "@example.com" }, sessionId: "s-" + user, activeOrgId: "team", expiresAt: Date.now() + 60_000 });
  google = [];
  answer = () => Response.json({ name: "auth_tokens/abc123" });
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => (google.push({ url: String(url), key: new Headers(init?.headers).get("x-goog-api-key") }), answer())) as never;
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const call = (as: string, path: string, body?: unknown) =>
  dictationApi.request("/v1/orgs/" + path, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + as }, body: JSON.stringify(body ?? {}) }, env);
const error = async (res: Response) => ((await res.json()) as { error: { code: string; message: string } }).error;

test("POST session: a Teams member gets a one-use token on Dorks' key, and the key itself never leaves", async () => {
  const res = await call("alice", "team/api/dictation/session", { languages: ["en-US"] });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const text = await res.text();
  assert.ok(!text.includes(DORKS_KEY), "the answer never carries the key");
  const grant = JSON.parse(text) as { via: string; token: string; maxSeconds: number; languages: string[] };
  assert.deepEqual(
    { via: grant.via, token: grant.token, maxSeconds: grant.maxSeconds, languages: grant.languages },
    { via: "plan", token: "auth_tokens/abc123", maxSeconds: 300, languages: ["en-US"] },
  );
  assert.deepEqual(google, [{ url: "https://generativelanguage.googleapis.com/v1beta/auth_tokens", key: DORKS_KEY }]);
});

test("POST session: an app that names ElevenLabs gets it once the server has that key", async () => {
  env = { ...(env as object), DICTATION_ELEVENLABS_API_KEY: "eleven-key" } as never;
  answer = () => Response.json({ token: "sutkn_1" });
  const named = (await (await call("alice", "team/api/dictation/session", { providers: ["elevenlabs", "google"] })).json()) as { provider: string; url: string };
  assert.equal(named.provider, "elevenlabs");
  assert.ok(named.url.startsWith("wss://api.elevenlabs.io/"));
  answer = () => Response.json({ name: "auth_tokens/abc123" });
  assert.equal(((await (await call("alice", "team/api/dictation/session", {})).json()) as { provider: string }).provider, "google");
});

test("POST session/end: the recording's one log line, with the member and its seconds", async () => {
  const lines: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void lines.push(args.join(" ")));
  try {
    assert.equal((await call("alice", "team/api/dictation/session/end", { seconds: 12.2 })).status, 200);
    // More than a recording can be is a recording's length. A Free workspace has nothing of Dorks' to log.
    assert.equal((await call("bob", "team/api/dictation/session/end", { seconds: 86_400 })).status, 200);
    assert.equal((await call("alice", "solo/api/dictation/session/end", { seconds: 12 })).status, 200);
    assert.equal((await call("mallory", "team/api/dictation/session/end", { seconds: 12 })).status, 404);
  } finally {
    log.mockRestore();
  }
  assert.deepEqual(lines, ["dictation: recording org=team member=alice seconds=13", "dictation: recording org=team member=bob seconds=300"]);
  // No more reports a minute than recordings, so the log cannot be filled.
  const quiet = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const statuses: number[] = [];
    // Alice has reported two above.
    for (let i = 0; i < 19; i++) statuses.push((await call("alice", "team/api/dictation/session/end", { seconds: 1 })).status);
    assert.deepEqual(statuses, [...Array<number>(18).fill(200), 429]);
  } finally {
    quiet.mockRestore();
  }
});

test("POST session: who gets no token, and why", async () => {
  // Not a member of the workspace (no session at all is the session middleware's 401, before any of this).
  assert.equal((await call("mallory", "team/api/dictation/session")).status, 404);
  // A Free workspace does not include it.
  const free = await call("alice", "solo/api/dictation/session");
  assert.equal(free.status, 412);
  assert.equal((await error(free)).code, "not_configured");
  assert.equal(google.length, 0, "no token was asked for on Dorks' key");

  // Google down: a line and no token.
  answer = () => new Response("upstream", { status: 503 });
  const down = await call("bob", "team/api/dictation/session");
  assert.equal(down.status, 502);
  assert.equal((await error(down)).code, "failed");
});

test("POST session: twenty recordings a minute for a member, then a wait", async () => {
  const statuses: number[] = [];
  for (let i = 0; i < 21; i++) statuses.push((await call("alice", "team/api/dictation/session")).status);
  assert.deepEqual(statuses, [...Array<number>(20).fill(200), 429]);
  const res = await call("alice", "team/api/dictation/session");
  assert.equal((await error(res)).code, "rate_limited");
  assert.equal(google.length, 20, "the twenty-first made no token");
  assert.equal((await call("bob", "team/api/dictation/session")).status, 200, "another member is not held up");
});
