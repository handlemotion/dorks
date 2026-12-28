// A session's transcript over REST for cloud orgs: apps/server's GET /api/dorks/:id/events ({before, after, limit} -> {events,
// hasMore}), read from the session's s2 `events` stream, which the bridge writes (docs/org-runtime.md). The app reads the newest page
// here, older pages as it scrolls up, and follows the rest live from s2 itself (@dorks/client cloud-live.ts). Both number events
// the same way, so an event read twice is one row:
//
//   seq = <s2 seq_num of the record that completes it> * 1000 + <its index in that record's array>, ts = the record's timestamp
//
// The bridge writes each agent line's client events as one "ev" record (a JSON array; "part" records when large) and the events it
// adds itself (secure-input cards, build cards) as "note" records, also arrays. A person's message is the echo of its command (the
// bridge writes no event for it): a "cmd" record whose body is a user_message frame becomes that user_message. Other command echoes
// (notify turns, interrupts, configure) and call answers are not transcript events.
import type { ClientEvent } from "@dorks/shared";
import { realtimeFromEnv } from "../realtime/index.ts";
import { sessionStreams } from "../realtime/names.ts";
import { Assembler, header, SEQ_PER_RECORD, transcriptEvents, type SequencedRecord } from "@dorks/shared/s2Records";
import type { S2 } from "@dorks/shared/s2";
import type { RuntimeEnv } from "./env";

export const EVENTS_PAGE_DEFAULT = 100;
export const EVENTS_PAGE_MAX = 500;
const MAX_WINDOW = 5000;
const MAX_CHUNK_RECORDS = 250;
// Keep decoded page JSON small enough to stay well inside Cloudflare Workers' 128 MB isolate memory limit
// even when large diffs or tool results pack hundreds of kilobytes into each event.
export const MAX_PAGE_BYTES = 4 * 1024 * 1024;
export const EVENTS_READ_TIMEOUT_MS = 8_000;

type EventsPage = { events: ClientEvent[]; hasMore: boolean; resume?: { seq: number; bseq: number } };

type EventStream = { s2: S2; name: string; signal: AbortSignal; dorkId: string };
type SizedEvent = { event: ClientEvent; bytes: number; bseq?: number };

/** Read a bounded span sequentially, continuing from the last record if S2's byte limit splits a response. */
async function readRecords(stream: EventStream, from: number, to: number): Promise<SequencedRecord[]> {
  const records: SequencedRecord[] = [];
  for (let at = from; at < to;) {
    const count = Math.min(1000, to - at);
    const batch = await stream.s2.read(stream.name, { seqNum: at }, { count, signal: stream.signal });
    const last = batch.records.at(-1);
    if (!last) break;
    for (const record of batch.records) if (record.seq_num < to) records.push(record);
    at = last.seq_num + 1;
    if (batch.tail && at >= batch.tail.seq_num) break;
  }
  return records;
}

/** The first record may be a continuation of a multipart event whose start was outside the page. */
async function leadingParts(stream: EventStream, first: SequencedRecord | undefined) {
  if (!first || header(first, "k") !== "part") return [];
  const index = Number(header(first, "p")?.split("/")[0]);
  if (!Number.isSafeInteger(index) || index < 1) return [];
  return readRecords(stream, Math.max(0, first.seq_num - index), first.seq_num);
}

function decodeBatch(dorkId: string, asm: Assembler, records: SequencedRecord[]): SizedEvent[] {
  const events: SizedEvent[] = [];
  for (const record of records) {
    for (const item of asm.push(record)) {
      const decoded = transcriptEvents(dorkId, item);
      if (!decoded.length) continue;
      const perEventBytes = Math.ceil(item.body.length / decoded.length);
      const bseq = item.kind === "event" ? item.bseq : undefined;
      for (const event of decoded) events.push({ event, bytes: perEventBytes, bseq });
    }
  }
  return events;
}

