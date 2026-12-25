// The layout of a session's s2 records. The bridge writes it and the clients and Cloud Worker read it.
//
// Every record the bridge appends to `events` carries headers:
//   k  kind: "ev" (one agent stream line, normalized), "part" (a slice of an "ev" too big for one record), "cmd" (a command
//      the bridge consumed, echoed so readers see input and output in the order the agent did),
//      "note" (client events the bridge adds itself: the agent exited, a provider issue) and
//      "ret" (the answer to a `call` command: the Files tab)
//   b  the bridge's sequence number (bseq) of the event: strictly increasing per session, the bridge's dedupe key. For every
//      other kind it is the last bseq written so far.
//   c  the command cursor: the first `commands` seq_num the bridge has not acked yet. A restarted bridge reads from there.
//   a  cids at or after the cursor that are already acked (commands can be acked out of order: a message waits for
//      the agent while the configure after it is done), comma separated; absent when none. A restarted bridge skips them.
//   p  for "part": "<i>/<n>" (0-based)
//   id for "cmd" and "ret": the command id (cid)
// Bodies are UTF-8 JSON. "ev" and "note" bodies are a JSON array of ClientEventBody (one agent line can give several events, or
// none: then nothing is written for it). "cmd" bodies are the command as the Worker appended it; "ret" bodies are
// {id, ok, result} or {id, ok: false, error}. Records written by s2 itself (fence, trim) are command records; readers skip them.

import { notifyKind, type NotifyKind, type PrRef } from "./autonomy.ts";
import { questionResponse } from "./questions.ts";
import type { ClientEvent, ForwardedFrom } from "./events.ts";

export type AppendRecord = { headers?: [string, string][]; body?: string; timestamp?: number };
export type SequencedRecord = AppendRecord & { seq_num: number; timestamp: number };

/** An s2 control record (fence or trim) is one header with an empty name. */
export const isCommandRecord = (record: AppendRecord) => record.headers?.length === 1 && record.headers[0]![0] === "";

/** s2's limits: a record and a batch are at most 1 MiB metered, a batch at most 1000 records (https://s2.dev/docs/platform/limits). */
export const MAX_BATCH_BYTES = 1024 * 1024;
export const MAX_BATCH_RECORDS = 1000;
/** We split anything bigger than this into parts, leaving room for headers. */
export const PART_BYTES = 256 * 1024;
/** Events past this are cut, with `truncated` set: a transcript is not a file store. */
export const MAX_EVENT_BYTES = 8 * 1024 * 1024;
/** At most this many acked-ahead cids ride on a record (`a`); older ones fall back to the bridge's own dedupe journal. */
export const MAX_ACKED_AHEAD = 200;

let utf8: TextEncoder | undefined;
export const byteLength = (s: string) => (utf8 ??= new TextEncoder()).encode(s).length;

/** s2's metered size: 8 + 2 per header + header names and values + body (https://s2.dev/docs/platform/limits#records). */
export function meteredBytes(r: AppendRecord) {
  let n = 8 + byteLength(r.body ?? "");
  for (const [k, v] of r.headers ?? []) n += 2 + byteLength(k) + byteLength(v);
  return n;
}

export type BridgeEvent = { bseq: number; body: string };

/** Where the bridge's command consumption stands: written on every record. */
export type Cursor = { cursor: number; ackedAhead: string[] };

const cursorHeaders = (c: Cursor): [string, string][] => [["c", String(c.cursor)], ...(c.ackedAhead.length ? ([["a", c.ackedAhead.join(",")]] as [string, string][]) : [])];

/** Splits a string into pieces of at most `max` UTF-8 bytes without cutting a code point. */
export function splitUtf8(s: string, max: number): string[] {
  const out: string[] = [];
  let start = 0;
  while (start < s.length) {
    let end = Math.min(s.length, start + max); // max chars is an upper bound for max bytes
    while (byteLength(s.slice(start, end)) > max) end = start + Math.floor((end - start) * 0.75);
    // never split a surrogate pair
    const code = s.charCodeAt(end - 1);
    if (end < s.length && code >= 0xd800 && code <= 0xdbff) end--;
    out.push(s.slice(start, end));
    start = end;
  }
  return out.length ? out : [""];
}

