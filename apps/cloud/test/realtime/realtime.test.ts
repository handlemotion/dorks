// node --test test/realtime/: the realtime layer against an in-memory s2 (test/realtime/fake-s2.ts). Seconds, no network.
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { BridgeWriter, FencedError } from "../../src/realtime/bridge.ts";
import { Realtime } from "../../src/realtime/index.ts";
import { NameError, orgLiveStreams, sessionStreams, tokenId } from "../../src/realtime/names.ts";
import { Assembler, encodeEvent, packBatches, PART_BYTES, splitUtf8, byteLength } from "../../src/realtime/records.ts";
import { SessionReader } from "../../src/realtime/reader.ts";
import { S2, S2Error } from "../../src/realtime/s2.ts";
import { ACCOUNT_URL, BASIN_URL, FakeS2, ROOT } from "./fake-s2.ts";

const BASIN = "test-basin";
const C0 = { cursor: 0, ackedAhead: [] as string[] };
const ORG_A = "orgA";
const ORG_B = "orgB";

function setup(opts: { kek?: string; cipher?: boolean } = {}) {
  const fake = new FakeS2();
  if (opts.cipher) fake.ciphers.add(BASIN);
  const s2 = new S2({ token: ROOT, basin: BASIN, accountUrl: ACCOUNT_URL, basinUrl: BASIN_URL, fetch: fake.fetch });
  const rt = new Realtime(s2, { age: 86_400 }, opts.kek ?? null);
  return { fake, s2, rt };
}

async function bridge(rt: Realtime, s2: S2, org: string, session: string) {
  const g = await rt.bridgeConnect(org, session);
  const w = await BridgeWriter.open({ s2: s2.withToken(g.token).withKey(g.encryptionKey ?? undefined), streams: g.streams, fence: g.fence, sleep: async () => {} });
  return { g, w };
}

const events = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ bseq: from + i, body: JSON.stringify({ n: from + i }) }));

async function collect(reader: SessionReader, n: number, onItem?: (i: number) => void) {
  const ac = new AbortController();
  const out = [];
  for await (const item of reader.items(ac.signal)) {
    out.push(item);
    onItem?.(out.length);
    if (out.length >= n) break;
  }
  ac.abort();
  return out;
}

test("names: ids cannot escape their org or session", () => {
  assert.throws(() => sessionStreams("org/../b", "s"), NameError);
  assert.throws(() => sessionStreams("a", "s/x"), NameError);
  assert.throws(() => sessionStreams("", "s"), NameError);
  const a = sessionStreams("abc", "s1");
  const b = sessionStreams("abcd", "s1");
  assert.ok(!b.events.startsWith(a.prefix), "org abc's prefix does not cover org abcd");
  assert.ok(!sessionStreams("abc", "s10").events.startsWith(a.prefix), "session s1's prefix does not cover s10");
  assert.ok(tokenId("a".repeat(32), "b".repeat(36), "r").length <= 96);
  assert.throws(() => tokenId("a".repeat(64), "b".repeat(64), "r"), NameError);
});

test("records: utf-8 splitting, parts, batches and reassembly", () => {
  const s = "é😀x".repeat(100_000);
  const pieces = splitUtf8(s, 1000);
  assert.equal(pieces.join(""), s);
  assert.ok(pieces.every((p) => byteLength(p) <= 1000));
  const big = JSON.stringify({ out: "y".repeat(PART_BYTES * 3) });
  const recs = encodeEvent({ bseq: 7, body: big }, C0);
  assert.equal(recs.length, 4);
  const batches = packBatches([...recs, ...encodeEvent({ bseq: 8, body: "{}" }, C0)]);
  assert.ok(batches.length >= 1 && batches.flat().length === 5);
  const asm = new Assembler();
  const items = batches.flat().flatMap((r, i) => asm.push({ ...r, headers: r.headers, body: r.body, seq_num: i, timestamp: 0 }));
  assert.deepEqual(
    items.map((i) => i.kind === "event" && i.bseq),
    [7, 8],
  );
  assert.equal(items[0].body, big);
});

