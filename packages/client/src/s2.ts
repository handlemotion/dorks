// Read an org's streams straight from s2.dev over SSE with short-lived grants. Reconnect from the last
// record after a failure or before a grant expires. See docs/architecture.md, "Live updates for cloud orgs".
import { Assembler, isCommandRecord, type SequencedRecord, type SessionItem } from "@dorks/shared/s2Records";

type ReadBatch = { records: SequencedRecord[] };
type TranscriptItem = Exclude<SessionItem, { kind: "ret" }>;

/** A non-2xx answer from s2. */
export class S2Error extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
  /** Worth retrying with backoff (https://s2.dev/docs/api/error-codes). */
  get retryable() {
    return this.status === 408 || this.status === 429 || this.status >= 500 || this.code === "transaction_conflict";
  }
  /** The token is unknown, expired or revoked (401), or lacks the scope (403). */
  get unauthorized() {
    return this.status === 401 || (this.status === 403 && this.code === "permission_denied");
  }
}

/** A record of an org live stream (the feed), as `raw` readers yield it. */
export type RawItem = { kind: "record"; seq: number; timestamp: number; body: string };

/** What the Worker's token routes return: a read-only token for one stream, its records URL, and the stream's aegis-256 key. */
export type ReadGrant = { token: string; url: string; expiresAt: number; encryptionKey?: string | null };

export interface ReaderOptions {
  /** Asks the Worker for a (new) read token: at start, before expiry, at least every `maxConnectionMs`, after s2 refuses one. */
  grant: () => Promise<ReadGrant>;
  /** Resume after this seq_num; -1 = from the start. */
  afterSeq?: number;
  /** Skip events at or below this bridge seq (carried over from an earlier reader of the same stream). */
  afterBseq?: number;
  /** Reconnect this long before the token expires (s2 does not cut an open read at expiry). Default 30 s. */
  refreshBeforeMs?: number;
  /** Reconnect with a fresh grant at least this often (default 10 min), so the Worker re-checks membership. */
  maxConnectionMs?: number;
  /** Yield raw records (the org feed) instead of assembling session events. */
  raw?: boolean;
  /** For a first connection without `afterSeq`: start at this timestamp (ms). */
  fromTimestamp?: number;
  /** How long to wait for SSE response headers. Default 15 s. */
  connectTimeoutMs?: number;
  /** A read that hears nothing (no record, no ping) this long is opened again. Default 45 s. */
  idleMs?: number;
  /** Each time a read is open (the first, and after every reconnect). */
  onConnect?: () => void;
  fetch?: typeof fetch;
}

const authHeaders = (g: ReadGrant): Record<string, string> => ({
  authorization: `Bearer ${g.token}`,
  ...(g.encryptionKey ? { "s2-encryption-key": g.encryptionKey } : {}),
});

async function s2Error(res: Response, what: string) {
  const body = (await res.json().catch(() => ({}))) as { code?: string } | null;
  const code = body?.code ?? `http_${res.status}`;
  return new S2Error(res.status, code, `s2 ${what}: ${res.status} ${code}`);
}

/** A signal that aborts after `ms`, without `AbortSignal.timeout` (React Native's AbortController has none). */
export function timeoutSignal(ms: number): AbortSignal {
  const c = new AbortController();
  setTimeout(() => c.abort(), ms);
  return c.signal;
}

/** Wait for the next retry, or stop as soon as the reader is closed. */
export function waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** The stream's next seq_num (check-tail; the read token allows it). */
export async function checkTail(grant: ReadGrant, f: typeof fetch = fetch): Promise<number> {
  // Bounded like a read's dial: a check that never answers would keep the transcript's stream from opening at all.
  const res = await f(`${grant.url}/tail`, { headers: authHeaders(grant), signal: timeoutSignal(15_000) });
  if (!res.ok) throw await s2Error(res, "check-tail");
  return ((await res.json()) as { tail: { seq_num: number } }).tail.seq_num;
}

/**
 * s2 sends a `ping` on every open SSE read while nothing else comes: a read that hears nothing at all for this long is dead (a
 * network change, a laptop that slept, a proxy that dropped it without closing) and is opened again from the last seq_num.
 */
const IDLE_MS = 45_000;

/** Open readers, so a network change can reconnect them all at once (`reconnectAll`). */
const open = new Set<StreamReader>();

/**
 * Drops every open read so each reconnects now from where it was: call it when the network comes back or the app becomes visible
 * again, when a read may be dead without knowing it yet.
 */
export function reconnectAll() {
  for (const r of open) r.dropConnection();
}

/** Follows one stream over SSE (`items()`), resuming from the last seq_num after any disconnect. */
export class StreamReader {
  private readonly opts: ReaderOptions;
  private readonly assembler: Assembler;
  private rawSeq: number;
  private conn: AbortController | null = null;
  stats = { connections: 0, grants: 0, refused: 0 };

  constructor(opts: ReaderOptions) {
    this.opts = opts;
    this.assembler = new Assembler({ seq: opts.afterSeq, bseq: opts.afterBseq });
    this.rawSeq = opts.afterSeq ?? -1;
  }

  get lastSeq() {
    return this.opts.raw ? this.rawSeq : this.assembler.lastSeq;
  }

  get resume() {
    return this.assembler.resume;
  }