/** One event as records: a single "ev" record, or "part" records when it is bigger than PART_BYTES. */
export function encodeEvent(ev: BridgeEvent, cursor: Cursor): AppendRecord[] {
  let body = ev.body;
  if (byteLength(body) > MAX_EVENT_BYTES) {
    body = JSON.stringify({ truncated: true, bytes: byteLength(body), head: splitUtf8(body, 64 * 1024)[0] });
  }
  const base: [string, string][] = [["b", String(ev.bseq)], ...cursorHeaders(cursor)];
  if (byteLength(body) <= PART_BYTES) return [{ headers: [["k", "ev"], ...base], body }];
  const parts = splitUtf8(body, PART_BYTES);
  return parts.map((p, i) => ({ headers: [["k", "part"], ...base, ["p", `${i}/${parts.length}`]], body: p }));
}

export type Command = { seq: number; cid: string; body: string; by?: string };

/** The echo of a consumed command ("cmd"), or the answer to a call ("ret", body given). */
export function encodeCommandEcho(cmd: Command, lastBseq: number, cursor: Cursor, ret?: string): AppendRecord {
  const headers: [string, string][] = [["k", ret === undefined ? "cmd" : "ret"], ["b", String(lastBseq)], ...cursorHeaders(cursor), ["id", cmd.cid]];
  if (cmd.by && ret === undefined) headers.push(["by", cmd.by]);
  return { headers, body: ret ?? cmd.body };
}

/** Client events the bridge adds itself, outside the agent's numbered lines. */
export const encodeNote = (body: string, lastBseq: number, cursor: Cursor): AppendRecord => ({ headers: [["k", "note"], ["b", String(lastBseq)], ...cursorHeaders(cursor)], body });

