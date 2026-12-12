// A Mac worker that does not start (src/runtime/macRuntime.ts, jobs.ts, timers.ts, startFailure.ts, crew.ts): what Namespace
// refuses ends as an error with the reason and the fix, for a worker a dork starts and one a member starts; its coordinator is told;
// and the first message, and one sent while it was down, wait for the start that works. The first Mac worker in production
// (2026-12-12) had a token that could create the VM but not run commands on it: the worker read "sleeping" and said nothing.
// On an in-memory SQLite D1 with every migration, against a fake of Namespace's Connect JSON API.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
vi.mock("cloudflare:sockets", () => ({
  connect: () => {
    throw new Error("no sockets in tests");
  },
}));
// The bridge bundle a Mac's setup fetches: this Worker's own, which a test build does not carry.
vi.mock("../../src/runtime/bridgeAsset.ts", () => ({ workerBridge: async () => ({ base64: btoa("bridge"), sha256: "f".repeat(64) }) }));

const { crewOp, CrewError } = await import("../../src/runtime/crew.ts");
const { dorkView } = await import("../../src/runtime/api.ts");
const { runtimeEngine } = await import("../../src/runtime/engine.ts");
const { dispatch, messageCommand } = await import("../../src/runtime/lifecycle.ts");
const { fireTimer } = await import("../../src/runtime/timers.ts");
const { setSecret } = await import("../../src/runtime/secrets.ts");
const { NAMESPACE_TOKEN } = await import("../../src/runtime/runtimes.ts");
const { macTimeout, shownState, startFailure } = await import("../../src/runtime/startFailure.ts");
const { macStartError, MacRefused, MacStartFailed } = await import("../../src/runtime/macRuntime.ts");
const { NamespaceError } = await import("@dorks/core/namespace");

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
let db: DatabaseSync;
let env: any;

/** Namespace, as far as a Mac worker uses it. `denyExec`: the token lacks the instance "exec" action, as production's did. */
const ns = { denyExec: false, calls: [] as { method: string; body: any; auth: string | null }[], instances: new Map<string, string>() };

const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  const method = url.split("/").pop()!;
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  ns.calls.push({ method, body, auth: new Headers(init?.headers).get("authorization") });
  const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
  if (!url.includes("namespaceapis.com")) return json({ error: "not faked" }, 599);
  if (method === "ListInstances") return json({ instances: [] });
  if (method === "CreateInstance") {
    const instanceId = `inst${ns.instances.size + 1}`;
    ns.instances.set(instanceId, "RUNNING");
    return json({ metadata: { instanceId, status: "CREATING" } });
  }
  if (method === "DescribeInstance") {
    const status = ns.instances.get(body.instanceId);
    if (!status || status === "DESTROYED") return json({ code: "not_found", message: "instance not found" }, 404);
    return json({ metadata: { instanceId: body.instanceId, status }, extendedMetadata: { commandServiceEndpoint: "https://cmd.us.namespaceapis.com" } });
  }
  if (method === "RunCommandSync") return ns.denyExec ? json({ code: "permission_denied", message: "access denied (rid=0example0request0id0)" }, 403) : json({ stdout: btoa("started") });
  if (method === "DestroyInstance") {
    ns.instances.set(body.instanceId, "DESTROYED");
    return json({});
  }
  return new Response("404 page not found", { status: 404 });
}) as typeof fetch;

