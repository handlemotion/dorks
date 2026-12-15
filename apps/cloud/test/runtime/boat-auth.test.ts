// Boat's sign-in (src/runtime/boatAuth.ts) against a fake Boat that keeps Boat's rules (docs.boat.dev/oauth-apps): every refresh
// rotates the refresh token, the same request repeated within a minute gets the same answer (a lost response), and an old refresh token
// seen later, or two refreshes of one token at once, end the grant (invalid_grant from then on). On an in-memory SQLite D1 with the
// Boat migrations; the push, the chat card, the lifecycle and the build runs are fakes.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test, vi } from "vite-plus/test";

const detached: Promise<unknown>[] = [];
vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: (p: Promise<unknown>) => void detached.push(p) }));
const pushed: { users: string[]; title: string }[] = [];
vi.mock(import("../../src/runtime/push.ts"), async (orig) => ({
  ...(await orig()),
  pushNotice: async (_env: unknown, users: string[], n: { title: string }) => (pushed.push({ users, title: n.title }), users.length),
}));
const cards: { dork: string; events: object[] }[] = [];
vi.mock(import("../../src/runtime/chatCards.ts"), () => ({ sessionCard: async (_env: unknown, dork: string, events: object[]) => (cards.push({ dork, events }), true) }));
vi.mock(import("../../src/automations/store.ts"), async (orig) => ({ ...(await orig()), primaryDork: async () => "dork-main" }));
const woken: string[] = [];
vi.mock(import("../../src/runtime/lifecycle.ts"), async (orig) => ({
  ...(await orig()),
  dispatch: async (_env: unknown, id: string, input: { t: string }) => (woken.push(`${id}:${input.t}`), { state: "waking" }) as never,
}));
const rerun: string[] = [];
vi.mock(import("../../src/runtime/buildRuns.ts"), async (orig) => ({
  ...(await orig()),
  startRun: async (_env: unknown, _org: string, build: string, o: { by: string }) => void rerun.push(`${build}:${o.by}`) as never,
}));

const { BOAT_OAUTH, boatAuthStatus, connectWithCode, sweepBoatRefreshes, teamBoatKey } = await import("../../src/runtime/boatAuth.ts");
const { retryAfterBoatReconnect } = await import("../../src/runtime/boatNotice.ts");
const { getSecretRow, setSecret } = await import("../../src/runtime/secrets.ts");

const migration = (name: string) => readFileSync(decodeURIComponent(new URL(`../../migrations/${name}`, import.meta.url).pathname), "utf8");
const ORG = "org-team-1";
let db: DatabaseSync;
let env: never;

/** Boat's token endpoint, as its docs describe it. */
class FakeBoat {
  n = 0;
  current = "rt-0";
  /** Each refresh token Boat has rotated: when it was first used, and the answer it gave. */
  used = new Map<string, { at: number; answer: object }>();
  inFlight = new Set<string>();
  revoked = false;
  calls = 0;
  now = () => Date.now();
  /** The next answers, instead of the rules: an HTTP status and body, or "lose" (Boat rotates, the answer never arrives). */
  script: (["lose"] | [number, object | string])[] = [];
  /** How long Boat takes to answer. */
  delayMs = 5;
  fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    assert.ok(url.endsWith("/token"), url);
    const body = new URLSearchParams(String(init?.body));
    const token = body.get("refresh_token")!;
    this.calls++;
    const step = this.script.shift();
    if (step && step[0] !== "lose") return typeof step[1] === "string" ? new Response(step[1], { status: step[0] }) : Response.json(step[1], { status: step[0] });
    if (this.inFlight.has(token)) this.revoked = true; // two refreshes of one token at once
    this.inFlight.add(token);
    await new Promise((r) => setTimeout(r, this.delayMs));
    this.inFlight.delete(token);
    const answer = this.refresh(token);
    if (step?.[0] === "lose") throw new TypeError("Network connection lost");
    return Response.json(answer.body, { status: answer.status });
  };
  private refresh(token: string): { status: number; body: object } {
    const refused = { status: 400, body: { error: "invalid_grant", error_description: "The refresh token is wrong, expired, used or revoked" } };
    if (this.revoked) return refused;
    const seen = this.used.get(token);
    if (seen) {
      if (this.now() - seen.at <= 60_000) return { status: 200, body: seen.answer };
      this.revoked = true; // an old refresh token, a minute later: a replay
      return refused;
    }
    if (token !== this.current) return refused;
    this.n++;
    this.current = `rt-${this.n}`;
    const answer = { access_token: `at-${this.n}`, refresh_token: this.current, expires_in: 3600, scope: "sandbox.read" };
    this.used.set(token, { at: this.now(), answer });
    return { status: 200, body: answer };
  }
}
let boat: FakeBoat;
const realFetch = globalThis.fetch;