/** Packs records into batches within s2's batch limits, preserving order. */
export function packBatches(records: AppendRecord[]): AppendRecord[][] {
  const batches: AppendRecord[][] = [];
  let cur: AppendRecord[] = [];
  let bytes = 0;
  for (const r of records) {
    const n = meteredBytes(r);
    if (n > MAX_BATCH_BYTES) throw new Error(`record of ${n} metered bytes exceeds s2's 1 MiB`);
    if (cur.length && (cur.length >= MAX_BATCH_RECORDS || bytes + n > MAX_BATCH_BYTES)) {
      batches.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(r);
    bytes += n;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

export const header = (r: { headers?: [string, string][] }, name: string) => r.headers?.find(([k]) => k === name)?.[1];

/** What the bridge needs after a restart, from the stream's last data record. */
export type Resume = { lastBseq: number } & Cursor;

/** Reads one record's resume point. A trailing incomplete event (crash between its parts) does not count as written. */
export function resumeFrom(r: SequencedRecord): Resume | null {
  if (isCommandRecord(r)) return null;
  const b = Number(header(r, "b") ?? NaN);
  const c = Number(header(r, "c") ?? NaN);
  if (!Number.isFinite(b) || !Number.isFinite(c)) return null;
  const ackedAhead = (header(r, "a") ?? "").split(",").filter(Boolean);
  if (header(r, "k") === "part") {
    const [i, n] = (header(r, "p") ?? "0/1").split("/").map(Number);
    if (i < n - 1) return { lastBseq: b - 1, cursor: c, ackedAhead };
  }
  return { lastBseq: b, cursor: c, ackedAhead };
}

export type SessionItem =
  | { kind: "event"; seq: number; bseq: number; body: string; timestamp: number }
  | { kind: "command"; seq: number; cid: string; by?: string; body: string; timestamp: number }
  /** Events outside the agent's numbered lines. */
  | { kind: "note"; seq: number; body: string; timestamp: number }
  | { kind: "ret"; seq: number; cid: string; body: string; timestamp: number };

/** Each s2 record reserves this many transcript sequence numbers. */
export const SEQ_PER_RECORD = 1000;

type CommandBody = {
  t?: unknown;
  id?: unknown;
  text?: unknown;
  by?: { id?: unknown; name?: unknown };
  from?: { id?: unknown; title?: unknown };
  forwarded?: { by?: { id?: unknown; title?: unknown }; text?: unknown; note?: unknown };
} | null;

/**
 * A forwarded message's frame (crew.ts dork_forward): `text` is what the worker's agent reads (the owner's words in their envelope,
 * then the dork's note); `forwarded.text` is the owner's words alone, which the chat shows. Undefined for any other message.
 */
function forwardedOf(frame: NonNullable<CommandBody>): { text: string; forwarded: ForwardedFrom } | undefined {
  const f = frame.forwarded;
  if (!f || typeof f.text !== "string" || !f.by || typeof f.by.id !== "string") return undefined;
  const note = typeof f.note === "string" && f.note.trim() ? f.note.trim() : undefined;
  return { text: f.text, forwarded: { by: { id: f.by.id, title: typeof f.by.title === "string" ? f.by.title : "" }, ...(note ? { note } : {}) } };
}

/**
 * A `user_message` command as its transcript row: a person's (`by`), a nerd's to its worker (`from`, docs/crew.md), or the owner's
 * words a nerd forwarded to its worker (`forwarded`).
 */
function messageEcho(frame: CommandBody, seq: number, dorkId: string, ts: number): ClientEvent[] {
  if (frame?.t !== "user_message" || typeof frame.text !== "string") return [];
  const fwd = forwardedOf(frame);
  const cidOf = typeof frame.id === "string" ? frame.id : undefined;
  if (fwd) return [{ type: "user_message", text: fwd.text, forwarded: fwd.forwarded, ...(cidOf ? { cid: cidOf } : {}), seq, dorkId, ts }];
  const by = frame.by && typeof frame.by.id === "string" ? { id: frame.by.id, name: typeof frame.by.name === "string" ? frame.by.name : "" } : undefined;
  const from = frame.from && typeof frame.from.id === "string" ? { id: frame.from.id, title: typeof frame.from.title === "string" ? frame.from.title : "" } : undefined;
  const cid = typeof frame.id === "string" ? frame.id : undefined;
  return [{ type: "user_message", text: frame.text, ...(by ? { by } : {}), ...(from ? { from } : {}), ...(cid ? { cid } : {}), seq, dorkId, ts }];
}

const NOTIFY_KINDS = new Set<string>(notifyKind.options);
const ENVELOPE_OPEN = /^<dorks-event\b[^>]*>\s*/i;
const ENVELOPE_CLOSE = /\s*<\/dorks-event>\s*$/i;
const GITHUB_FOOTER = /\n\nText quoted from GitHub above[\s\S]*$/;

function stripNotifyEnvelope(text: string): string {
  return text.replace(ENVELOPE_OPEN, "").replace(ENVELOPE_CLOSE, "").trim();
}

function previewDigest(text: string): string {
  const inner = stripNotifyEnvelope(text);
  const quotes: string[] = [];
  let current: string[] = [];
  for (const line of inner.split("\n")) {
    const m = /^\s*>\s?(.*)$/.exec(line);
    if (m) current.push(m[1]!);
    else if (current.length) {
      quotes.push(current.join("\n").trim());
      current = [];
    }
  }
  if (current.length) quotes.push(current.join("\n").trim());
  return quotes.length ? quotes.join("\n\n") : inner;
}

function parsePrRefs(raw: unknown): PrRef[] {
  if (!Array.isArray(raw)) return [];
  const out: PrRef[] = [];
  for (const entry of raw) {
    if (entry && typeof entry === "object" && typeof (entry as { repo?: unknown }).repo === "string" && typeof (entry as { number?: unknown }).number === "number") {
      out.push({ repo: (entry as { repo: string }).repo, number: (entry as { number: number }).number });
    }
  }
  return out;
}

/**
 * A `notify` command the agent consumed: GitHub PR/ship updates, merge or approval card decisions, and preview comments.
 * Crew reports, standing jobs and questions emit their own cards, so only these wake-ups project here.
 */
function notifyEcho(frame: { t?: unknown; text?: unknown; kinds?: unknown; prs?: unknown } | null, by: string | undefined, seq: number, dorkId: string, ts: number): ClientEvent[] {
  if (frame?.t !== "notify" || typeof frame.text !== "string") return [];
  if (by === "github") {
    const kinds = Array.isArray(frame.kinds) ? frame.kinds.filter((k): k is NotifyKind => typeof k === "string" && NOTIFY_KINDS.has(k)) : [];
    const prs = parsePrRefs(frame.prs);
    const text = stripNotifyEnvelope(frame.text).replace(GITHUB_FOOTER, "").trim();
    return [{ type: "notify", kinds, prs, text, seq, dorkId, ts }];
  }
  if (by === "merge") {
    return [{ type: "notify", kinds: [], prs: parsePrRefs(frame.prs), text: stripNotifyEnvelope(frame.text), source: "merge", seq, dorkId, ts }];
  }
  if (by === "comments") {
    return [{ type: "notify", kinds: [], prs: [], text: previewDigest(frame.text), source: "preview", seq, dorkId, ts }];
  }
  if (by === "approval") {
    return [{ type: "notify", kinds: [], prs: [], text: stripNotifyEnvelope(frame.text), source: "approval", seq, dorkId, ts }];
  }
  return [];
}

/** Project a stream item into the same transcript rows for paged and live reads. */
export function transcriptEvents(dorkId: string, item: SessionItem): ClientEvent[] {
  if (item.kind === "ret" || (item.kind === "command" && item.by === "worker")) return [];
  let value: unknown;
  try {
    value = JSON.parse(item.body);
  } catch {
    return [];
  }
  const seq = item.seq * SEQ_PER_RECORD;
  const ts = item.timestamp;
  if (item.kind === "command") {
    const frame = value as { t?: unknown; text?: unknown; kinds?: unknown; prs?: unknown; response?: unknown; by?: { id?: unknown; name?: unknown }; from?: { id?: unknown; title?: unknown } } | null;
    if (frame?.t === "notify" && item.by === "question") {
      const response = questionResponse.safeParse(frame.response);
      return response.success ? [{ ...response.data, type: "question_responded", seq, dorkId, ts }] : [];
    }
    if (frame?.t === "notify") return notifyEcho(frame, item.by, seq, dorkId, ts);
    // A person's message is the command echo. Other commands do not produce transcript rows.
    return messageEcho(frame, seq, dorkId, ts);
  }
  return (Array.isArray(value) ? value : [value])
    .slice(0, SEQ_PER_RECORD)
    .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === "object" && typeof entry.type === "string")
    .map((entry, index) => ({ ...entry, seq: seq + index, dorkId, ts }) as ClientEvent);
}

/** A checkpoint from which a new reader can follow a session's events. */
export type SessionCursor = { seq: number; bseq: number };

/**
 * Turns records (in stream order, possibly re-read after a reconnect) into whole events and command echoes, exactly once each:
 * records at or below the last seq_num seen are ignored, events at or below the last bseq are ignored (a bridge that resent
 * after a crash), parts are joined, and a part sequence restarted from 0 (the bridge crashed mid-event) replaces the partial one.
 */
export class Assembler {
  private seq: number;
  private bseq: number;
  private parts: { bseq: number; got: string[]; seq: number } | null = null;

  constructor({ seq = -1, bseq = 0 }: Partial<SessionCursor> = {}) {
    this.seq = seq;
    this.bseq = bseq;
  }

  /** The current reader can keep its partial event when its connection drops. */
  get lastSeq() {
    return this.seq;
  }

  /** A new reader must start before an event whose parts are still arriving. */
  get resume(): SessionCursor {
    return { seq: this.parts ? this.parts.seq - 1 : this.seq, bseq: this.bseq };
  }

  push(r: SequencedRecord): SessionItem[] {
    if (r.seq_num <= this.seq) return [];
    this.seq = r.seq_num;
    if (isCommandRecord(r)) return [];
    const k = header(r, "k");
    const b = Number(header(r, "b") ?? NaN);
    if (k === "cmd") {
      return [{ kind: "command", seq: r.seq_num, cid: header(r, "id") ?? "", by: header(r, "by"), body: r.body ?? "", timestamp: r.timestamp }];
    }
    if (k === "note") return [{ kind: "note", seq: r.seq_num, body: r.body ?? "", timestamp: r.timestamp }];
    if (k === "ret") return [{ kind: "ret", seq: r.seq_num, cid: header(r, "id") ?? "", body: r.body ?? "", timestamp: r.timestamp }];
    if (!Number.isFinite(b) || b <= this.bseq) return [];
    if (k === "ev") {
      this.parts = null;
      return [this.event(r, b, r.body ?? "")];
    }
    return k === "part" ? this.part(r, b) : [];
  }

  private event(r: SequencedRecord, bseq: number, body: string): SessionItem {
    this.bseq = bseq;
    return { kind: "event", seq: r.seq_num, bseq, body, timestamp: r.timestamp };
  }

  private part(r: SequencedRecord, b: number): SessionItem[] {
    const [i, n] = (header(r, "p") ?? "").split("/").map(Number);
    if (i === 0 || !this.parts || this.parts.bseq !== b) this.parts = i === 0 ? { bseq: b, got: [], seq: r.seq_num } : null;
    if (!this.parts || this.parts.got.length !== i) return []; // a gap: wait for the resend from part 0
    this.parts.got.push(r.body ?? "");
    if (this.parts.got.length < n) return [];
    const body = this.parts.got.join("");
    this.parts = null;
    return [this.event(r, b, body)];
  }
}
