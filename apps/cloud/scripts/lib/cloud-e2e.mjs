// A real cloud session for the phase-10 e2e scripts (scripts/*-e2e.mjs): wrangler dev --local (started here) with REAL s2 (a
// scoped worker token from S2_ADMIN_TOKEN), a Dorks Teams org whose secrets are the real Boat key and Claude token, a session whose
// create job makes a REAL Boat sandbox, and handlemotion/dorks's REAL bridge (BRIDGE_CLI, S2Transport) run here as a process
// against the Worker, as scripts/bridge-e2e.mjs does. Never prints a secret: they go into the env file and the org's secrets only.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { StreamReader } from "@dorks/shared/s2Reader";
import { S2 } from "@dorks/shared/s2";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// E2E_FAKE_BOAT=1: without a base snapshot, the sessions' boxes are a fake Boat's (scripts/fake-boat.mjs, through the Worker's
// DEV_SESSION_BOAT_URL), as scripts/bridge-e2e.mjs does. The bridges run here either way.
const FAKE_BOAT = process.env.E2E_FAKE_BOAT === "1";
const BOAT_API = FAKE_BOAT ? `http://127.0.0.1:${Number(process.env.E2E_BOAT_PORT ?? 8794)}/api/v1` : "https://boat.dev/api/v1";
const fake = FAKE_BOAT ? { BOAT_API_KEY: "boat_fake_local", BOAT_ORG: "", BOAT_SNAPSHOT: "fake-snapshot" } : {};
export async function cloudSession(name, opts = {}) {
  const { S2_ADMIN_TOKEN, S2_BASIN, BOAT_API_KEY, BOAT_ORG = "", BOAT_SNAPSHOT, CLAUDE_CODE_OAUTH_TOKEN, BRIDGE_CLI } = { ...process.env, ...fake };
  // opts.claude === false: no Claude token (a session of another agent, as scripts/antigravity-e2e.mjs).
  const claude = opts.claude !== false;
  for (const [k, v] of Object.entries({ S2_ADMIN_TOKEN, S2_BASIN, BOAT_API_KEY, BOAT_SNAPSHOT, BRIDGE_CLI, ...(claude ? { CLAUDE_CODE_OAUTH_TOKEN } : {}) }))
    if (!v) throw new Error(`${k} is required`);
  const PORT = Number(process.env.E2E_PORT ?? 8793);
  const BASE = `http://localhost:${PORT}`;
  const ENV_FILE = `.dev.vars.${name}-e2e`;
  const STATE = `.wrangler/${name}-e2e-${randomBytes(4).toString("hex")}`;
  const BRIDGE_SECRET_KEY = randomBytes(32).toString("base64");
  const t0 = Date.now();
  const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s] ${m}`);
  const results = [];
  const check = (what, detail) => (results.push({ name: what, ...detail }), log(`PASS ${what} ${JSON.stringify(detail)}`));
  async function call(method, path, { token, body, headers = {} } = {}) {
    const res = await fetch(BASE + path, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), "expo-origin": "dorks://", ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return { status: res.status, body: parsed };
  }
  const ok = async (p, what) => {
    const r = await p;
    assert.ok(r.status >= 200 && r.status < 300, `${what}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const waitFor = async (what, fn, ms = 120_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
      const v = await fn();
      if (v) return v;
    }
    throw new Error(`timed out waiting for ${what}`);
  };
  async function signUp(who) {
    const email = `${who}-${randomBytes(4).toString("hex")}@e2e.test`;
    const res = await fetch(BASE + "/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", "expo-origin": "dorks://" },
      body: JSON.stringify({ email, password: "e2e-password-123", name: who }),
    });
    assert.equal(res.status, 200, await res.clone().text());
    return { token: res.headers.get("set-auth-token"), id: (await res.json()).user.id, email, name: who };
  }
  const hmac = (key, msg) => createHmac("sha256", key).update(msg).digest("hex");
  const secretOf = (id) => hmac(BRIDGE_SECRET_KEY, `bridge|${id}`);
  const boatHeaders = { authorization: `Bearer ${BOAT_API_KEY}`, ...(BOAT_ORG ? { "x-boat-org": BOAT_ORG } : {}) };
  const admin = new S2({ token: S2_ADMIN_TOKEN, basin: S2_BASIN });
  const home = mkdtempSync(join(tmpdir(), `${name}-e2e-home-`));
  const bstate = mkdtempSync(join(tmpdir(), `${name}-e2e-state-`));
  const bridges = [];
  const bridgeLogs = [];
  const stop = new AbortController();
  const readers = [];
  let wrangler;
  const fakeBoatServer = FAKE_BOAT ? await (await import("../fake-boat.mjs")).fakeBoat(Number(process.env.E2E_BOAT_PORT ?? 8794)) : null;
  let boxId = null;
  const h = { BASE, log, check, call, ok, waitFor, signUp, results, home, workdir: join(home, "work"), bridgeLogs, t0, secretOf };

  const workerTokenId = `e2e-worker-${randomBytes(4).toString("hex")}`;
  let workerToken = null;
  // Defined before anything is allocated: a setup that fails halfway (wrangler up, sign-up refused) still revokes the s2 token, stops
  // wrangler and removes the env file and state (cloudSession calls it, then rethrows).
  h.finish = async (failed) => {
    try {
      for (const b of bridges) b.kill("SIGKILL");
      stop.abort();
      await Promise.race([Promise.allSettled(readers), sleep(3000)]);
      if (boxId) await fetch(`${BOAT_API}/sandboxes/${boxId}`, { method: "DELETE", headers: { ...boatHeaders, "x-ascii-confirm-delete": boxId } }).catch(() => {});
      if (h.org && h.alice) await call("POST", "/api/auth/organization/delete", { token: h.alice.token, body: { organizationId: h.org } }).catch(() => {});
      if (workerToken) await admin.revokeToken(workerTokenId).catch(() => {});
    } finally {
      wrangler?.kill();
      fakeBoatServer?.close();
      rmSync(ENV_FILE, { force: true });
      rmSync(STATE, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
      rmSync(bstate, { recursive: true, force: true });
    }
    if (failed) {
      console.error(
        String(globalThis.wlog ?? "")
          .split("\n")
          .filter((l) => !/Environment Variable/.test(l))
          .slice(-30)
          .join("\n"),
      );
      console.error(bridgeLogs.join("").split("\n").slice(-40).join("\n"));
    }
    console.log(JSON.stringify({ ok: !failed, seconds: (Date.now() - t0) / 1000, results }, null, 2));
  };
  try {
    workerToken = await admin.issueToken(
      workerTokenId,
      {
        basins: { exact: S2_BASIN },
        streams: { prefix: "orgs/" },
        access_tokens: { prefix: "rt/" },
        ops: [
          "issue-access-token",
          "revoke-access-token",
          "list-access-tokens",
          "list-streams",
          "create-stream",
          "delete-stream",
          "get-stream-config",
          "reconfigure-stream",
          "append",
          "read",
          "check-tail",
          "fence",
          "trim",
        ],
      },
      new Date(Date.now() + 3 * 3600_000),
    );
    const vars = readFileSync(".dev.vars.example", "utf8")
      .replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${randomBytes(32).toString("base64")}`)
      .replace(/^BETTER_AUTH_URL=.*$/m, `BETTER_AUTH_URL=${BASE}`)
      .replace(/^DEV_PLAN=.*$/m, "DEV_PLAN=teams")
      .replace(/^(BOAT_|S2_|ORG_SECRETS_KEK|BRIDGE_SECRET_KEY|RUNTIME_SLEEP_MS).*$/gm, "");
    writeFileSync(
      ENV_FILE,
      `${vars}\nORG_SECRETS_KEK=${randomBytes(32).toString("base64")}\nBRIDGE_SECRET_KEY=${BRIDGE_SECRET_KEY}\nRUNTIME_SLEEP_MS=3600000\n` +
        `S2_ACCESS_TOKEN=${workerToken}\nS2_BASIN=${S2_BASIN}\nS2_ENCRYPTION_KEK=${randomBytes(32).toString("base64")}\n${FAKE_BOAT ? `DEV_SESSION_BOAT_URL=${BOAT_API}\n` : ""}${opts.vars ?? ""}`,
      { mode: 0o600 },
    );
    if (
      await fetch(BASE + "/").then(
        () => true,
        () => false,
      )
    )
      throw new Error(`port ${PORT} is in use`);
    execFileSync("wrangler", ["d1", "migrations", "apply", "dorks-cloud", "--local", "--persist-to", STATE], { stdio: "ignore" });
    wrangler = spawn("wrangler", ["dev", "--local", "--port", String(PORT), "--persist-to", STATE, "--env-file", ENV_FILE, "--test-scheduled"], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BOAT_|S2_|CLAUDE|GITHUB)/.test(k))), WRANGLER_SEND_METRICS: "false" },
    });
    globalThis.wlog = "";
    wrangler.stdout.on("data", (d) => ((globalThis.wlog += d), process.env.E2E_WLOG && appendFileSync(process.env.E2E_WLOG, d)));
    wrangler.stderr.on("data", (d) => ((globalThis.wlog += d), process.env.E2E_WLOG && appendFileSync(process.env.E2E_WLOG, d)));
    await waitFor(
      "wrangler dev",
      () =>
        fetch(BASE + "/").then(
          (r) => r.ok,
          () => false,
        ),
      30_000,
    );
    log(`wrangler dev up on ${BASE} (real s2 ${S2_BASIN}, real Boat, real Claude)`);

    // A Dorks Teams org: alice owner, bob member, mallory outside; the Boat key, snapshot and Claude token as org secrets.
    h.alice = await signUp("alice");
    [h.bob, h.mallory] = await Promise.all([signUp("bob"), signUp("mallory")]);
    h.org = (await ok(call("POST", "/api/auth/organization/create", { token: h.alice.token, body: { name: `${name} e2e`, slug: `${name}-${randomBytes(4).toString("hex")}` } }), "team")).id;
    const inv = await ok(call("POST", "/api/auth/organization/invite-member", { token: h.alice.token, body: { email: h.bob.email, role: "member", organizationId: h.org } }), "invite");
    await ok(call("POST", "/api/auth/organization/accept-invitation", { token: h.bob.token, body: { invitationId: inv.id } }), "accept");
    for (const [k, value] of Object.entries({ BOAT_API_KEY, BOAT_SNAPSHOT, ...(BOAT_ORG ? { BOAT_ORG } : {}), ...(claude ? { CLAUDE_CODE_OAUTH_TOKEN } : {}) }))
      await ok(call("PUT", `/v1/orgs/${h.org}/runtime/secrets/${k}`, { token: h.alice.token, body: { value } }), `secret ${k}`);
    /** A statement on the Worker's local D1 (what the App's install flow or a webhook would have written). */
    h.d1 = (sql) => execFileSync("wrangler", ["d1", "execute", "dorks-cloud", "--local", "--persist-to", STATE, "--command", sql], { stdio: "ignore" });
    h.api = (path) => `/v1/orgs/${h.org}/api${path}`;

    h.boatState = async (id) => {
      const res = await fetch(`${BOAT_API}/sandboxes/${id}`, { headers: boatHeaders });
      if (res.status === 404) return 404;
      return (await res.json()).sandbox?.state ?? `HTTP ${res.status}`;
    };
    h.row = async (id) => (await ok(call("GET", `/v1/dev/runtime/orgs/${h.org}/sessions/${id}`, { token: h.alice.token }), "session")).session;

    /** The org feed as bob reads it. */
    h.feed = [];
    const feedReader = new StreamReader({
      raw: true,
      fromTimestamp: Date.now(),
      grant: async () => {
        const g = await ok(call("POST", `/v1/realtime/orgs/${h.org}/live-token`, { token: h.bob.token }), "live token");
        return { token: g.token, expiresAt: g.expiresAt, url: g.urls.feed, encryptionKey: g.encryptionKey };
      },
    });
    readers.push(
      (async () => {
        for await (const item of feedReader.items(stop.signal)) h.feed.push(JSON.parse(item.body));
      })(),
    );

    /** Starts a session through the session API (POST /api/dorks) and waits for its real Boat sandbox. */
    h.startSession = async (message, user = h.alice, extra = {}) => {
      const { id } = await ok(call("POST", h.api("/dorks"), { token: user.token, body: { message, ...extra } }), "start");
      boxId = String(await waitFor("the box", async () => (await h.row(id)).box_id));
      check("session started: a real Boat sandbox", { box: boxId, boat: await h.boatState(boxId) });
      const items = [];
      const reader = new StreamReader({ grant: () => ok(call("POST", `/v1/realtime/orgs/${h.org}/sessions/${id}/read-token`, { token: h.bob.token }), "read token") });
      readers.push(
        (async () => {
          for await (const item of reader.items(stop.signal)) items.push(item);
        })(),
      );
      const events = () => items.filter((i) => i.kind === "event" || i.kind === "note").flatMap((i) => JSON.parse(i.body));
      const assistantText = () =>
        events()
          .filter((e) => e.type === "assistant_message")
          .map((e) => e.text.trim());
      return { id, items, events, assistantText };
    };

    /** handlemotion/dorks's real bridge for the session, here as a process (S2Transport against this Worker). */
    h.startBridge = (id, extraEnv = {}) => {
      const child = spawn(process.execPath, [resolve(BRIDGE_CLI)], {
        env: {
          PATH: process.env.PATH,
          HOME: home,
          DORK_ID: id,
          BRIDGE_SECRET: secretOf(id),
          DORKS_TRANSPORT: "s2",
          DORKS_WORKER_URL: BASE,
          DORKS_STATE_DIR: bstate,
          DORKS_SOCK_DIR: bstate,
          DORKS_WORKDIR: h.workdir,
          DORKS_CLAUDE_ARGS: "--model haiku",
          ...extraEnv,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const n = bridges.length + 1;
      child.stdout.on("data", (d) => bridgeLogs.push(`[bridge ${n}] ${d}`));
      child.stderr.on("data", (d) => bridgeLogs.push(`[bridge ${n}] ${d}`));
      child.exited = new Promise((r) => child.on("exit", (code, signal) => r({ code, signal })));
      bridges.push(child);
      return child;
    };
    h.say = (id, text, user = h.alice) => ok(call("POST", h.api(`/dorks/${id}/messages`), { token: user.token, body: { text } }), "message");
    h.sha256 = (s) => createHash("sha256").update(s).digest("hex");
  } catch (e) {
    console.error("FAIL during setup", e);
    await h.finish(true).catch(() => {});
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { cleanedUp: true });
  }
  return h;
}

/** Runs body(h) on a fresh cloud session harness, cleans up, and exits 0 or 1. */
export async function runE2E(name, body, opts) {
  let h;
  let failed = false;
  try {
    h = await cloudSession(name, opts);
    await body(h);
  } catch (e) {
    failed = true;
    if (!e?.cleanedUp) console.error("FAIL", e);
  } finally {
    if (h) await h.finish(failed);
    process.exit(failed ? 1 : 0);
  }
}