/** Decode records in [from, to) one S2 batch at a time, keeping only the newest suffix that fits the limits. */
async function scanChunkTail(
  stream: EventStream,
  from: number,
  to: number,
  opts: {
    before: number | undefined;
    maxEvents: number;
    maxBytes: number;
    allowOversizedSingle: boolean;
    initialBatch?: SequencedRecord[];
    seenBseq: Set<number>;
  },
): Promise<{ events: SizedEvent[]; bytes: number; truncatedOlder: boolean; resume: { seq: number; bseq: number }; scanned: number }> {
  const asm = new Assembler();
  const tail: SizedEvent[] = [];
  let tailBytes = 0;
  let truncatedOlder = false;
  let scanned = 0;
  let first = true;
  let at = from;
  let pending = opts.initialBatch;

  const consume = async (records: SequencedRecord[]) => {
    if (!records.length) return;
    if (first) {
      for (const part of await leadingParts(stream, records[0])) asm.push(part);
      first = false;
    }
    for (const entry of decodeBatch(stream.dorkId, asm, records)) {
      if (opts.before !== undefined && entry.event.seq >= opts.before) continue;
      // Skip a duplicate bseq already collected from another chunk (rare bridge-crash resend).
      if (entry.bseq !== undefined && opts.seenBseq.has(entry.bseq)) continue;
      tail.push(entry);
      tailBytes += entry.bytes;
      const minKeep = opts.allowOversizedSingle ? 1 : 0;
      while (tail.length > opts.maxEvents || (tail.length > minKeep && tailBytes > opts.maxBytes)) {
        const dropped = tail.shift()!;
        tailBytes -= dropped.bytes;
        truncatedOlder = true;
      }
    }
  };

  if (pending) {
    const inRange = pending.filter((r) => r.seq_num < to);
    const last = pending.at(-1);
    pending = undefined;
    scanned += inRange.length;
    await consume(inRange);
    at = last ? last.seq_num + 1 : to;
  }

  while (at < to) {
    const count = Math.min(1000, to - at);
    const batch = await stream.s2.read(stream.name, { seqNum: at }, { count, signal: stream.signal });
    const last = batch.records.at(-1);
    if (!last) break;
    const inRange = batch.records.filter((r) => r.seq_num < to);
    scanned += inRange.length;
    await consume(inRange);
    at = last.seq_num + 1;
    if (batch.tail && at >= batch.tail.seq_num) break;
  }

  return { events: tail, bytes: tailBytes, truncatedOlder, resume: asm.resume, scanned };
}

async function afterPage(stream: EventStream, after: number, limit: number) {
  const asm = new Assembler();
  const events: ClientEvent[] = [];
  let bytes = 0;
  let hasMore = false;
  let at = Math.max(0, Math.floor(after / SEQ_PER_RECORD));
  let first = true;
  while (events.length <= limit && !hasMore) {
    const batch = await stream.s2.read(stream.name, { seqNum: at }, { count: Math.max(32, limit + 2 - events.length), signal: stream.signal });
    const last = batch.records.at(-1);
    if (!last) break;
    if (first) {
      for (const part of await leadingParts(stream, batch.records[0])) asm.push(part);
      first = false;
    }
    for (const entry of decodeBatch(stream.dorkId, asm, batch.records)) {
      if (entry.event.seq <= after) continue;
      if (events.length >= limit || (events.length > 0 && bytes + entry.bytes > MAX_PAGE_BYTES)) {
        hasMore = true;
        break;
      }
      events.push(entry.event);
      bytes += entry.bytes;
    }
    at = last.seq_num + 1;
    if (batch.tail && at >= batch.tail.seq_num) break;
  }
  return { events, hasMore };
}