  /** Drops the current connection as a network failure would; `items()` reconnects from the last seq_num. */
  dropConnection() {
    this.conn?.abort(new Error("dropped"));
  }

  private raw(r: SequencedRecord): RawItem | null {
    if (r.seq_num <= this.rawSeq) return null;
    this.rawSeq = r.seq_num;
    if (isCommandRecord(r)) return null;
    return { kind: "record", seq: r.seq_num, timestamp: r.timestamp, body: r.body ?? "" };
  }

  async *items(signal?: AbortSignal): AsyncGenerator<TranscriptItem | RawItem> {
    const f = this.opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
    const refreshBefore = this.opts.refreshBeforeMs ?? 30_000;
    const maxConn = this.opts.maxConnectionMs ?? 10 * 60_000;
    let grant: ReadGrant | null = null;
    open.add(this);
    try {
      yield* this.loop(f, refreshBefore, maxConn, grant, signal);
    } finally {
      open.delete(this);
    }
  }

  private async *loop(f: typeof fetch, refreshBefore: number, maxConn: number, grant: ReadGrant | null, signal?: AbortSignal): AsyncGenerator<TranscriptItem | RawItem> {
    while (!signal?.aborted) {
      if (!grant || grant.expiresAt - Date.now() < refreshBefore) {
        grant = await this.opts.grant();
        this.stats.grants++;
        if (signal?.aborted) return; // stopped while the grant was on its way: open nothing
      }
      const conn = (this.conn = new AbortController());
      const onAbort = () => conn.abort(signal?.reason);
      signal?.addEventListener("abort", onAbort);
      const untilRefresh = grant.expiresAt - Date.now() - refreshBefore;
      const timer = setTimeout(
        () => {
          if (maxConn <= untilRefresh) grant = null; // the connection is old enough: ask the Worker again
          conn.abort(new Error("reconnect"));
        },
        Math.max(1000, Math.min(untilRefresh, maxConn)),
      );
      try {
        yield* this.read(f, grant, conn);
      } catch (e) {
        if (signal?.aborted) return;
        const next = this.recover(e, conn.signal.aborted);
        if (next.regrant) grant = null; // expired or revoked: ask the Worker again (it refuses one if we are no longer a member)
        if (next.waitMs) await waitForRetry(next.waitMs, signal);
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
    }
  }

  private failures = 0;

  /** One SSE read from the last seq_num, until s2 ends it or it is aborted (dropped, refreshing, closed). */
  private async *read(f: typeof fetch, grant: ReadGrant, conn: AbortController): AsyncGenerator<TranscriptItem | RawItem> {
    const { signal } = conn;
    const start = this.lastSeq < 0 && this.opts.fromTimestamp !== undefined ? `timestamp=${this.opts.fromTimestamp}` : `seq_num=${this.lastSeq + 1}`;
    const dial = setTimeout(() => conn.abort(new Error("s2 connection timed out")), this.opts.connectTimeoutMs ?? 15_000);
    const res = await f(`${grant.url}?${start}&clamp=true`, {
      headers: { ...authHeaders(grant), accept: "text/event-stream", "s2-format": "raw" },
      signal,
    }).finally(() => clearTimeout(dial));
    if (!res.ok || !res.body) throw await s2Error(res, "read");
    this.stats.connections++;
    this.opts.onConnect?.();
    let idle: ReturnType<typeof setTimeout> | undefined;
    const alive = () => {
      clearTimeout(idle);
      idle = setTimeout(() => this.dropConnection(), this.opts.idleMs ?? IDLE_MS);
    };
    alive();
    try {
      for await (const ev of sse(res.body)) {
        if (signal.aborted) return;
        alive();
        if (ev.event === "error") throw new Error(`s2 read session error: ${ev.data}`);
        this.failures = 0;
        if (ev.event === "batch") yield* this.records((JSON.parse(ev.data) as ReadBatch).records);
      }
      if (!signal.aborted) throw new Error("s2 read ended");
    } finally {
      clearTimeout(idle);
    }
  }

  private *records(records: SequencedRecord[]): Generator<TranscriptItem | RawItem> {
    for (const r of records) {
      if (this.opts.raw) {
        const item = this.raw(r);
        if (item) yield item;
      } else {
        for (const item of this.assembler.push(r)) if (item.kind !== "ret") yield item;
      }
    }
  }

  /** After a read failed: whether to ask for a new grant, and how long to wait first. Throws when retrying cannot help. */
  private recover(e: unknown, dropped: boolean): { regrant: boolean; waitMs: number } {
    if (e instanceof S2Error && e.unauthorized) {
      this.stats.refused++;
      if (this.failures++ > 3) throw e;
      return { regrant: true, waitMs: 0 };
    }
    if (e instanceof S2Error && !e.retryable) throw e;
    if (dropped) return { regrant: false, waitMs: 0 }; // dropped or refreshing: reconnect at once
    return { regrant: false, waitMs: Math.min(10_000, 250 * 2 ** this.failures++) };
  }
}

/** A minimal text/event-stream parser (event + data lines). */
async function* sse(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let event = "message";
  let data: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.search(/\r?\n/)) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + (buf[nl] === "\r" ? 2 : 1));
        if (line === "") {
          if (data.length) yield { event, data: data.join("\n") };
          event = "message";
          data = [];
        } else if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
    }
  } finally {
    reader.releaseLock();
    body.cancel().catch(() => {});
  }
}
