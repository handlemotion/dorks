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
import { Assembler, header } from "../realtime/records.ts";
import type { S2, SequencedRecord } from "../realtime/s2.ts";
import type { RuntimeEnv } from "./env";

export const SEQ_PER_RECORD = 1000;
export const EVENTS_PAGE_DEFAULT = 100;
export const EVENTS_PAGE_MAX = 500;
const MAX_WINDOW = 5000;
export const EVENTS_READ_TIMEOUT_MS = 8_000;

/** One record's client events, numbered. A body that is one object (not an array) is one event. */
export function eventsOf(dorkId: string, seq: number, timestamp: number, body: string): ClientEvent[] {
  let v: unknown;
  try {
    v = JSON.parse(body);
  } catch {
    return [];
  }
  const list = (Array.isArray(v) ? v : [v]).slice(0, SEQ_PER_RECORD);
  return list
    .filter((e) => e && typeof e === "object" && typeof (e as { type?: unknown }).type === "string")
    .map((e, i) => ({ ...(e as object), seq: seq * SEQ_PER_RECORD + i, dorkId, ts: timestamp }) as ClientEvent);
}

/** The user_message a command echo stands for (packages/shared commandFrame), or null. */
export function messageOf(body: string): { type: "user_message"; text: string; by?: { id: string; name: string } } | null {
  let f: { t?: unknown; text?: unknown; by?: { id?: unknown; name?: unknown } };
  try {
    f = JSON.parse(body);
  } catch {
    return null;
  }
  if (f?.t !== "user_message" || typeof f.text !== "string") return null;
  const by = f.by && typeof f.by.id === "string" ? { id: f.by.id, name: typeof f.by.name === "string" ? f.by.name : "" } : undefined;
  return { type: "user_message", text: f.text, ...(by ? { by } : {}) };
}

type EventsPage = { events: ClientEvent[]; hasMore: boolean; resume?: { seq: number; bseq: number } };

type EventStream = { s2: S2; name: string; signal: AbortSignal; dorkId: string };

/** Read a bounded span, continuing from the last record if S2's byte limit splits a response. */
async function readRecords(stream: EventStream, from: number, to: number, parallel = true): Promise<SequencedRecord[]> {
  const records: SequencedRecord[] = [];
  for (let at = from; at < to;) {
    const count = Math.min(1000, to - at);
    const batch = await stream.s2.read(stream.name, { seqNum: at }, { count, signal: stream.signal });
    const last = batch.records.at(-1);
    if (!last) break;
    for (const record of batch.records) if (record.seq_num < to) records.push(record);
    at = last.seq_num + 1;
    if (batch.tail && at >= batch.tail.seq_num) break;
    // Large records hit S2's byte cap before its count limit. Fetch the remaining ranges concurrently,
    // keeping their original order so decoding still joins events that span a response boundary.
    const end = Math.min(to, batch.tail?.seq_num ?? to);
    if (parallel && batch.records.length < count && end - at >= 2 * batch.records.length) {
      const span = Math.ceil((end - at) / 3);
      const ranges = [];
      for (let start = at; start < end; start += span) ranges.push(readRecords(stream, start, Math.min(start + span, end), false));
      return records.concat(...(await Promise.all(ranges)));
    }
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

function decode(dorkId: string, asm: Assembler, records: SequencedRecord[]) {
  const events: ClientEvent[] = [];
  for (const record of records)
    for (const item of asm.push(record)) {
      if (item.kind === "event" || item.kind === "note") events.push(...eventsOf(dorkId, item.seq, item.timestamp, item.body));
      else if (item.kind === "command" && item.by !== "worker") {
        const message = messageOf(item.body);
        if (message) events.push({ ...message, seq: item.seq * SEQ_PER_RECORD, ts: item.timestamp, dorkId });
      }
    }
  return events;
}

async function afterPage(stream: EventStream, after: number, limit: number) {
  const asm = new Assembler();
  const events: ClientEvent[] = [];
  let at = Math.max(0, Math.floor(after / SEQ_PER_RECORD));
  let first = true;
  while (events.length <= limit) {
    const batch = await stream.s2.read(stream.name, { seqNum: at }, { count: Math.max(32, limit + 2 - events.length), signal: stream.signal });
    const last = batch.records.at(-1);
    if (!last) break;
    if (first) {
      for (const part of await leadingParts(stream, batch.records[0])) asm.push(part);
      first = false;
    }
    events.push(...decode(stream.dorkId, asm, batch.records).filter((event) => event.seq > after));
    at = last.seq_num + 1;
    if (batch.tail && at >= batch.tail.seq_num) break;
  }
  return { events: events.slice(0, limit), hasMore: events.length > limit };
}

async function newestPage(stream: EventStream, before: number | undefined, limit: number) {
  const firstWindow = Math.max(32, Math.ceil(limit * 1.25) + 1);
  let end: number;
  let records: SequencedRecord[];
  if (before === undefined) {
    const initial = await stream.s2.read(stream.name, { tailOffset: firstWindow }, { count: firstWindow, signal: stream.signal });
    const last = initial.records.at(-1);
    if (!last) return { events: [], hasMore: false, resume: { seq: (initial.tail?.seq_num ?? 0) - 1, bseq: 0 } };
    // A byte-capped read can stop before the tail and omit its position. Finish the requested window before picking its newest rows.
    end = initial.records.length === firstWindow ? last.seq_num + 1 : (initial.tail?.seq_num ?? (await stream.s2.checkTail(stream.name, stream.signal)).seq_num);
    records = initial.records.concat(await readRecords(stream, last.seq_num + 1, end));
  } else {
    end = Math.max(0, Math.floor((Math.ceil(before) - 1) / SEQ_PER_RECORD) + 1);
    records = await readRecords(stream, Math.max(0, end - firstWindow), end);
  }
  let window = firstWindow;
  for (;;) {
    const start = Math.max(0, end - window);
    const asm = new Assembler();
    for (const part of await leadingParts(stream, records[0])) asm.push(part);
    const events = decode(stream.dorkId, asm, records).filter((event) => before === undefined || event.seq < before);
    if (events.length > limit || start === 0 || window === MAX_WINDOW) {
      return {
        events: events.reverse().slice(0, limit),
        hasMore: events.length > limit || start > 0,
        // The cursor belongs to this page's snapshot, even if S2 has accepted more records in the meantime.
        ...(before === undefined ? { resume: { seq: asm.safeSeq, bseq: asm.lastBseq } } : {}),
      };
    }
    // Sparse windows may have mostly command echoes. Reuse records already fetched when extending the window.
    window = Math.min(MAX_WINDOW, window * 4);
    records = (await readRecords(stream, Math.max(0, end - window), start)).concat(records);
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