async function newestPage(stream: EventStream, before: number | undefined, limit: number) {
  const firstWindow = Math.max(32, Math.ceil(limit * 1.25) + 1);
  const chunkSize = Math.min(firstWindow, MAX_CHUNK_RECORDS);
  let end: number;
  let initialBatch: SequencedRecord[] | undefined;
  let chunkStart: number;
  if (before === undefined) {
    const initial = await stream.s2.read(stream.name, { tailOffset: chunkSize }, { count: chunkSize, signal: stream.signal });
    const last = initial.records.at(-1);
    if (!last) return { events: [], hasMore: false, resume: { seq: (initial.tail?.seq_num ?? 0) - 1, bseq: 0 } };
    // A byte-capped read can stop before the tail and omit its position. Finish the requested window before picking its newest rows.
    end = initial.records.length === chunkSize ? last.seq_num + 1 : (initial.tail?.seq_num ?? (await stream.s2.checkTail(stream.name, stream.signal)).seq_num);
    chunkStart = initial.records[0]!.seq_num;
    initialBatch = initial.records;
  } else {
    end = Math.max(0, Math.floor((Math.ceil(before) - 1) / SEQ_PER_RECORD) + 1);
    chunkStart = Math.max(0, end - chunkSize);
  }

  // Descending (newest first). Kept bounded to limit + 1 events and MAX_PAGE_BYTES.
  const collected: ClientEvent[] = [];
  const seenBseq = new Set<number>();
  let collectedBytes = 0;
  let resume: { seq: number; bseq: number } | undefined;
  let truncatedOlder = false;
  let scanned = 0;
  let chunkEnd = end;

  for (;;) {
    const chunk = await scanChunkTail(stream, chunkStart, chunkEnd, {
      before,
      maxEvents: limit + 1 - collected.length,
      maxBytes: MAX_PAGE_BYTES - collectedBytes,
      allowOversizedSingle: collected.length === 0,
      initialBatch,
      seenBseq,
    });
    initialBatch = undefined;
    resume ??= chunk.resume;
    scanned += chunk.scanned;
    if (chunk.truncatedOlder) truncatedOlder = true;

    for (let i = chunk.events.length - 1; i >= 0; i--) {
      const entry = chunk.events[i]!;
      if (entry.bseq !== undefined) {
        if (seenBseq.has(entry.bseq)) continue;
        seenBseq.add(entry.bseq);
      }
      collected.push(entry.event);
      collectedBytes += entry.bytes;
    }

    if (collected.length > limit || truncatedOlder || chunkStart === 0 || scanned >= MAX_WINDOW || (collected.length > 0 && collectedBytes >= MAX_PAGE_BYTES)) {
      return {
        events: collected.slice(0, limit),
        hasMore: collected.length > limit || truncatedOlder || chunkStart > 0,
        // The cursor belongs to this page's snapshot, even if S2 has accepted more records in the meantime.
        ...(before === undefined ? { resume } : {}),
      };
    }

    chunkEnd = chunkStart;
    chunkStart = Math.max(0, chunkEnd - Math.min(MAX_CHUNK_RECORDS, MAX_WINDOW - scanned));
  }
}

/** apps/server's listEvents: after is ascending, before and the newest page are descending. */
export async function listEvents(
  env: RuntimeEnv,
  orgId: string,
  dorkId: string,
  q: { before?: number; after?: number; limit?: number },
  signal = AbortSignal.timeout(EVENTS_READ_TIMEOUT_MS),
): Promise<EventsPage> {
  const rt = realtimeFromEnv(env);
  if (!rt) return { events: [], hasMore: false };
  const stream = {
    s2: rt.s2.withKey((await rt.keyFor(orgId, dorkId)) ?? undefined),
    name: sessionStreams(orgId, dorkId).events,
    signal,
    dorkId,
  };
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? EVENTS_PAGE_DEFAULT) || EVENTS_PAGE_DEFAULT, 1), EVENTS_PAGE_MAX);
  try {
    return q.after === undefined ? await newestPage(stream, q.before, limit) : await afterPage(stream, q.after, limit);
  } catch (e) {
    if ((e as { status?: number })?.status === 404) return { events: [], hasMore: false }; // no stream yet
    throw e;
  }
}