beforeEach(async () => {
  db = new DatabaseSync(":memory:");
  for (const f of readdirSync(dir)
    .filter((n) => n.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(dir + f, "utf8"));
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (db.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  env = {
    DB: { prepare: (sql: string) => stmt(sql), batch: async (ss: ReturnType<typeof stmt>[]) => Promise.all(ss.map((s) => s.run())) },
    // The Queue's delayed backup of a job: the inline attempt (lifecycle.ts runInline) is what runs here.
    RUNTIME_JOBS: { sendBatch: async () => {} },
    ORG_SECRETS_KEK: randomBytes(32).toString("base64"),
    BRIDGE_SECRET_KEY: "test-bridge-key",
    BETTER_AUTH_URL: "https://api.dorks.test",
    DEV: "1",
  };
  ns.denyExec = false;
  ns.calls = [];
  ns.instances = new Map();
  vi.stubGlobal("fetch", fakeFetch);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  db.prepare("insert into runtime_sessions (id, org_id, title, mode, state, created_at, last_activity_at) values ('n1', 'org1', 'Lead', 'nerd', 'idle', 0, 0)").run();
  await setSecret(env, "org1", NAMESPACE_TOKEN, "nsrt_theirs", "alice");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type SessionRow = Record<string, any>;
const session = (id: string) => db.prepare("select * from runtime_sessions where id = ?").get(id) as SessionRow;
const view = (id: string) => dorkView(session(id) as never) as Record<string, any>;
const called = (method: string) => ns.calls.filter((c) => c.method === method);

/** Waits for the jobs a transition started (run inline, not awaited by dispatch) and whatever they started in turn. */
async function settle() {
  let quiet = 0;
  for (let i = 0; i < 2000 && quiet < 5; i++) {
    const open = (db.prepare("select count(*) n from runtime_jobs where done_at is null").get() as { n: number }).n;
    quiet = open ? 0 : quiet + 1;
    await new Promise((r) => setTimeout(r, 2));
  }
  assert.ok(quiet >= 5, "jobs did not finish");
}

const startAsDork = async (args: Record<string, unknown> = {}) => {
  const r = (await crewOp(env, { id: "n1" } as never, {
    tool: "dork_create",
    args: { target: "mac", title: "Fix the Mac build", message: "Build the Mac app and fix what breaks.", ...args },
  })) as Record<string, any>;
  await settle();
  return r.id as string;
};

/** New session's Mac option: POST /api/dorks with location "mac" calls the engine with exactly this (api.ts). */
const startAsMember = async () => {
  const { id } = await runtimeEngine(env).startSession("org1", { mode: "chat", instructions: "Build the Mac app and fix what breaks.", title: "Fix the Mac build", location: "mac", local: null });
  await settle();
  return id;
};

const EXEC_REASON = 'Namespace would not let Dorks run commands on the Mac (access denied (rid=0example0request0id0)): the token is missing the instance "exec" action.';

test("a Mac a dork starts and one a member starts go through the same start: the same row, the same job, the same VM", async () => {
  const a = await startAsDork();
  const b = await startAsMember();
  for (const id of [a, b]) {
    const s = session(id);
    assert.equal(s.location, "mac");
    assert.equal(s.build_id, null); // no build: builds are Linux images, the VM's image comes from Namespace's selectors
    assert.equal(s.box_provider, "namespace");
    assert.equal(s.state, "creating"); // set up, waiting for its bridge
    assert.equal(s.queued, 1);
    assert.deepEqual(view(id).macStage, "starting");
  }
  assert.equal(session(a).parent_id, "n1");
  assert.equal(session(b).parent_id, null);
  const [first, second] = called("CreateInstance").map((c) => ({ ...c.body, labels: c.body.labels.filter((l: { name: string }) => l.name !== "dorks-box"), deadline: null }));
  assert.deepEqual(first, second);
  assert.deepEqual(first.shape, {
    virtualCpu: 6,
    memoryMegabytes: 14336,
    os: "macos",
    machineArch: "arm64",
    selectors: [
      { name: "macos.version", value: "26.x" },
      { name: "image.with", value: "xcode-26" },
    ],
  });
  for (const c of ns.calls) assert.equal(c.auth, "Bearer nsrt_theirs");
  // The bridge goes onto the VM through the command service: the same setup for both, with a PATH that finds macOS's tools.
  const setups = called("RunCommandSync");
  assert.equal(setups.length, 2);
  for (const c of setups) {
    const vars = Object.fromEntries(c.body.command.envVars.map((v: { name: string; value: string }) => [v.name, v.value]));
    assert.equal(vars.PATH, "/usr/bin:/bin:/usr/sbin:/sbin:/opt/nsc/bin");
    assert.match(vars.DORKS_BRIDGE_URL, /^https:\/\/api\.dorks\.test\/v1\/bridge-bundle\/f{64}\?exp=\d+&sig=[0-9a-f]{64}$/);
    assert.equal(vars.DORKS_WORKER_URL, "https://api.dorks.test");
    assert.ok(vars.BRIDGE_SECRET && vars.DORK_ID);
  }
});

test("a token that cannot run commands on the Mac: the worker is in error with the reason and the fix, the VM is destroyed, nothing is retried", async () => {
  ns.denyExec = true;
  const id = await startAsDork();
  const s = session(id);
  // The machine pauses a failed worker's box and calls it sleeping (core machine.ts): that is the row, not what anyone is shown.
  assert.equal(s.state, "sleeping");
  assert.equal(s.last_error, `${EXEC_REASON} Connect a new token in Settings › Connections › Mac Workers (the page shows the command), then send a message to try again.`);
  const v = view(id);
  assert.equal(v.state, "error");
  assert.equal(v.error, s.last_error);
  assert.equal(v.macStage, undefined); // not "Booting macOS…" over a worker that is not booting
  // One VM was made, and it is gone: its minutes stop with the failure.
  assert.equal(called("CreateInstance").length, 1);
  assert.equal(called("RunCommandSync").length, 1);
  assert.deepEqual(
    called("DestroyInstance").map((c) => c.body.instanceId),
    ["inst1"],
  );
  const usage = db.prepare("select resource_id, ended_at from runtime_usage where session_id = ?").all(id) as { resource_id: string; ended_at: number | null }[];
  assert.equal(usage.length, 1);
  assert.ok(usage[0]!.ended_at);
  // The first message is still owed.
  assert.equal(s.queued, 1);
});

test("the dork that started it is told once why it could not start, and sees it failed, not asleep on its first turn", async () => {
  ns.denyExec = true;
  const id = await startAsDork();
  const notes = (db.prepare("select body from runtime_command_outbox where session_id = 'n1'").all() as { body: string }[]).map((r) => JSON.parse(r.body));
  assert.equal(notes.length, 1);
  assert.equal(notes[0].t, "notify");
  assert.match(notes[0].text, /^<[a-z-]+ source="crew">\n## Your worker "Fix the Mac build" \(id [0-9a-f-]{36}\) could not start on its Mac\n/);
  assert.ok(notes[0].text.includes(EXEC_REASON));
  assert.ok(notes[0].text.includes("only the user can fix it"));
  const listed = (await crewOp(env, { id: "n1" } as never, { tool: "dork_list", args: {} })) as Record<string, any>;
  const w = listed.dorks.find((d: { id: string }) => d.id === id);
  assert.equal(w.state, "error");
  assert.equal(w.settled, true);
  assert.ok(w.error.startsWith(EXEC_REASON));
});

test("a member's own Mac worker fails the same way, with no dork to tell", async () => {
  ns.denyExec = true;
  const id = await startAsMember();
  assert.equal(view(id).state, "error");
  assert.ok(view(id).error.startsWith(EXEC_REASON));
  assert.equal((db.prepare("select count(*) n from runtime_command_outbox").get() as { n: number }).n, 0);
});

test("a message sent after the failure tries again on a new Mac; once the bridge connects, it and the first message go out", async () => {
  ns.denyExec = true;
  const id = await startAsDork();
  // The owner's "??". Still no exec: a second VM, the same refusal, said again (and the dork told again: it is a new attempt).
  await dispatch(env, id, { t: "user_message" }, { queued: true, command: messageCommand("??", { id: "u1", name: "Riley" }), read: true });
  await settle();
  assert.equal(called("CreateInstance").length, 2);
  // The replacement deletes the first Mac again before making the second (already gone: harmless), and the second is destroyed too.
  assert.deepEqual([...new Set(called("DestroyInstance").map((c) => c.body.instanceId))], ["inst1", "inst2"]);
  assert.deepEqual([...ns.instances.values()], ["DESTROYED", "DESTROYED"]);
  assert.equal(view(id).state, "error");
  assert.equal((db.prepare("select count(*) n from runtime_command_outbox where session_id = 'n1'").get() as { n: number }).n, 2);
  // The token is replaced. The next message starts a Mac that sets up.
  ns.denyExec = false;
  await dispatch(env, id, { t: "user_message" }, { queued: true, command: messageCommand("try again", { id: "u1", name: "Riley" }), read: true });
  // On its way up it is not in error any more.
  assert.notEqual(view(id).state, "error");
  await settle();
  let s = session(id);
  assert.equal(s.state, "creating");
  assert.equal(s.box_id, "ns:inst3");
  assert.equal(s.bridge_connected_at, null);
  assert.equal(view(id).macStage, "starting");
  assert.equal(view(id).error, undefined);
  // Both messages sent while it was down are in the outbox, unacknowledged, for the bridge that connects (the first message is in
  // the command stream since the start: `queued`).
  const waiting = (db.prepare("select body from runtime_command_outbox where session_id = ? order by created_at, rowid").all(id) as { body: string }[]).map((r) => JSON.parse(r.body).text);
  assert.deepEqual(waiting, ["??", "try again"]);
  assert.equal(s.queued, 1);
  // The bridge's first contact, then its ready (bridge.ts): the machine delivers what waits.
  db.prepare("update runtime_sessions set bridge_connected_at = 1 where id = ?").run(id);
  const ready = await dispatch(env, id, { t: "agent_ready" });
  assert.equal(ready?.state, "working");
  assert.ok(ready?.effects.includes("deliver_outbox"));
  s = session(id);
  assert.equal(startFailure(s as never), null);
  assert.equal(view(id).state, "working");
});

test("a message sent while the Mac boots waits for it: nothing is dropped, nothing restarts", async () => {
  const id = await startAsMember();
  const before = ns.calls.length;
  const r = await dispatch(env, id, { t: "user_message" }, { queued: true, command: messageCommand("??", { id: "u1", name: "Riley" }), read: true });
  await settle();
  assert.deepEqual({ state: r?.state, effects: r?.effects }, { state: "creating", effects: [] });
  assert.equal(ns.calls.length, before);
  assert.equal((db.prepare("select count(*) n from runtime_command_outbox where session_id = ?").get(id) as { n: number }).n, 1);
  assert.equal(session(id).queued, 1);
});

test("a Mac that never connects says where it stopped when the watchdog fires, and is destroyed", async () => {
  const id = await startAsDork();
  // Set up, but its bridge never called back.
  const { due_at } = db.prepare("select due_at from runtime_timers where session_id = ? and name = 'watchdog'").get(id) as { due_at: number };
  assert.equal(await fireTimer(env, id, "watchdog", due_at), true);
  await settle();
  const v = view(id);
  assert.equal(v.state, "error");
  assert.equal(v.error, "The Mac was set up, but its agent did not connect to Dorks in time. Send a message to try again on a new Mac.");
  assert.deepEqual(
    called("DestroyInstance").map((c) => c.body.instanceId),
    ["inst1"],
  );
  const [note] = (db.prepare("select body from runtime_command_outbox where session_id = 'n1'").all() as { body: string }[]).map((r) => JSON.parse(r.body));
  assert.ok(note.text.includes("did not connect to Dorks in time"));
  assert.equal(macTimeout("booting", true), 'The Mac did not come up in time (it stopped at "Booting macOS"). Send a message to try again on a new Mac.');
  assert.equal(macTimeout("requesting", false), 'The Mac did not come up in time (it stopped at "Requesting a Mac"). Send a message to try again on a new Mac.');
});

test("only a start that failed reads as an error: a worker that slept after working, or failed with its bridge up, keeps its state", () => {
  const row = (r: Record<string, unknown>) => ({ state: "sleeping", provider: "claude", last_error: null, bridge_connected_at: null, ...r }) as never;
  assert.equal(shownState(row({})), "sleeping"); // imported, or never failed
  assert.equal(shownState(row({ last_error: "The agent exited.", bridge_connected_at: 5 })), "sleeping"); // it had come up
  assert.equal(shownState(row({ last_error: "Namespace refused", state: "sleeping" })), "error");
  assert.equal(shownState(row({ last_error: "Namespace refused", state: "waking" })), "waking"); // being tried again
  assert.equal(shownState(row({ last_error: "old", state: "sleeping", provider: "pi" })), "sleeping"); // a pi dork has no bridge
});

test("what cannot work again is refused at once; what may is retried by the job before it is said", () => {
  const of = (status: number, code: string, method: string, message = "x") => macStartError(new NamespaceError(`namespace: ${message}`, status, code, method), "byo");
  assert.ok(of(403, "permission_denied", "RunCommandSync", "access denied") instanceof MacRefused);
  assert.ok(of(401, "unauthenticated", "CreateInstance", "invalid token format") instanceof MacRefused);
  assert.ok(of(429, "resource_exhausted", "CreateInstance") instanceof MacRefused);
  assert.ok(of(504, "deadline_exceeded", "boot") instanceof MacRefused);
  assert.ok(of(0, "unavailable", "CreateInstance", "fetch failed") instanceof MacStartFailed);
  assert.ok(of(502, "failed_precondition", "setup", "exit 7, npm broke") instanceof MacStartFailed);
  const plain = new Error("D1 is down");
  assert.equal(macStartError(plain, "byo"), plain);
});

test("with no Namespace account a dork's Mac worker is refused before anything is made", async () => {
  db.prepare("delete from org_secrets").run();
  await assert.rejects(
    crewOp(env, { id: "n1" } as never, { tool: "dork_create", args: { target: "mac", message: "Build the iOS app." } }),
    (e: unknown) => e instanceof CrewError && e.status === 412 && /has not connected Namespace/.test(e.message),
  );
  assert.equal((db.prepare("select count(*) n from runtime_sessions").get() as { n: number }).n, 1);
  assert.equal(ns.calls.length, 0);
});