test("a client reads every event once across dropped connections", async () => {
  const { s2, rt } = setup();
  const { w } = await bridge(rt, s2, ORG_A, "s1");
  const reader = new SessionReader({ grant: () => rt.readToken(ORG_A, "s1"), fetch: s2.cfg.fetch });
  const reading = collect(reader, 100, (n) => n % 17 === 0 && reader.dropConnection());
  for (let i = 1; i <= 100; i += 10) await w.append(events(i, i + 9));
  const items = await reading;
  assert.deepEqual(
    items.map((i) => i.kind === "event" && i.bseq),
    events(1, 100).map((e) => e.bseq),
  );
  assert.ok(reader.stats.connections > 1, "it reconnected");
});

test("a lost acknowledgement is retried without a duplicate", async () => {
  const { fake, s2, rt } = setup();
  const { g, w } = await bridge(rt, s2, ORG_A, "s1");
  await w.append(events(1, 3));
  fake.loseNextAck.add(g.streams.events);
  await w.append(events(4, 6));
  assert.equal(w.stats.dedupedRetries, 1);
  const { records } = await s2.read(g.streams.events, { seqNum: 0 });
  const bseqs = records.filter((r) => r.headers?.[0][0] === "k").map((r) => r.headers![1][1]);
  assert.deepEqual(bseqs, ["1", "2", "3", "4", "5", "6"]);
});

test("a restarted bridge resumes after its last event and fences out the old one", async () => {
  const { s2, rt } = setup();
  const old = await bridge(rt, s2, ORG_A, "s1");
  await old.w.append(events(1, 5));
  const next = await bridge(rt, s2, ORG_A, "s1");
  assert.equal(next.w.lastBseq, 5);
  await assert.rejects(old.w.append(events(6, 6)), FencedError);
  await next.w.append(events(1, 8)); // the bridge resends everything it has; 1..5 are dropped
  const { records } = await s2.read(next.g.streams.events, { seqNum: 0 });
  const asm = new Assembler();
  const items = records.flatMap((r) => asm.push(r));
  assert.deepEqual(
    items.map((i) => i.kind === "event" && i.bseq),
    [1, 2, 3, 4, 5, 6, 7, 8],
  );
});

test("a crash in the middle of a large event: the event is resent whole and read once", async () => {
  const { s2, rt } = setup();
  const { g, w } = await bridge(rt, s2, ORG_A, "s1");
  const big = { bseq: 1, body: "z".repeat(PART_BYTES * 2 + 10) };
  const parts = encodeEvent(big, C0);
  await s2.withToken(g.token).append(g.streams.events, parts.slice(0, 2), { fencingToken: g.fence }); // then "crash"
  const again = await bridge(rt, s2, ORG_A, "s1");
  assert.equal(again.w.lastBseq, 0, "an incomplete event does not count");
  await again.w.append([big, { bseq: 2, body: "{}" }]);
  void w;
  const { records } = await s2.read(g.streams.events, { seqNum: 0 });
  const asm = new Assembler();
  const items = records.flatMap((r) => asm.push(r));
  assert.deepEqual(
    items.map((i) => i.kind === "event" && [i.bseq, i.body.length]),
    [
      [1, big.body.length],
      [2, 2],
    ],
  );
});

