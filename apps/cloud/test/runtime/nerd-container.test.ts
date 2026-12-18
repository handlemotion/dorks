// Coordinator dorks (`mode: "nerd"`) and Antigravity sign-in on Cloudflare Containers (src/runtime/nerdContainerRef.ts,
// engine.ts, jobs.ts, bridge.ts, stall.ts, desktop.ts, antigravity.ts): verifies Boat-free coordinator lifecycle, R2 state
// sync fallback upload, container stall probes, and Boat-free Antigravity sign-in.
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
vi.mock("cloudflare:sockets", () => ({
  connect: () => {
    throw new Error("no sockets in tests");
  },
}));
vi.mock("../../src/runtime/bridgeAsset.ts", () => ({ workerBridge: async () => ({ base64: btoa("bridge"), sha256: "f".repeat(64) }) }));

const { runtimeEngine, SessionRefused } = await import("../../src/runtime/engine.ts");
const { deleteSession, dispatch } = await import("../../src/runtime/lifecycle.ts");
const { bridgeRoutes } = await import("../../src/runtime/bridge.ts");
const { bridgeSecret } = await import("../../src/runtime/core.ts");
const { desktopUrl } = await import("../../src/runtime/desktop.ts");
const { probeBox } = await import("../../src/runtime/stall.ts");
const { providerOfBox } = await import("../../src/runtime/jobs.ts");
const { isNerdContainerSession, nerdBoxId, nerdStateKey } = await import("../../src/runtime/nerdContainerRef.ts");
const { ANTIGRAVITY_TOKEN, antigravityModels, cancelSignIn, expireSignIns, finishSignIn, SIGN_IN_TTL_MS, startSignIn } = await import("../../src/runtime/antigravity.ts");
const { getSecret, setSecret } = await import("../../src/runtime/secrets.ts");

const migrationsDir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);

let db: DatabaseSync;
let env: any;
let r2Store: Map<string, Uint8Array>;
let containerCalls: { name: string; method: string; args: unknown[] }[];
let agyResult: { url: string; token: string; modelsOutput: string };

function makeFakeR2(store: Map<string, Uint8Array>) {
  return {
    async get(key: string) {
      const data = store.get(key);
      if (!data) return null;
      return {
        arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength),
      };
    },
    async put(key: string, value: ArrayBuffer | Uint8Array | string) {
      const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array(value);
      store.set(key, bytes);
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
}

function makeFakeContainerNamespace() {
  return {
    idFromName: (name: string) => ({ toString: () => name }),
    get: (id: { toString: () => string }) => {
      const name = id.toString();
      const record = (method: string, ...args: unknown[]) => containerCalls.push({ name, method, args });
      return {
        async startSession(opts: unknown) {
          record("startSession", opts);
        },
        async pauseSession(opts: unknown) {
          record("pauseSession", opts);
        },
        async destroySession(opts: unknown) {
          record("destroySession", opts);
          const { orgId, sessionId } = opts as { orgId: string; sessionId: string };
          r2Store.delete(nerdStateKey(orgId, sessionId));
        },
        async keepAlive() {
          record("keepAlive");
        },
        async inspectContainer() {
          record("inspectContainer");
          return { running: true, bridge: "running" as const, transport: "s2", uptimeMs: 1234 };
        },
        async startAgySignIn() {
          record("startAgySignIn");
          return { url: agyResult.url };
        },
        async finishAgySignIn(callback: string) {
          record("finishAgySignIn", callback);
          return { token: agyResult.token, modelsOutput: agyResult.modelsOutput };
        },
        async destroyAgySignIn() {
          record("destroyAgySignIn");
        },
      };
    },
  };
}

async function settle() {
  let quiet = 0;
  for (let i = 0; i < 2000 && quiet < 5; i++) {
    const open = (db.prepare("select count(*) n from runtime_jobs where done_at is null").get() as { n: number }).n;
    quiet = open ? 0 : quiet + 1;
    await new Promise((r) => setTimeout(r, 2));
  }
  assert.ok(quiet >= 5, "jobs did not finish");
}

const sessionRow = (id: string) => db.prepare("select * from runtime_sessions where id = ?").get(id) as Record<string, any> | undefined;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const f of readdirSync(migrationsDir)
    .filter((n) => n.endsWith(".sql"))
    .sort()) {
    db.exec(readFileSync(migrationsDir + f, "utf8"));
  }
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (db.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });

  r2Store = new Map();
  containerCalls = [];
  agyResult = {
    url:
      "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=x.apps.googleusercontent.com" +
      "&redirect_uri=http%3A%2F%2Flocalhost%3A40185%2Fauth%2Fcallback&response_type=code&scope=openid&state=ST4TE",
    token: JSON.stringify({ token: "ya29.fake-google-token", refresh_token: "1//fake" }),
    modelsOutput: "gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)\n",
  };

  env = {
    DB: { prepare: (sql: string) => stmt(sql), batch: async (ss: ReturnType<typeof stmt>[]) => Promise.all(ss.map((s) => s.run())) },
    RUNTIME_JOBS: { sendBatch: async () => {} },
    NERD_CONTAINER: makeFakeContainerNamespace(),
    NERD_STATE: makeFakeR2(r2Store),
    ORG_SECRETS_KEK: randomBytes(32).toString("base64"),
    BRIDGE_SECRET_KEY: "test-bridge-key",
    BETTER_AUTH_URL: "https://api.dorks.test",
    DEV: "1",
  };

  // Seed a personal org with NO Boat key and NO Boat snapshot.
  db.prepare('insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values (\'u1\', \'Alice\', \'alice@example.test\', 1, 0, 0)').run();
  db.prepare("insert into \"organization\" (id, name, slug, \"createdAt\", \"personalUserId\") values ('org1', 'Alice', 'alice', 0, 'u1')").run();

  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