beforeEach(async () => {
  db = new DatabaseSync(":memory:");
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (db.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  const DB = { prepare: (sql: string) => stmt(sql), batch: async (ss: ReturnType<typeof stmt>[]) => Promise.all(ss.map((s) => s.run())) };
  env = { DB, ORG_SECRETS_KEK: randomBytes(32).toString("base64"), BOAT_OAUTH_CLIENT_ID: "boatapp_test", BOAT_OAUTH_CLIENT_SECRET: "s3cret", DEV: "1", BOAT_OAUTH_RETRY_MS: "20" } as never;
  db.exec("create table org_secrets (org_id text not null, name text not null, value_enc text not null, updated_by text, updated_at integer not null, primary key (org_id, name))");
  db.exec(migration("0027_boat_oauth.sql"));
  db.exec(migration("0081_boat_oauth_refresh_safety.sql"));
  db.exec('create table "member" ("organizationId" text, "userId" text, role text)');
  db.exec(
    "create table runtime_sessions (id text primary key, org_id text, state text, archived integer not null default 0, deleting integer not null default 0, last_error text, bridge_connected_at integer)",
  );
  db.exec("create table build_runs (id text primary key, org_id text, build_id text, dork_id text, kind text, started_by text, status text, error text, created_at integer)");
  boat = new FakeBoat();
  globalThis.fetch = boat.fetch as typeof fetch;
  for (const a of [detached, pushed, cards, woken, rerun]) a.length = 0;
  // Connected an hour ago: the access token has a minute left, so the next call refreshes.
  await setSecret(env, ORG, BOAT_OAUTH, JSON.stringify({ access: "at-0", refresh: "rt-0", expiresAt: Date.now() + 60_000, scope: "", connectedBy: "owner" }), "owner");
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const stored = async () => JSON.parse((await getSecretRow(env, ORG, BOAT_OAUTH))?.value ?? "null") as { access: string; refresh: string } | null;
const refreshRow = () => db.prepare("select * from boat_oauth_refresh where org_id = ?").get(ORG) as Record<string, unknown> | undefined;

test("a refresh stores Boat's new tokens, and the next one uses them", async () => {
  assert.equal(await teamBoatKey(env, ORG), "at-1");
  assert.deepEqual(await stored().then((t) => t && [t.access, t.refresh]), ["at-1", "rt-1"]);
  assert.equal(refreshRow()?.attempt_hash, null, "nothing left in flight");
  assert.equal(detached.length, 1, "the refresh runs detached from the request");
  assert.equal(await teamBoatKey(env, ORG), "at-1", "fresh: no second refresh");
  assert.equal(boat.calls, 1);
});

test("a lost refresh response is repeated with the same token inside Boat's grace minute, and the grant lives", async () => {
  boat.script = [["lose"]];
  assert.equal(await teamBoatKey(env, ORG), "at-1");
  assert.equal(boat.calls, 2);
  assert.equal(boat.revoked, false);
  assert.equal((await stored())?.refresh, "rt-1");
  // The grant still works an hour later.
  boat.now = () => Date.now() + 3600_000;
  db.prepare("update org_secrets set value_enc = value_enc").run();
  const t = await stored();
  await setSecret(env, ORG, BOAT_OAUTH, JSON.stringify({ ...t, expiresAt: Date.now() + 1000 }), "owner");
  assert.equal(await teamBoatKey(env, ORG), "at-2");
});

test("a refresh whose Worker died after Boat answered is repeated by the next caller, or by the cron with nobody calling", async () => {
  // Boat rotated rt-0 twenty seconds ago; the Worker that asked was cancelled before it stored the answer, its lease ran out.
  await (boat as unknown as { refresh: (t: string) => unknown }).refresh("rt-0");
  const hash = Buffer.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("rt-0")))).toString("base64url");
  db.prepare("insert into boat_oauth_refresh (org_id, holder, until, attempt_hash, attempt_at) values (?, 'dead', ?, ?, ?)").run(ORG, Date.now() - 1, hash, Date.now() - 20_000);
  await sweepBoatRefreshes(env);
  assert.equal(boat.revoked, false, "repeated inside the grace minute: the same answer, not a replay");
  assert.deepEqual(await stored().then((t) => t && [t.access, t.refresh]), ["at-1", "rt-1"]);
  assert.equal(refreshRow()?.attempt_hash, null);
});

test("callers at once: one refresh, the others wait for its tokens", async () => {
  boat.delayMs = 300;
  const keys = await Promise.all(Array.from({ length: 6 }, () => teamBoatKey(env, ORG)));
  assert.deepEqual(new Set(keys), new Set(["at-1"]));
  assert.equal(boat.calls, 1);
  assert.equal(boat.revoked, false);
});

