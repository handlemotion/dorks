import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { eventsOf, messageOf, SEQ_PER_RECORD } from "../../src/runtime/events.ts";

test("a record's events are numbered seq_num * 1000 + index, with the record's timestamp (the app's live read does the same)", () => {
  const rows = eventsOf(
    "d",
    4,
    77,
    JSON.stringify([
      { type: "assistant_delta", messageId: "m", text: "a" },
      { type: "turn_complete", outcome: "done" },
    ]),
  );
  assert.deepEqual(
    rows.map((e) => [e.seq, e.type, e.dorkId, e.ts]),
    [
      [4 * SEQ_PER_RECORD, "assistant_delta", "d", 77],
      [4 * SEQ_PER_RECORD + 1, "turn_complete", "d", 77],
    ],
  );
  assert.deepEqual(
    eventsOf("d", 1, 0, JSON.stringify({ type: "error", message: "x" })).map((e) => e.type),
    ["error"],
  );
  assert.deepEqual(eventsOf("d", 1, 0, "nope"), []);
});

test("a person's message is its command echo; other commands are not transcript events", () => {
  assert.deepEqual(messageOf(JSON.stringify({ t: "user_message", id: "c", text: "hi", by: { id: "u", name: "Ada" } })), { type: "user_message", text: "hi", by: { id: "u", name: "Ada" } });
  assert.deepEqual(messageOf(JSON.stringify({ t: "user_message", id: "c", text: "first" })), { type: "user_message", text: "first" });
  assert.equal(messageOf(JSON.stringify({ t: "notify", id: "c", text: "x" })), null);
  assert.equal(messageOf("{"), null);
});

test("pages read back the whole transcript once, newest first, across sparse windows and multi-part events", async () => {
  const { FakeS2, ROOT, ACCOUNT_URL, BASIN_URL } = await import("../realtime/fake-s2.ts");
  const { encodeEvent, encodeCommandEcho } = await import("../../src/realtime/records.ts");
  const { sessionStreams } = await import("../../src/realtime/names.ts");
  const { listEvents } = await import("../../src/runtime/events.ts");
  const fake = new FakeS2();
  const env = { S2_ACCESS_TOKEN: ROOT, S2_BASIN: "b", S2_ACCOUNT_URL: ACCOUNT_URL, S2_BASIN_URL: BASIN_URL } as never;
  const records: { headers?: [string, string][]; body?: string }[] = [];
  const cursor = { cursor: 0, ackedAhead: [] };
  let bseq = 0;
  const said: string[] = [];
  const say = (text: string) => {
    said.push(text);
    records.push(...encodeEvent({ bseq: ++bseq, body: JSON.stringify([{ type: "assistant_message", messageId: text, text }]) }, cursor));
  };
  for (let i = 0; i < 450; i++) say(`a${i}`);
  say(`big ${"x".repeat(600 * 1024)}`); // three parts
  for (let i = 0; i < 30; i++) say(`b${i}`);
  // A long run of records without transcript events (other commands' echoes): the newest page must look past them.
  for (let i = 0; i < 700; i++) records.push(encodeCommandEcho({ seq: i, cid: `notify-${i}`, body: JSON.stringify({ t: "notify", text: "x" }) }, bseq, cursor));
  const stream = { records: records.map((r, i) => ({ seq_num: i, timestamp: i, headers: r.headers ?? [], body: r.body ?? "" })), fence: "", config: {}, waiters: new Set(), cipher: false, keys: [] };
  fake.streams.set(`b/${sessionStreams("o", "s").events}`, stream as never);
  const realFetch = globalThis.fetch;
  globalThis.fetch = fake.fetch as typeof fetch;
  try {
    const seen: string[] = [];
    let page = await listEvents(env, "o", "s", { limit: 100 });
    for (;;) {
      seen.push(...page.events.map((e) => (e as { text: string }).text));
      if (!page.hasMore) break;
      page = await listEvents(env, "o", "s", { before: page.events.at(-1)!.seq, limit: 100 });
    }
    assert.deepEqual(seen, [...said].reverse());
    assert.deepEqual(await listEvents(env, "o", "missing", {}), { events: [], hasMore: false });
    assert.deepEqual(await listEvents(env, "o", "missing", { before: 5000 }), { events: [], hasMore: false });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a byte-capped tail read still returns the latest events and paginates from them", async () => {
  const { FakeS2, ROOT, ACCOUNT_URL, BASIN_URL } = await import("../realtime/fake-s2.ts");
  const { sessionStreams } = await import("../../src/realtime/names.ts");
  const { listEvents } = await import("../../src/runtime/events.ts");
  const fake = new FakeS2();
  const env = { S2_ACCESS_TOKEN: ROOT, S2_BASIN: "b", S2_ACCOUNT_URL: ACCOUNT_URL, S2_BASIN_URL: BASIN_URL } as never;
  const records = Array.from({ length: 100 }, (_, i) => ({
    seq_num: i,
    timestamp: i,
    headers: [
      ["k", "ev"],
      ["b", String(i + 1)],
    ],
    body: JSON.stringify([{ type: "assistant_message", messageId: String(i), text: "x".repeat(64 * 1024) }]),
  }));
  fake.streams.set(`b/${sessionStreams("o", "s").events}`, { records, fence: "", config: {}, waiters: new Set(), cipher: false, keys: [] } as never);

  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const response = await fake.fetch(input, init);
    if (!response.ok || !String(input).includes("/records?")) return response;
    const batch = (await response.json()) as { records: typeof records; tail: unknown };
    // S2 sends at most 1 MiB per unary read and can omit the tail when it stops early.
    return batch.records.length > 15 ? Response.json({ records: batch.records.slice(0, 15) }) : Response.json(batch);
  };
  const seqs = (start: number, count: number, direction: number) => Array.from({ length: count }, (_, i) => (start + i * direction) * SEQ_PER_RECORD);
  try {
    const newest = await listEvents(env, "o", "s", { limit: 40 });
    assert.deepEqual(
      newest.events.map((e) => e.seq),
      seqs(99, 40, -1),
    );
    assert.equal(newest.hasMore, true);
    const older = await listEvents(env, "o", "s", { before: newest.events.at(-1)!.seq, limit: 40 });
    assert.deepEqual(
      older.events.map((e) => e.seq),
      seqs(59, 40, -1),
    );
    const after = await listEvents(env, "o", "s", { after: 59000, limit: 40 });
    assert.deepEqual(
      after.events.map((e) => e.seq),
      seqs(60, 40, 1),
    );
    assert.equal(after.hasMore, false);

    // The REST page was taken between parts. A live reader must start before the partial record.
    records.push({
      seq_num: 100,
      timestamp: 100,
      headers: [
        ["k", "part"],
        ["b", "101"],
        ["p", "0/2"],
      ],
      body: '[{"type":"user_message","text":"first',
    });
    const partial = await listEvents(env, "o", "s", { limit: 40 });
    assert.deepEqual(
      partial.events.map((e) => e.seq),
      seqs(99, 40, -1),
    );
    assert.deepEqual(partial.resume, { seq: 99, bseq: 100 });
    records.push({
      seq_num: 101,
      timestamp: 101,
      headers: [
        ["k", "part"],
        ["b", "101"],
        ["p", "1/2"],
      ],
      body: ' message"}]',
    });
    const complete = await listEvents(env, "o", "s", { limit: 40 });
    assert.deepEqual(complete.events[0], { type: "user_message", text: "first message", seq: 101000, ts: 101, dorkId: "s" });
    assert.deepEqual(complete.resume, { seq: 101, bseq: 101 });
  } finally {
    globalThis.fetch = realFetch;
  }
});
