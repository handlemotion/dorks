// Cards sent to a sleeping or failed session go straight to its events stream (src/runtime/chatCards.ts, src/realtime/index.ts):
// no bridge is running to copy `{t: "note"}` commands from `commands`, so without a direct write post-merge `pr_merged` and `ship`
// cards stay invisible until something wakes the box.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test, vi } from "vite-plus/test";
import { S2 } from "@dorks/shared/s2";
import { StreamReader } from "@dorks/shared/s2Reader";
import { BridgeWriter, ConflictError } from "@dorks/shared/s2Writer";
import { ACCOUNT_URL, BASIN_URL, FakeS2, ROOT } from "../realtime/fake-s2.ts";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
const { sessionCard } = await import("../../src/runtime/chatCards.ts");
const { listEvents } = await import("../../src/runtime/events.ts");
const { realtimeFromEnv } = await import("../../src/realtime/index.ts");
const { sessionStreams } = await import("../../src/realtime/names.ts");

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
const BASIN = "b";
let db: DatabaseSync;
let env: Record<string, unknown>;
let fake: FakeS2;
const realFetch = globalThis.fetch;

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
  fake = new FakeS2();
  globalThis.fetch = fake.fetch as typeof fetch;
  env = {
    DB: { prepare: (sql: string) => stmt(sql) },
    S2_ACCESS_TOKEN: ROOT,
    S2_BASIN: BASIN,
    S2_ACCOUNT_URL: ACCOUNT_URL,
    S2_BASIN_URL: BASIN_URL,
  };
  db.prepare("insert into runtime_sessions (id, org_id, title, state, box_id, created_at, last_activity_at) values ('d1', 'org1', 'Dork', 'sleeping', 'box1', 0, 0)").run();
  await realtimeFromEnv(env as never)!.openSession("org1", "d1");
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const shipEvent = (status: "watching" | "shipped") => ({
  type: "ship",
  ship: {
    id: 6665,
    repo: "handlemotion/dorks",
    number: 1248,
    url: "https://github.com/handlemotion/dorks/pull/1248",
    baseRef: "main",
    sha: "cfd04fb46a840146f98ebbfff1b8545b51782c77",
    status,
    stages: [],
    startedAt: 1_700_000_000_000,
  },
});

const connectBridge = async () => {
  const rt = realtimeFromEnv(env as never)!;
  const g = await rt.bridgeConnect("org1", "d1");
  const s2 = new S2({ token: g.token, basin: BASIN, accountUrl: ACCOUNT_URL, basinUrl: BASIN_URL, fetch: fake.fetch });
  const w = await BridgeWriter.open({ s2, streams: g.streams, fence: g.fence, sleep: async () => {} });
  return { g, w };
};

test("a sleeping session receives pr_merged and ship cards in its transcript without waking the box", async () => {
  const { w } = await connectBridge();
  await w.append([{ bseq: 1, body: JSON.stringify([{ type: "assistant_message", messageId: "m1", text: "Opened #1248." }]) }]);

  // Live viewer already following the transcript before the merge arrives.
  const rt = realtimeFromEnv(env as never)!;
  const reader = new StreamReader({ afterSeq: w.nextSeq - 1, afterBseq: w.lastBseq, grant: () => rt.readToken("org1", "d1"), fetch: fake.fetch });
  const ac = new AbortController();
  const liveTypes: string[] = [];
  const watching = (async () => {
    for await (const item of reader.items(ac.signal)) {
      if (item.kind !== "note") continue;
      for (const e of JSON.parse(item.body) as { type: string }[]) liveTypes.push(e.type);
      if (liveTypes.length >= 2) ac.abort();
    }
  })();

  assert.equal(await sessionCard(env as never, "d1", [{ type: "pr_merged", url: "https://github.com/handlemotion/dorks/pull/1248", number: 1248 }], "pr_merged|handlemotion/dorks#1248"), true);
  assert.equal(await sessionCard(env as never, "d1", [shipEvent("watching")], "ship:watching"), true);
  await watching;

  assert.deepEqual(liveTypes, ["pr_merged", "ship"]);
  const page = await listEvents(env as never, "org1", "d1", { limit: 10 });
  assert.deepEqual(
    page.events.map((e) => e.type),
    ["ship", "pr_merged", "assistant_message"],
  );
  // Nothing queued on commands while sleeping.
  assert.equal(fake.streams.get(`${BASIN}/${sessionStreams("org1", "d1").commands}`)?.records.length ?? 0, 0);
});

