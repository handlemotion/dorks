import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { SEQ_PER_RECORD } from "@dorks/shared/s2Records";

test("pages read back the whole transcript once, newest first, across sparse windows and multi-part events", async () => {
  const { FakeS2, ROOT, ACCOUNT_URL, BASIN_URL } = await import("../realtime/fake-s2.ts");
  const { encodeEvent, encodeCommandEcho } = await import("@dorks/shared/s2Records");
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

test("large pages stop at MAX_PAGE_BYTES without parallel fan-out, and still return an oversized single event", async () => {
  const { FakeS2, ROOT, ACCOUNT_URL, BASIN_URL } = await import("../realtime/fake-s2.ts");
  const { sessionStreams } = await import("../../src/realtime/names.ts");
  const { listEvents, MAX_PAGE_BYTES } = await import("../../src/runtime/events.ts");
  const fake = new FakeS2();
  const env = { S2_ACCESS_TOKEN: ROOT, S2_BASIN: "b", S2_ACCOUNT_URL: ACCOUNT_URL, S2_BASIN_URL: BASIN_URL } as never;
  const big = "x".repeat(900 * 1024);
  const huge = "y".repeat(MAX_PAGE_BYTES + 256 * 1024);
  const records = [
    ...Array.from({ length: 12 }, (_, i) => ({
      seq_num: i,
      timestamp: i,
      headers: [
        ["k", "ev"],
        ["b", String(i + 1)],
      ],
      body: JSON.stringify([{ type: "assistant_message", messageId: `m${i}`, text: big }]),
    })),
    {
      seq_num: 12,
      timestamp: 12,
      headers: [
        ["k", "ev"],
        ["b", "13"],
      ],
      body: JSON.stringify([{ type: "assistant_message", messageId: "huge", text: huge }]),
    },
    ...Array.from({ length: 6 }, (_, j) => ({
      seq_num: 13 + j,
      timestamp: 13 + j,
      headers: [
        ["k", "ev"],
        ["b", String(14 + j)],
      ],
      body: JSON.stringify([{ type: "assistant_message", messageId: `n${j}`, text: big }]),
    })),
  ];
  fake.streams.set(`b/${sessionStreams("o", "s").events}`, { records, fence: "", config: {}, waiters: new Set(), cipher: false, keys: [] } as never);

  let inFlight = 0;
  let maxInFlight = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      const response = await fake.fetch(input, init);
      if (!response.ok || !String(input).includes("/records?")) return response;
      const batch = (await response.json()) as { records: typeof records; tail: unknown };
      // Simulate S2 returning at most 1 large record per unary read.
      return batch.records.length > 1 ? Response.json({ records: batch.records.slice(0, 1) }) : Response.json(batch);
    } finally {
      inFlight--;
    }
  };
  try {
    const seen: string[] = [];
    let before: number | undefined;
    let pages = 0;
    for (;;) {
      const page = await listEvents(env, "o", "s", { before, limit: 400 });
      pages++;
      assert.ok(page.events.length > 0);
      seen.push(...page.events.map((e) => (e as { messageId: string }).messageId));
      if (!page.hasMore) break;
      before = page.events.at(-1)!.seq;
    }
    assert.equal(maxInFlight, 1, "byte-capped reads must stay sequential instead of fanning out in parallel");
    assert.ok(pages > 1, "page byte cap must split large histories into multiple pages");
    const expected = [...Array.from({ length: 12 }, (_, i) => `m${i}`), "huge", ...Array.from({ length: 6 }, (_, j) => `n${j}`)].reverse();
    assert.deepEqual(seen, expected);

    const afterSeen: string[] = [];
    let after = -1;
    let afterPages = 0;
    for (;;) {
      const page = await listEvents(env, "o", "s", { after, limit: 400 });
      afterPages++;
      assert.ok(page.events.length > 0);
      afterSeen.push(...page.events.map((e) => (e as { messageId: string }).messageId));
      if (!page.hasMore) break;
      after = page.events.at(-1)!.seq;
    }
    assert.ok(afterPages > 1);
    assert.deepEqual(afterSeen, [...expected].reverse());
  } finally {
    globalThis.fetch = realFetch;
  }
  // Pages through tens of megabytes: about 5 s, the default limit, on a CI runner.
}, 30_000);