for (const [label, status, body] of [
  ["a 400 that is not invalid_grant", 400, { error: "invalid_request", error_description: "temporarily unavailable" }],
  ["a 401 invalid_client", 401, { error: "invalid_client" }],
  ["a 503", 503, {}],
  ["a bare 502 from in front of Boat", 502, "Bad gateway"],
] as const)
  test(`${label} keeps the sign-in, backs off, and says what Boat answered`, async () => {
    // Every try inside the grace window fails the same way.
    boat.script = Array.from({ length: 10 }, () => [status, body] as [number, object | string]);
    const started = Date.now();
    assert.equal(await teamBoatKey(env, ORG), "at-0", "the current token while it lasts");
    assert.ok(Date.now() - started < 5000);
    assert.equal(boat.calls, status >= 500 ? 4 : 1, "only an unclear answer is tried again at once");
    assert.ok(await stored(), "still connected");
    const s = await boatAuthStatus(env, ORG);
    assert.equal(s.revoked, null);
    assert.match(s.lastFailure!.reason, new RegExp(`HTTP ${status}`));
    assert.ok((refreshRow()!.retry_at as number) > Date.now(), "backs off");
    // A clear answer leaves nothing in flight; an unclear one is repeated by the next caller while Boat's grace minute lasts.
    assert.equal(refreshRow()!.attempt_hash === null, status < 500);
    if (status >= 500) db.prepare("update boat_oauth_refresh set attempt_at = ?").run(Date.now() - 61_000);
    const calls = boat.calls;
    // Past the grace minute the token is all there is: one more try (Boat decides), then the backoff holds.
    assert.equal(await teamBoatKey(env, ORG), "at-0", "no new call during the backoff");
    assert.equal(boat.calls, status >= 500 ? calls + 1 : calls);
    assert.equal(await teamBoatKey(env, ORG), "at-0");
    assert.equal(boat.calls, status >= 500 ? calls + 1 : calls, "then the backoff holds");
    assert.equal(boat.revoked, false);
    assert.equal(pushed.length, 0);
  });

test("Boat's invalid_grant disconnects, records why and when, and tells the owners at once", async () => {
  db.prepare('insert into "member" values (?, ?, ?), (?, ?, ?), (?, ?, ?)').run(ORG, "owner", "owner", ORG, "admin", "admin,member", ORG, "member", "member");
  boat.revoked = true;
  assert.equal(await teamBoatKey(env, ORG), undefined);
  assert.equal(await stored(), null, "disconnected");
  const s = await boatAuthStatus(env, ORG);
  assert.match(s.revoked!.reason, /invalid_grant/);
  assert.ok(Math.abs(s.revoked!.at - Date.now()) < 5000);
  assert.deepEqual(pushed, [{ users: ["owner", "admin"], title: "Boat disconnected" }]);
  assert.equal(cards[0]?.dork, "dork-main");
  assert.match(JSON.stringify(cards[0]?.events), /Boat ended Dorks' sign-in at .* UTC .*Settings/);
  assert.equal(boat.calls, 1, "invalid_grant is final: no retries");
});

test("a pasted key takes over when the sign-in is refused", async () => {
  await setSecret(env, ORG, "BOAT_API_KEY", "boat_pasted", "owner");
  boat.revoked = true;
  assert.equal(await teamBoatKey(env, ORG), "boat_pasted");
});

test("connecting again clears the refusal and retries what failed for want of Boat", async () => {
  boat.revoked = true;
  await teamBoatKey(env, ORG);
  const now = Date.now();
  db.prepare("insert into runtime_sessions (id, org_id, state, last_error) values (?, ?, ?, ?), (?, ?, ?, ?), (?, ?, ?, ?), (?, ?, ?, ?)").run(
    "w-boat",
    ORG,
    "error",
    "The team has not connected Boat: an owner or admin connects it in Settings.",
    "w-revoked",
    ORG,
    "error",
    "Boat ended Dorks' sign-in at 2026-12-14 23:18 UTC (HTTP 400: invalid_grant). Workers cannot start until …",
    "w-other",
    ORG,
    "error",
    "The agent exited",
    "w-ok",
    ORG,
    "idle",
    null,
  );
  db.prepare("insert into build_runs (id, org_id, build_id, dork_id, kind, started_by, status, error, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?), (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(
    "run-1",
    ORG,
    "build-1",
    null,
    "image",
    "auto",
    "failed",
    "Connect Boat first (Settings).",
    now - 1000,
    "run-2",
    ORG,
    "build-2",
    null,
    "image",
    "owner",
    "failed",
    "npm install failed",
    now - 1000,
  );
  boat.revoked = false;
  boat.fetch = (async () => Response.json({ access_token: "at-new", refresh_token: "rt-new", expires_in: 3600 })) as never;
  globalThis.fetch = boat.fetch as typeof fetch;
  await connectWithCode(env, ORG, "owner", "code", "verifier", "https://api.dorks.test/v1/boat/callback");
  assert.deepEqual(await boatAuthStatus(env, ORG), { lastFailure: null, revoked: null });
  assert.deepEqual(await retryAfterBoatReconnect(env, ORG), { woken: 2, rerun: 1 });
  assert.deepEqual(woken.sort(), ["w-boat:wake", "w-revoked:wake"]);
  assert.deepEqual(rerun, ["build-1:auto"]);
  assert.equal(await teamBoatKey(env, ORG), "at-new");
});