test("duplicate keys, lost acks, and concurrent cards on a sleeping session land once each", async () => {
  await Promise.all([
    sessionCard(env as never, "d1", [{ type: "pr_merged", url: "https://github.com/handlemotion/dorks/pull/1248", number: 1248 }], "pr_merged|handlemotion/dorks#1248"),
    sessionCard(env as never, "d1", [shipEvent("watching")], "ship:watching"),
  ]);
  // Sending the same key again is a no-op; a lost ack retries without duplicating.
  assert.equal(await sessionCard(env as never, "d1", [shipEvent("watching")], "ship:watching"), true);
  fake.loseNextAck.add(sessionStreams("org1", "d1").events);
  assert.equal(await sessionCard(env as never, "d1", [shipEvent("shipped")], "ship:shipped"), true);

  const page = await listEvents(env as never, "org1", "d1", { limit: 10 });
  const ships = page.events.filter((e) => e.type === "ship");
  assert.equal(page.events.filter((e) => e.type === "pr_merged").length, 1);
  assert.equal(ships.length, 2);
});

test("bridge resume preserves bseq and cursor after worker notes, and a memory-paused bridge gets ConflictError (not FencedError)", async () => {
  const rt = realtimeFromEnv(env as never)!;
  const old = await connectBridge();
  await rt.sendCommand("org1", "d1", { cid: "user-00000001", body: JSON.stringify({ t: "user_message", id: "u1", text: "hi" }), by: "u1" });
  const ac = new AbortController();
  for await (const cmd of old.w.commands(ac.signal)) {
    await old.w.ack(cmd);
    ac.abort();
  }
  await old.w.append([{ bseq: 7, body: JSON.stringify([{ type: "assistant_message", messageId: "m7", text: "done" }]) }]);
  assert.equal(old.w.cursor, 1);

  // Box sleeps; Worker writes ship card directly without changing the fence token.
  assert.equal(await sessionCard(env as never, "d1", [shipEvent("shipped")], "ship:shipped"), true);

  // A memory-paused bridge waking with the old writer gets ConflictError (triggers reconnect), never FencedError (which stops it).
  await assert.rejects(old.w.append([{ bseq: 8, body: JSON.stringify([{ type: "assistant_message", messageId: "m8", text: "stale" }]) }]), ConflictError);

  // A fresh/reconnected bridge resumes cleanly from bseq 7, cursor 1, after the worker's note.
  const fresh = await connectBridge();
  assert.equal(fresh.w.lastBseq, 7);
  assert.equal(fresh.w.cursor, 1);
});

test("an awake session still routes cards through commands so the running bridge stays undisturbed", async () => {
  db.prepare("update runtime_sessions set state = 'idle' where id = 'd1'").run();
  const { w } = await connectBridge();
  await w.append([{ bseq: 1, body: JSON.stringify([{ type: "assistant_message", messageId: "m1", text: "ready" }]) }]);

  assert.equal(await sessionCard(env as never, "d1", [shipEvent("watching")], "ship:awake"), true);
  assert.equal(fake.streams.get(`${BASIN}/${sessionStreams("org1", "d1").commands}`)?.records.length, 1);
  // Running bridge can still append without a conflict.
  await w.append([{ bseq: 2, body: JSON.stringify([{ type: "assistant_message", messageId: "m2", text: "still running" }]) }]);
});

test("drainPendingNotes flushes note commands queued during a pause window and stops before non-note commands", async () => {
  const rt = realtimeFromEnv(env as never)!;
  const { w } = await connectBridge();
  await w.append([{ bseq: 3, body: JSON.stringify([{ type: "assistant_message", messageId: "m3", text: "opened" }]) }]);
  // A ship note landed while the box was pausing, followed later by a user message.
  await rt.sendCommand("org1", "d1", { cid: "note-00000001", body: JSON.stringify({ t: "note", events: [shipEvent("watching")] }), by: "worker" });
  await rt.sendCommand("org1", "d1", { cid: "user-00000002", body: JSON.stringify({ t: "user_message", id: "u2", text: "hey" }), by: "u1" });

  const drained = await rt.drainPendingNotes("org1", "d1");
  assert.equal(drained, 1);

  const page = await listEvents(env as never, "org1", "d1", { limit: 10 });
  assert.deepEqual(
    page.events.map((e) => e.type),
    ["ship", "assistant_message"],
  );
  // The next bridge starts at cursor 1 (the user message), skipping the already-drained note at seq 0.
  const fresh = await connectBridge();
  assert.equal(fresh.w.lastBseq, 3);
  assert.equal(fresh.w.cursor, 1);
});