test("isNerdContainerSession selects cloud coordinators only, keeping code/mac/local/pi on their existing providers", () => {
  assert.equal(isNerdContainerSession({ mode: "nerd", provider: "claude", location: "cloud" }), true);
  assert.equal(isNerdContainerSession({ mode: "nerd", provider: "antigravity" }), true);
  assert.equal(isNerdContainerSession({ mode: "nerd", provider: "pi" }), false);
  assert.equal(isNerdContainerSession({ mode: "nerd", local: { macId: "m1" } }), false);
  assert.equal(isNerdContainerSession({ mode: "nerd", location: "local" }), false);
  assert.equal(isNerdContainerSession({ mode: "nerd", location: "mac" }), false);
  assert.equal(isNerdContainerSession({ mode: "code", provider: "claude", location: "cloud" }), false);
  assert.equal(isNerdContainerSession({ mode: "chat", provider: "claude", location: "cloud" }), false);
  assert.equal(providerOfBox(nerdBoxId("abc")), "container");
});

test("coordinator dorks start, sleep, wake, and destroy on Cloudflare Containers with zero Boat setup", async () => {
  const engine = runtimeEngine(env);
  const { id } = await engine.startSession("org1", {
    mode: "nerd",
    title: "Dewey",
    instructions: "Say hello.",
    provider: "claude",
    by: { id: "u1", name: "Alice" },
    accountUser: "u1",
  });
  await settle();

  const row = sessionRow(id)!;
  assert.equal(row.mode, "nerd");
  assert.equal(row.box_provider, "container");
  assert.equal(row.box_id, `cf:${id}`);
  assert.equal(row.build_id, null);

  const starts = containerCalls.filter((c) => c.method === "startSession");
  assert.equal(starts.length, 1);
  assert.equal(starts[0]!.name, id);
  const startOpts = starts[0]!.args[0] as { orgId: string; sessionId: string; env: Record<string, string> };
  assert.equal(startOpts.orgId, "org1");
  assert.equal(startOpts.sessionId, id);
  assert.equal(startOpts.env.DORK_ID, id);
  assert.equal(startOpts.env.DORKS_TRANSPORT, "s2");
  assert.equal(startOpts.env.DORKS_WORKER_URL, "https://api.dorks.test");
  assert.ok(startOpts.env.BRIDGE_SECRET.length >= 32);

  // Move to idle then sleep: pauses the container (which syncs state to R2 and destroys it).
  await dispatch(env, id, { t: "agent_ready" });
  await dispatch(env, id, { t: "turn_started" }, { queued: false });
  await dispatch(env, id, { t: "turn_idle" });
  await dispatch(env, id, { t: "sleep_due" });
  await settle();

  assert.equal(sessionRow(id)!.state, "sleeping");
  assert.equal(containerCalls.filter((c) => c.method === "pauseSession").length, 1);

  // Next message wakes the sleeping coordinator container via resume (re-deriving boxEnv without Boat).
  await dispatch(env, id, { t: "user_message" });
  await settle();
  const wakes = containerCalls.filter((c) => c.method === "startSession");
  assert.equal(wakes.length, 2);
  assert.equal((wakes[1]!.args[0] as { env: Record<string, string> }).env.BRIDGE_SECRET, startOpts.env.BRIDGE_SECRET);

  // Seed R2 state and delete the session: destroys the container and removes its R2 object.
  r2Store.set(nerdStateKey("org1", id), new Uint8Array([1, 2, 3]));
  await deleteSession(env, id);
  await settle();
  assert.equal(containerCalls.filter((c) => c.method === "destroySession").length, 1);
  assert.equal(r2Store.has(nerdStateKey("org1", id)), false);
  assert.equal(sessionRow(id), undefined);
});