test("commands: at least once (an unacked one is redelivered after a crash), deduped by cid, echoed in order", async () => {
  const { s2, rt } = setup();
  const one = await bridge(rt, s2, ORG_A, "s1");
  await rt.sendCommand(ORG_A, "s1", { cid: "cmd-0001", body: '{"t":"message","text":"hi"}', by: "u1" });
  await rt.sendCommand(ORG_A, "s1", { cid: "cmd-0001", body: '{"t":"message","text":"hi"}', by: "u1" }); // a retried POST
  await rt.sendCommand(ORG_A, "s1", { cid: "cmd-0002", body: '{"t":"interrupt"}', by: "u2" });
  const ac = new AbortController();
  const got: string[] = [];
  for await (const c of one.w.commands(ac.signal)) {
    got.push(c.cid);
    if (got.length === 2) break; // crash: the second was delivered but never acked
    await one.w.ack(c);
    await one.w.append(events(got.length, got.length));
  }
  const two = await bridge(rt, s2, ORG_A, "s1");
  for await (const c of two.w.commands(ac.signal)) {
    got.push(c.cid); // cmd-0002 again
    await two.w.ack(c);
    break;
  }
  await rt.sendCommand(ORG_A, "s1", { cid: "cmd-0002", body: '{"t":"interrupt"}', by: "u2" }); // late duplicate
  await rt.sendCommand(ORG_A, "s1", { cid: "cmd-0003", body: '{"t":"message"}', by: "u1" });
  for await (const c of two.w.commands(ac.signal)) {
    got.push(c.cid);
    await two.w.ack(c);
    break;
  }
  ac.abort();
  await two.w.flush();
  assert.deepEqual(got, ["cmd-0001", "cmd-0002", "cmd-0002", "cmd-0003"]);
  // Out-of-order acks: 0005 is acked while 0004 still waits; after a crash only 0004 comes back.
  const three = await bridge(rt, s2, ORG_A, "s1");
  await rt.sendCommand(ORG_A, "s1", { cid: "cmd-0004", body: "{}", by: "u1" });
  await rt.sendCommand(ORG_A, "s1", { cid: "cmd-0005", body: "{}", by: "u1" });
  const ac3 = new AbortController();
  const it = three.w.commands(ac3.signal);
  const c4 = (await it.next()).value!;
  const c5 = (await it.next()).value!;
  assert.deepEqual([c4.cid, c5.cid], ["cmd-0004", "cmd-0005"]);
  await three.w.ack(c5);
  ac3.abort();
  const four = await bridge(rt, s2, ORG_A, "s1");
  const ac4 = new AbortController();
  const again: string[] = [];
  for await (const c of four.w.commands(ac4.signal)) {
    again.push(c.cid);
    await four.w.ack(c);
    break;
  }
  await rt.sendCommand(ORG_A, "s1", { cid: "cmd-0006", body: "{}", by: "u1" });
  for await (const c of four.w.commands(ac4.signal)) {
    again.push(c.cid);
    break;
  }
  ac4.abort();
  assert.deepEqual(again, ["cmd-0004", "cmd-0006"]);
  const { records } = await s2.read(two.g.streams.events, { seqNum: 0 });
  const asm = new Assembler();
  const order = records.flatMap((r) => asm.push(r)).map((i) => (i.kind === "command" ? i.cid : i.kind === "event" ? `ev${i.bseq}` : i.kind));
  assert.deepEqual(order, ["cmd-0001", "ev1", "cmd-0002", "cmd-0003", "cmd-0005", "cmd-0004"]); // echoes in ack order
});

test("tokens: another org's stream, appends with a read token, and expired tokens are refused", async () => {
  const { fake, s2, rt } = setup();
  await rt.openSession(ORG_A, "s1");
  await rt.openSession(ORG_B, "s1");
  const a = await rt.readToken(ORG_A, "s1");
  const asA = s2.withToken(a.token);
  await asA.read(sessionStreams(ORG_A, "s1").events, { seqNum: 0 });
  await assert.rejects(asA.read(sessionStreams(ORG_B, "s1").events, { seqNum: 0 }), (e: S2Error) => e.status === 403);
  await assert.rejects(asA.read(sessionStreams(ORG_A, "s1").commands, { seqNum: 0 }), (e: S2Error) => e.status === 403);
  await assert.rejects(asA.append(sessionStreams(ORG_A, "s1").events, [{ body: "x" }]), (e: S2Error) => e.status === 403);
  const bridgeA = await rt.bridgeToken(ORG_A, "s1");
  await assert.rejects(s2.withToken(bridgeA.token).append(sessionStreams(ORG_B, "s1").events, [{ body: "x" }]), (e: S2Error) => e.status === 403);
  await assert.rejects(s2.withToken(bridgeA.token).fence(sessionStreams(ORG_A, "s1").events, "mine"), (e: S2Error) => e.status === 403);
  const short = await rt.readToken(ORG_A, "s1", 50);
  fake.now = () => Date.now() + 1000;
  await assert.rejects(s2.withToken(short.token).read(sessionStreams(ORG_A, "s1").events, { seqNum: 0 }), (e: S2Error) => e.status === 401);
});

test("encrypted basin: per-session keys from the KEK, required on reads", async () => {
  const { s2, rt } = setup({ kek: "kek-for-tests", cipher: true });
  const { g, w } = await bridge(rt, s2, ORG_A, "s1");
  assert.ok(g.encryptionKey && atob(g.encryptionKey).length === 32);
  await w.append(events(1, 2));
  const grant = await rt.readToken(ORG_A, "s1");
  assert.equal(grant.encryptionKey, g.encryptionKey);
  const other = await rt.keyFor(ORG_A, "s2");
  assert.notEqual(other, g.encryptionKey);
  await assert.rejects(s2.withToken(grant.token).read(g.streams.events, { seqNum: 0 }), (e: S2Error) => e.status === 400 && e.code === "bad_header");
  const reader = new SessionReader({ grant: () => rt.readToken(ORG_A, "s1"), fetch: s2.cfg.fetch });
  assert.equal((await collect(reader, 2)).length, 2);
});

