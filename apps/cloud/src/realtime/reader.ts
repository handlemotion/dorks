// The client's side (desktop, phone, web, and the e2e script): follow one session's events straight from s2 over SSE, with a
// short-lived read token from the Worker, resuming after any disconnect from the last seq_num seen, so nothing is lost or
// repeated. Runtime-neutral: fetch + ReadableStream only (s2 answers CORS with Access-Control-Allow-Origin: *).

import { Assembler, type SessionItem } from "./records.ts";
import { isCommandRecord, S2Error, type ReadBatch, type SequencedRecord } from "./s2.ts";

/** A record of an org live stream (feed, presence), as `raw` readers yield it. */
export type RawItem = { kind: "record"; seq: number; timestamp: number; headers: [string, string][]; body: string };

/** What the Worker's token endpoint returns. */
export type ReadGrant = { token: string; url: string; expiresAt: number; encryptionKey?: string | null };

export type ReaderOptions = {
  /** Asks the Worker for a (new) read token. Called at start, before expiry, and after s2 refuses one. */
  grant: () => Promise<ReadGrant>;
  /** Resume after this seq_num (the last one the client rendered); -1 = from the start. */
  afterSeq?: number;
  /** Reconnect this long before the token expires (an open SSE read is not cut by s2 at expiry). Default 30 s. */
  refreshBeforeMs?: number;
  /**
   * Reconnect with a fresh grant at least this often (default 10 min). s2 keeps an open SSE read going past its token's expiry
   * and revocation, so this is what makes the Worker re-check membership for a client that stays connected.
   */
  maxConnectionMs?: number;
  /** Yield raw records (org feed and presence) instead of assembling session events. */
  raw?: boolean;
  /** For a first connection without afterSeq: start at this timestamp (ms), e.g. presence of the last minute. */
  fromTimestamp?: number;
  fetch?: typeof fetch;
};

export class SessionReader {
  private readonly opts: ReaderOptions;
  readonly assembler = new Assembler();
  private conn: AbortController | null = null;
  stats = { connections: 0, grants: 0, refused: 0 };

  constructor(opts: ReaderOptions) {
    this.opts = opts;
    this.assembler.lastSeq = opts.afterSeq ?? -1;
  }

  /** Raw mode: dedupe by seq_num and skip command records; nothing to assemble. */
  private raw(r: SequencedRecord): RawItem | null {
    if (r.seq_num <= this.assembler.lastSeq) return null;
    this.assembler.lastSeq = r.seq_num;
    if (isCommandRecord(r)) return null;
    return { kind: "record", seq: r.seq_num, timestamp: r.timestamp, headers: r.headers ?? [], body: r.body ?? "" };
  }

  /** Drops the current connection as a network failure would; items() reconnects from the last seq_num. */
  dropConnection() {
    this.conn?.abort(new Error("dropped"));
  }

  async *items(signal?: AbortSignal): AsyncGenerator<SessionItem | RawItem> {
    const f = this.opts.fetch ?? fetch;
    let grant: ReadGrant | null = null;
    let failures = 0;
    while (!signal?.aborted) {
      if (!grant || grant.expiresAt - Date.now() < (this.opts.refreshBeforeMs ?? 30_000)) {
        grant = await this.opts.grant();
        this.stats.grants++;
      }
      const conn = (this.conn = new AbortController());
      const onAbort = () => conn.abort(signal?.reason);
      signal?.addEventListener("abort", onAbort);
      const untilRefresh = grant.expiresAt - Date.now() - (this.opts.refreshBeforeMs ?? 30_000);
      const maxConn = this.opts.maxConnectionMs ?? 10 * 60_000;
      const timer = setTimeout(
        () => {
          if (maxConn <= untilRefresh) grant = null; // the connection is old enough: ask the Worker again
          conn.abort(new Error("reconnect"));
        },
        Math.max(1000, Math.min(untilRefresh, maxConn)),
      );
      const start = this.assembler.lastSeq < 0 && this.opts.fromTimestamp !== undefined ? `timestamp=${this.opts.fromTimestamp}` : `seq_num=${this.assembler.lastSeq + 1}`;
      try {
        const res = await f(`${grant.url}?${start}&clamp=true`, {
          headers: {
            authorization: `Bearer ${grant.token}`,
            accept: "text/event-stream",
            "s2-format": "raw",
            ...(grant.encryptionKey ? { "s2-encryption-key": grant.encryptionKey } : {}),
          },
          signal: conn.signal,
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { code?: string };
          throw new S2Error(res.status, body?.code ?? `http_${res.status}`, `s2 read: ${res.status} ${body?.code ?? ""}`, body);
        }
        this.stats.connections++;
        failures = 0;
        for await (const ev of sse(res.body!)) {
          if (conn.signal.aborted) break; // dropped or refreshing: reconnect from the last seq_num
          if (ev.event === "batch") {
            const batch = JSON.parse(ev.data) as ReadBatch;
            for (const r of batch.records) {
              if (this.opts.raw) {
                const item = this.raw(r);
                if (item) yield item;
              } else for (const item of this.assembler.push(r)) yield item;
            }
          } else if (ev.event === "error") {
            throw new Error(`s2 read session error: ${ev.data}`);
          }
        }
        if (conn.signal.aborted) continue;
      } catch (e) {
        if (signal?.aborted) return;
        if (e instanceof S2Error) {
          if (e.unauthorized) {
            this.stats.refused++;
            grant = null; // expired or revoked: ask the Worker again (it refuses if we are no longer a member)
            if (failures++ > 3) throw e;
            continue;
          }
          if (!e.retryable) throw e;
        }
        if (conn.signal.aborted) continue; // dropped or refreshing: reconnect at once
        await new Promise((r) => setTimeout(r, Math.min(10_000, 250 * 2 ** failures++)));
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      }
    }
  }
}

/** Minimal text/event-stream parser (https://html.spec.whatwg.org/multipage/server-sent-events.html). */
export async function* sse(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  let event = "message";
  let data: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buf += value;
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