test("code workers still require Boat while Antigravity coordinators only require Antigravity credentials", async () => {
  const engine = runtimeEngine(env);
  await assert.rejects(
    () =>
      engine.startSession("org1", {
        mode: "code",
        repo: "acme/api",
        title: "Fix bug",
        instructions: "Fix the bug",
        provider: "claude",
        by: { id: "u1", name: "Alice" },
      }),
    (e) => e instanceof SessionRefused && /GitHub|Boat/i.test(e.message),
  );

  // Antigravity coordinator without credentials is refused for Antigravity (not Boat).
  await assert.rejects(
    () =>
      engine.startSession("org1", {
        mode: "nerd",
        title: "Gemini Lead",
        instructions: "Plan this",
        provider: "antigravity",
        by: { id: "u1", name: "Alice" },
        accountUser: "u1",
      }),
    (e) => e instanceof SessionRefused && /Connect Antigravity/i.test(e.message),
  );

  // Once Antigravity token is saved, it starts on Cloudflare Containers without Boat.
  await setSecret(env, "org1", ANTIGRAVITY_TOKEN, agyResult.token, "u1");
  const { id } = await engine.startSession("org1", {
    mode: "nerd",
    title: "Gemini Lead",
    instructions: "Plan this",
    provider: "antigravity",
    by: { id: "u1", name: "Alice" },
    accountUser: "u1",
  });
  await settle();
  assert.equal(sessionRow(id)!.box_provider, "container");
  assert.equal(sessionRow(id)!.provider, "antigravity");
});

test("Antigravity Google sign-in runs in NerdContainer without Boat, stores token and models, and cleans up on cancel/expiry", async () => {
  const started = await startSignIn(env, "org1", "u1");
  assert.equal(started?.state, "signing_in");
  assert.equal(started?.url, agyResult.url);
  assert.equal(started?.remote, true);
  assert.equal(containerCalls.filter((c) => c.method === "startAgySignIn").length, 1);

  // Finish delivers the localhost callback to the container, saves the token and models.
  const finished = await finishSignIn(env, "org1", "u1", "http://localhost:40185/auth/callback?code=4%2F0Ab&state=ST4TE");
  assert.equal(finished, null);
  assert.equal(await getSecret(env, "org1", ANTIGRAVITY_TOKEN), agyResult.token);
  const models = await antigravityModels(env, "org1");
  assert.deepEqual(
    models.map((m) => m.model),
    ["gemini-4-neon-high", "gemini-4-hydrogen-medium"],
  );

  // Starting again after removing token, then cancelling, destroys the sign-in container.
  db.prepare("delete from org_secrets where org_id = 'org1' and name = ?").run(ANTIGRAVITY_TOKEN);
  await startSignIn(env, "org1", "u1");
  await cancelSignIn(env, "org1");
  assert.equal(containerCalls.filter((c) => c.method === "destroyAgySignIn").length, 1);

  // Expiry cron destroys timed-out sign-in containers too.
  await startSignIn(env, "org1", "u1");
  await expireSignIns(env, Date.now() + SIGN_IN_TTL_MS + 1000);
  assert.equal(containerCalls.filter((c) => c.method === "destroyAgySignIn").length, 2);
});

test("PUT /v1/bridge/:id/state-archive verifies HMAC over binary bytes and writes to NERD_STATE R2", async () => {
  const id = "sess-archive-1";
  db.prepare(
    "insert into runtime_sessions (id, org_id, title, provider, mode, state, box_id, box_provider, created_at, last_activity_at) values (?, 'org1', 'Dewey', 'antigravity', 'nerd', 'working', ?, 'container', 0, 0)",
  ).run(id, `cf:${id}`);

  const payload = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xde, 0xad, 0xbe, 0xef]);
  const path = `/v1/bridge/${id}/state-archive`;
  const ts = Date.now();
  const secret = await bridgeSecret(env.BRIDGE_SECRET_KEY, id);
  const digest = createHash("sha256").update(payload).digest("hex");
  const proof = createHmac("sha256", secret).update(`bridge|${ts}|PUT ${path} ${digest}`).digest("hex");

  const okRes = await bridgeRoutes.request(
    `https://api.dorks.test${path}`,
    {
      method: "PUT",
      headers: { authorization: `DorksBridge ${ts}.${proof}`, "content-type": "application/gzip" },
      body: payload,
    },
    env,
  );
  assert.equal(okRes.status, 200);
  assert.deepEqual(r2Store.get(nerdStateKey("org1", id)), payload);

  // Tampered body fails HMAC verification.
  const badRes = await bridgeRoutes.request(
    `https://api.dorks.test${path}`,
    {
      method: "PUT",
      headers: { authorization: `DorksBridge ${ts}.${proof}`, "content-type": "application/gzip" },
      body: new Uint8Array([0x1f, 0x8b, 0x00, 0x00]),
    },
    env,
  );
  assert.equal(badRes.status, 403);
});

test("probeBox inspects NerdContainer and desktopUrl refuses container dorks without calling Boat", async () => {
  const probe = await probeBox(env, "org1", "cf:sess-probe-1", "container");
  assert.deepEqual(probe, { sandbox: "running", bridge: "running", transport: "s2" });

  let boatCalled = false;
  await assert.rejects(
    () =>
      desktopUrl(env, { id: "s1", org_id: "org1", state: "idle", archived: 0, box_id: "cf:s1", provider: "antigravity", box_provider: "container" }, { theme: "dark" }, async () => {
        boatCalled = true;
        throw new Error("should not call Boat");
      }),
    (e: any) => e.status === 409 && e.code === "not_configured",
  );
  assert.equal(boatCalled, false);
});