test("cleanup: deleting a session or an org removes its streams and tokens only", async () => {
  const { s2, rt } = setup();
  await rt.openSession(ORG_A, "s1");
  await rt.openSession(ORG_A, "s2");
  await rt.openSession(ORG_B, "s1");
  await rt.readToken(ORG_A, "s1");
  await rt.readToken(ORG_B, "s1");
  assert.deepEqual(await rt.deleteSession(ORG_A, "s1"), { revoked: 1, streams: 2 });
  assert.deepEqual((await s2.listStreams("orgs/")).sort(), [...Object.values(sessionStreams(ORG_A, "s2")).slice(1), ...Object.values(sessionStreams(ORG_B, "s1")).slice(1)].sort());
  assert.deepEqual(await rt.deleteOrg(ORG_A), { revoked: 0, streams: 2 });
  assert.equal((await s2.listStreams("orgs/")).length, 2);
  assert.equal((await s2.listTokens("rt/")).length, 1);
});

test("org live streams: members read feed and presence with one read-only token; other orgs cannot", async () => {
  const { s2, rt } = setup({ kek: "kek", cipher: true });
  const grant = await rt.liveToken(ORG_A);
  await rt.publishFeed(ORG_A, { t: "dork", dorkId: "d1" });
  await rt.publishPresence(ORG_A, "u1", { sessionId: "s1" });
  const asA = s2.withToken(grant.token).withKey(grant.encryptionKey!);
  assert.equal((await asA.read(grant.streams.feed, { seqNum: 0 })).records[0].body, '{"t":"dork","dorkId":"d1"}');
  assert.equal(JSON.parse((await asA.read(grant.streams.presence, { seqNum: 0 })).records[0].body!).by, "u1");
  await assert.rejects(asA.append(grant.streams.feed, [{ body: "x" }]), (e: S2Error) => e.status === 403);
  await rt.liveToken(ORG_B);
  await assert.rejects(asA.read(orgLiveStreams(ORG_B).feed, { seqNum: 0 }), (e: S2Error) => e.status === 403);
  await assert.rejects(asA.read(sessionStreams(ORG_A, "s1").events, { seqNum: 0 }), (e: S2Error) => e.status === 403);
  const reader = new SessionReader({
    raw: true,
    fromTimestamp: Date.now() - 60_000,
    grant: async () => {
      const g = await rt.liveToken(ORG_A);
      return { token: g.token, expiresAt: g.expiresAt, url: g.urls.presence, encryptionKey: g.encryptionKey };
    },
    fetch: s2.cfg.fetch,
  });
  const [item] = await collect(reader, 1);
  assert.equal(item.kind, "record");
  assert.deepEqual(await rt.deleteOrg(ORG_A), { revoked: 2, streams: 2 });
});

test("a Free workspace's live token reads its feed but cannot read presence", async () => {
  const { s2, rt } = setup();
  const grant = await rt.liveToken(ORG_A, undefined, false);
  const client = s2.withToken(grant.token);
  await client.read(grant.streams.feed, { seqNum: 0 });
  await assert.rejects(client.read(grant.streams.presence, { seqNum: 0 }), (e: S2Error) => e.status === 403);
});

test("a reader reconnects with a fresh grant at least every maxConnectionMs", async () => {
  const { s2, rt } = setup();
  const { w } = await bridge(rt, s2, ORG_A, "s1");
  const reader = new SessionReader({ grant: () => rt.readToken(ORG_A, "s1"), fetch: s2.cfg.fetch, maxConnectionMs: 1000 });
  const reading = collect(reader, 3);
  await w.append(events(1, 1));
  await new Promise((r) => setTimeout(r, 2300));
  await w.append(events(2, 3));
  const items = await reading;
  assert.deepEqual(
    items.map((i) => i.kind === "event" && i.bseq),
    [1, 2, 3],
  );
  assert.ok(reader.stats.grants >= 3 && reader.stats.connections >= 3, JSON.stringify(reader.stats));
});
