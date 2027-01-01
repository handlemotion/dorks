// The Worker's realtime layer (docs/realtime.md). The Worker never holds a stream open: it creates and deletes streams,
// fences a session's events stream for a (new) bridge, issues scoped short-lived tokens, and appends commands.

import { orgLiveStreams, orgStreamPrefix, sessionStreams, tokenId, tokenPrefix, type OrgLiveStreams, type SessionStreams } from "./names.ts";
import { byteLength, encodeNote, header, MAX_BATCH_BYTES, meteredBytes, packBatches, resumeFrom, type AppendRecord, type Resume } from "@dorks/shared/s2Records";
import { S2, S2Error, type StreamConfig } from "@dorks/shared/s2";

export { NameError } from "./names.ts";
export { S2Error } from "@dorks/shared/s2";

export type RealtimeEnv = {
  /** The Worker's s2 token (secret). Least privilege: see docs/realtime.md, "The Worker's token". */
  S2_ACCESS_TOKEN?: string;
  /** The one basin for every org (e.g. dorks-cloud). */
  S2_BASIN?: string;
  S2_ACCOUNT_URL?: string;
  S2_BASIN_URL?: string;
  /** Transcript retention in days, or "infinite" (the default, the owner's decision; needs a paid s2 account). */
  S2_EVENTS_RETENTION_DAYS?: string;
  /**
   * Set when the basin has a `stream_cipher` (s2 then requires a key on every append and read). Each session's streams get
   * their own key, HKDF-SHA256(S2_ENCRYPTION_KEK, "orgs/<org>/sessions/<id>"), handed to the bridge and to members with
   * their tokens. Losing the Worker secret makes every transcript
   * unreadable: s2 never stores keys, and nothing else can derive them.
   */
  S2_ENCRYPTION_KEK?: string;
};

export const READ_TOKEN_TTL_MS = 10 * 60_000;
export const BRIDGE_TOKEN_TTL_MS = 60 * 60_000;
/** A command (a user message, an interrupt) is small; files go elsewhere. */
export const MAX_COMMAND_BYTES = 256 * 1024;

export class RealtimeError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type BridgeGrant = {
  basin: string;
  basinUrl: string;
  streams: SessionStreams;
  token: string;
  tokenExpiresAt: number;
  /** The fencing token every append must carry. A new connect fences out the previous bridge. */
  fence: string;
  /** s2-encryption-key for both streams (base64, 32 bytes), or null on a plaintext basin. */
  encryptionKey: string | null;
};

export type ReadGrant = { token: string; expiresAt: number; basin: string; stream: string; url: string; encryptionKey: string | null };

/** A member's token for the org's live streams (feed and presence), read-only. */
export type LiveGrant = {
  token: string;
  expiresAt: number;
  basin: string;
  streams: { feed: string; presence: string };
  urls: { feed: string; presence: string };
  encryptionKey: string | null;
};

/** Org feed records live a day, presence heartbeats an hour (clients only look at the last minute). */
const FEED_RETENTION_SECS = 86_400;
const PRESENCE_RETENTION_SECS = 3_600;
/** Live streams this isolate has already ensured (ensure is a basin op; once per isolate is plenty). */
const ensuredLive = new Set<string>();

export function realtimeFromEnv(env: RealtimeEnv, f?: typeof fetch): Realtime | null {
  if (!env.S2_ACCESS_TOKEN || !env.S2_BASIN) return null;
  const days = env.S2_EVENTS_RETENTION_DAYS || "infinite";
  return new Realtime(
    new S2({ token: env.S2_ACCESS_TOKEN, basin: env.S2_BASIN, accountUrl: env.S2_ACCOUNT_URL, basinUrl: env.S2_BASIN_URL, fetch: f }),
    days === "infinite" ? { infinite: {} } : { age: Math.max(1, Math.round(Number(days) * 86_400)) },
    env.S2_ENCRYPTION_KEK || null,
  );
}

/** Tells members' clients to refetch settings-backed views (secrets, MCP servers, skills): the org feed's `settings`. */
export async function publishSettings(env: RealtimeEnv, orgId: string) {
  try {
    await realtimeFromEnv(env)?.publishFeed(orgId, { t: "settings" });
  } catch (e) {
    console.error("customize: feed publish failed", e instanceof Error ? e.message : e);
  }
}

const b64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

/** The per-session stream key: HKDF-SHA256 over the KEK, bound to the session's stream prefix. */
export const sessionKey = (kek: string, orgId: string, sessionId: string) => prefixKey(kek, sessionStreams(orgId, sessionId).prefix);

/** A stream key: HKDF-SHA256 over the KEK, bound to a stream prefix. */
async function prefixKey(kek: string, prefix: string) {
  const ikm = await crypto.subtle.importKey("raw", new TextEncoder().encode(kek), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("dorks-realtime-v1"), info: new TextEncoder().encode(prefix) }, ikm, 256);
  return b64(bits);
}

const parseNoteCommand = (body: string | undefined): Record<string, unknown>[] | null => {
  try {
    const frame = JSON.parse(body ?? "") as { t?: unknown; events?: unknown } | null;
    if (frame?.t !== "note") return null;
    if (!Array.isArray(frame.events)) return [];
    return frame.events.filter((e): e is Record<string, unknown> => !!e && typeof e === "object" && typeof (e as { type?: unknown }).type === "string").slice(0, 50);
  } catch {
    return null;
  }
};

function buildDrainedNotes(records: { seq_num: number; headers?: [string, string][]; body?: string }[], resume: Resume, seenNotes: Map<string, number>) {
  const acked = new Set(resume.ackedAhead);
  let nextCursor = resume.cursor;
  const batch: AppendRecord[] = [];
  for (const r of records) {
    if (r.seq_num !== nextCursor) break;
    const cid = header(r, "id") ?? "";
    if (cid && acked.delete(cid)) {
      nextCursor = r.seq_num + 1;
      continue;
    }
    const events = parseNoteCommand(r.body);
    if (events === null) break;
    nextCursor = r.seq_num + 1;
    if (!events.length || (cid && seenNotes.has(cid))) continue;
    const base = encodeNote(JSON.stringify(events), resume.lastBseq, { cursor: nextCursor, ackedAhead: [...acked] });
    const rec: AppendRecord = { headers: cid ? [...(base.headers ?? []), ["id", cid]] : base.headers, body: base.body };
    if (meteredBytes(rec) > MAX_BATCH_BYTES) break;
    batch.push(rec);
    if (cid) seenNotes.set(cid, -1);
  }
  return batch;
}

export class Realtime {
  readonly s2: S2;
  readonly eventsRetention: NonNullable<StreamConfig["retention_policy"]>;
  private readonly kek: string | null;
  constructor(s2: S2, eventsRetention: NonNullable<StreamConfig["retention_policy"]>, kek: string | null = null) {
    this.s2 = s2;
    this.eventsRetention = eventsRetention;
    this.kek = kek;
  }

  /** The session's stream key, or null when the basin is plaintext (no S2_ENCRYPTION_KEK). */
  keyFor(orgId: string, sessionId: string) {
    return this.kek ? sessionKey(this.kek, orgId, sessionId) : Promise.resolve(null);
  }

  /** The key of the org's live streams (one key for feed and presence), or null on a plaintext basin. */
  liveKeyFor(orgId: string) {
    return this.kek ? prefixKey(this.kek, orgLiveStreams(orgId).prefix) : Promise.resolve(null);
  }

  /** Stream configs. delete_on_empty: once retention has emptied an abandoned session's stream, s2 deletes it a day later. */
  streamConfigs() {
    const common = { storage_class: "express", delete_on_empty: { min_age_secs: 86_400 }, timestamping: { mode: "arrival" } } as const;
    return {
      events: { ...common, retention_policy: this.eventsRetention } satisfies StreamConfig,
      commands: { ...common, retention_policy: { age: 7 * 86_400 } } satisfies StreamConfig,
      feed: { ...common, retention_policy: { age: FEED_RETENTION_SECS } } satisfies StreamConfig,
      presence: { ...common, retention_policy: { age: PRESENCE_RETENTION_SECS } } satisfies StreamConfig,
    };
  }

  /** Creates a session's two streams (idempotent: ensure = PUT). */
  async openSession(orgId: string, sessionId: string) {
    const streams = sessionStreams(orgId, sessionId);
    const cfg = this.streamConfigs();
    await Promise.all([this.s2.ensureStream(streams.events, cfg.events), this.s2.ensureStream(streams.commands, cfg.commands)]);
    return streams;
  }

  /**
   * A (re)starting bridge: fences the events stream with a fresh token, so any earlier bridge of this session can no longer
   * append, and issues the bridge's s2 token: append + read + check-tail on this session's prefix only, never fence or trim.
   */
  async bridgeConnect(orgId: string, sessionId: string, opts: { ttlMs?: number; command?: { cid: string; body: string; by: string } } = {}): Promise<BridgeGrant> {
    // The token names the session's prefix, not its streams: it is issued while the streams are made sure of and fenced, the slowest
    // s2 call beside the others instead of after them. `command` goes after the fence, never with it: a previous bridge still
    // tailing could otherwise read it and ack it before it is fenced out.
    const token = this.bridgeToken(orgId, sessionId, opts.ttlMs ?? BRIDGE_TOKEN_TTL_MS);
    token.catch(() => {}); // awaited below; a failure before then must not leave it unhandled
    const streams = await this.openSession(orgId, sessionId);
    const fence = crypto.randomUUID(); // 36 bytes: s2's maximum
    const encryptionKey = await this.keyFor(orgId, sessionId);
    await this.s2.withKey(encryptionKey ?? undefined).fence(streams.events, fence);
    if (opts.command) await this.sendCommand(orgId, sessionId, opts.command);
    const { token: t, expiresAt } = await token;
    return { basin: this.s2.basin, basinUrl: this.s2.basinUrl, streams, token: t, tokenExpiresAt: expiresAt, fence, encryptionKey };
  }

  /** A fresh bridge token without re-fencing (the bridge renews before expiry). */
  async bridgeToken(orgId: string, sessionId: string, ttlMs = BRIDGE_TOKEN_TTL_MS) {
    const streams = sessionStreams(orgId, sessionId);
    const expiresAt = Date.now() + ttlMs;
    const token = await this.s2.issueToken(
      tokenId(orgId, sessionId, "b"),
      { basins: { exact: this.s2.basin }, streams: { prefix: streams.prefix }, ops: ["append", "read", "check-tail"] },
      new Date(expiresAt),
    );
    return { token, expiresAt };
  }

  /** A member's token: read + check-tail on one session's events stream, for ttlMs. The caller has checked membership. */
  async readToken(orgId: string, sessionId: string, ttlMs = READ_TOKEN_TTL_MS): Promise<ReadGrant> {
    const stream = sessionStreams(orgId, sessionId).events;
    const expiresAt = Date.now() + ttlMs;
    const token = await this.s2.issueToken(tokenId(orgId, sessionId, "r"), { basins: { exact: this.s2.basin }, streams: { exact: stream }, ops: ["read", "check-tail"] }, new Date(expiresAt));
    const encryptionKey = await this.keyFor(orgId, sessionId);
    return { token, expiresAt, basin: this.s2.basin, stream, url: this.s2.recordsUrl(stream), encryptionKey };
  }

  /**
   * Appends one command for the session's bridge. `cid` is the caller's idempotency key: retries with the same cid may append
   * it twice, and the bridge skips the duplicate. Retries here are safe for that reason.
   */
  sendCommand(orgId: string, sessionId: string, cmd: { cid: string; body: string; by: string }) {
    return this.sendCommands(orgId, sessionId, [cmd]);
  }

  /**
   * Appends several commands for the session's bridge in the order given: together as one append (s2 keeps a batch's order), or
   * as one append after another when they exceed a batch. Resolves the first one's seq. The retry rules are sendCommand's.
   */
  async sendCommands(orgId: string, sessionId: string, cmds: { cid: string; body: string; by: string }[]) {
    for (const cmd of cmds) {
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(cmd.cid)) throw new RealtimeError(400, "invalid", "cid must be 8-64 characters of A-Z a-z 0-9 _ -");
      if (byteLength(cmd.body) > MAX_COMMAND_BYTES) throw new RealtimeError(413, "too_large", "A command is at most 256 KiB");
    }
    const { commands } = sessionStreams(orgId, sessionId);
    const s2 = this.s2.withKey((await this.keyFor(orgId, sessionId)) ?? undefined);
    const batches = packBatches(
      cmds.map((cmd) => ({
        headers: [
          ["id", cmd.cid],
          ["by", cmd.by],
        ] as [string, string][],
        body: cmd.body,
      })),
    );
    let first: number | undefined;
    for (const batch of batches) first ??= (await this.appendCommands(s2, commands, batch)).seq;
    return { seq: first ?? -1 };
  }

  private async appendCommands(s2: S2, commands: string, records: AppendRecord[]) {
    for (let attempt = 1; ; attempt++) {
      try {
        const ack = await s2.append(commands, records);
        return { seq: ack.start.seq_num };
      } catch (e) {
        if (e instanceof S2Error && e.code === "stream_not_found") throw new RealtimeError(404, "not_found", "No such worker");
        // Network failures (fetch throws) and retryable s2 errors; a duplicate is harmless (the bridge dedupes on cid).
        if ((e instanceof S2Error && !e.retryable) || attempt >= 3) throw e;
        console.warn("realtime: command append failed, retrying", e instanceof Error ? e.message : e);
        await new Promise((r) => setTimeout(r, 200 * attempt));
      }
    }
  }

  /** Reads the events stream's tail, latest bridge resume headers, and recent note ids for idempotency. */
  private async readEventsTail(s2: S2, events: string, orgId: string, sessionId: string) {
    let tail: { seq_num: number; timestamp: number };
    try {
      tail = await s2.checkTail(events);
    } catch (e) {
      if (e instanceof S2Error && e.status === 404) {
        await this.openSession(orgId, sessionId);
        return { seqNum: 0, resume: { lastBseq: 0, cursor: 0, ackedAhead: [] } satisfies Resume, seenNotes: new Map<string, number>() };
      }
      throw e;
    }
    let resume: Resume | null = null;
    const seenNotes = new Map<string, number>();
    if (tail.seq_num > 0) {
      for (let k = 32; ; k *= 8) {
        const count = Math.min(k, tail.seq_num, 1000);
        const { records } = await s2.read(events, { tailOffset: count }, { count });
        for (let i = records.length - 1; i >= 0; i--) {
          const r = records[i]!;
          if (header(r, "k") === "note") {
            const id = header(r, "id");
            if (id && !seenNotes.has(id)) seenNotes.set(id, r.seq_num);
          }
          resume ??= resumeFrom(r);
        }
        if (resume || count >= tail.seq_num || count >= 1000) break;
      }
    }
    return { seqNum: tail.seq_num, resume: resume ?? { lastBseq: 0, cursor: 0, ackedAhead: [] }, seenNotes };
  }

  /**
   * Appends a "note" record straight to a sleeping or failed session's events stream (no bridge is running to read `commands`).
   * Preserves the stream's last resume headers (`b`, `c`, `a`) so the next bridge picks up where the previous one stopped, tags
   * `["id", cid]` for idempotency across retries and lost acknowledgements, and appends conditionally on `match_seq_num` without
   * touching the stream's fence (a memory-paused bridge that wakes later sees a seq_num mismatch and reconnects cleanly instead
   * of stopping as fenced). Returns `null` when `canWrite` turns false or the stream stays contended so the caller can fall back.
   */
  async appendNote(orgId: string, sessionId: string, note: { cid: string; events: object[] }, opts: { canWrite?: () => Promise<boolean> } = {}): Promise<{ seq: number; duplicate: boolean } | null> {
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(note.cid)) throw new RealtimeError(400, "invalid", "cid must be 8-64 characters of A-Z a-z 0-9 _ -");
    const { events } = sessionStreams(orgId, sessionId);
    const s2 = this.s2.withKey((await this.keyFor(orgId, sessionId)) ?? undefined);
    const body = JSON.stringify(note.events);
    for (let attempt = 1; ; attempt++) {
      if (attempt > 1 && opts.canWrite && !(await opts.canWrite())) return null;
      try {
        const { seqNum, resume, seenNotes } = await this.readEventsTail(s2, events, orgId, sessionId);
        const existing = seenNotes.get(note.cid);
        if (existing !== undefined) return { seq: existing, duplicate: true };
        const base = encodeNote(body, resume.lastBseq, { cursor: resume.cursor, ackedAhead: resume.ackedAhead });
        const record: AppendRecord = { headers: [...(base.headers ?? []), ["id", note.cid]], body: base.body };
        if (meteredBytes(record) > MAX_BATCH_BYTES) throw new RealtimeError(413, "too_large", "A card record is at most 1 MiB");
        const ack = await s2.append(events, [record], { matchSeqNum: seqNum });
        return { seq: ack.start.seq_num, duplicate: false };
      } catch (e) {
        if (e instanceof S2Error && e.status === 412 && e.body && "seq_num_mismatch" in e.body) {
          if (attempt >= 5) return null;
          continue;
        }
        const transient = !(e instanceof S2Error) || e.retryable;
        if (!transient || attempt >= 5) throw e;
        await new Promise((r) => setTimeout(r, 150 * attempt));
      }
    }
  }

  /**
   * Flushes any leading `{t: "note"}` commands queued during a pause window directly to `events` and advances the command cursor
   * past them, stopping before the first non-note command. Prevents cards queued mid-pause from staying hidden until next wake
   * or replaying stale snapshots ahead of newer direct-appended cards.
   */
  async drainPendingNotes(orgId: string, sessionId: string, opts: { canWrite?: () => Promise<boolean>; max?: number } = {}): Promise<number> {
    const streams = sessionStreams(orgId, sessionId);
    const s2 = this.s2.withKey((await this.keyFor(orgId, sessionId)) ?? undefined);
    const limit = Math.max(1, Math.min(opts.max ?? 50, 200));
    for (let attempt = 1; ; attempt++) {
      if (opts.canWrite && !(await opts.canWrite())) return 0;
      try {
        const { seqNum, resume, seenNotes } = await this.readEventsTail(s2, streams.events, orgId, sessionId);
        const cmdTail = await s2.checkTail(streams.commands).catch((e) => (e instanceof S2Error && e.status === 404 ? null : Promise.reject(e)));
        if (!cmdTail || resume.cursor >= cmdTail.seq_num) return 0;
        const { records } = await s2.read(streams.commands, { seqNum: resume.cursor }, { count: Math.min(limit, cmdTail.seq_num - resume.cursor) });
        const [firstBatch] = packBatches(buildDrainedNotes(records, resume, seenNotes));
        if (!firstBatch?.length) return 0;
        await s2.append(streams.events, firstBatch, { matchSeqNum: seqNum });
        return firstBatch.length;
      } catch (e) {
        if (e instanceof S2Error && e.status === 412 && e.body && "seq_num_mismatch" in e.body) {
          if (attempt >= 3) return 0;
          continue;
        }
        const transient = !(e instanceof S2Error) || e.retryable;
        if (!transient || attempt >= 3) throw e;
        await new Promise((r) => setTimeout(r, 150 * attempt));
      }
    }
  }

  // --- the org's live streams: feed (invalidations) and presence ---

  /** Creates the org's feed and presence streams (idempotent; once per isolate). */
  async openOrgLive(orgId: string): Promise<OrgLiveStreams> {
    const live = orgLiveStreams(orgId);
    if (ensuredLive.has(live.prefix)) return live;
    const cfg = this.streamConfigs();
    await Promise.all([this.s2.ensureStream(live.feed, cfg.feed), this.s2.ensureStream(live.presence, cfg.presence)]);
    if (ensuredLive.size > 10_000) ensuredLive.clear();
    ensuredLive.add(live.prefix);
    return live;
  }

  /** A member's token: read + check-tail on the org's live streams (prefix orgs/<org>/live/), for ttlMs. Caller checked membership. */
  async liveToken(orgId: string, ttlMs = READ_TOKEN_TTL_MS, presence = true): Promise<LiveGrant> {
    const live = await this.openOrgLive(orgId);
    const expiresAt = Date.now() + ttlMs;
    const token = await this.s2.issueToken(
      tokenId(orgId, null, "l"),
      { basins: { exact: this.s2.basin }, streams: presence ? { prefix: live.prefix } : { exact: live.feed }, ops: ["read", "check-tail"] },
      new Date(expiresAt),
    );
    return {
      token,
      expiresAt,
      basin: this.s2.basin,
      streams: { feed: live.feed, presence: live.presence },
      urls: { feed: this.s2.recordsUrl(live.feed), presence: this.s2.recordsUrl(live.presence) },
      encryptionKey: await this.liveKeyFor(orgId),
    };
  }

  /** Appends one invalidation to the org feed (the org runtime calls it after a D1 change). At-least-once; clients refetch. */
  publishFeed(orgId: string, body: unknown) {
    return this.appendLive(orgId, "feed", [{ body: JSON.stringify(body) }]);
  }

  /** Appends a member's presence heartbeat ({by, ...state}); clients count viewers over the last minute. */
  publishPresence(orgId: string, by: string, state: Record<string, unknown>) {
    const body = JSON.stringify({ ...state, by });
    if (byteLength(body) > 4096) throw new RealtimeError(413, "too_large", "Presence state is at most 4 KiB");
    return this.appendLive(orgId, "presence", [{ headers: [["by", by]], body }]);
  }

  private async appendLive(orgId: string, which: "feed" | "presence", records: { headers?: [string, string][]; body: string }[]) {
    const live = await this.openOrgLive(orgId);
    const s2 = this.s2.withKey((await this.liveKeyFor(orgId)) ?? undefined);
    try {
      return { seq: (await s2.append(live[which], records)).start.seq_num };
    } catch (e) {
      if (!(e instanceof S2Error && e.code === "stream_not_found")) throw e;
      ensuredLive.delete(live.prefix); // deleted behind this isolate's back (org deleted and recreated?): ensure again
      await this.openOrgLive(orgId);
      return { seq: (await s2.append(live[which], records)).start.seq_num };
    }
  }

  /** Revokes every token of the session, then deletes its streams (s2 deletes asynchronously). */
  async deleteSession(orgId: string, sessionId: string) {
    const revoked = await this.revokeAll(tokenPrefix(orgId, sessionId));
    const streams = sessionStreams(orgId, sessionId);
    await Promise.all([this.s2.deleteStream(streams.events), this.s2.deleteStream(streams.commands)]);
    return { revoked, streams: 2 };
  }

  /** Everything of an org: its tokens (sessions' and live), then every stream under orgs/<org>/ (sessions, feed, presence). */
  async deleteOrg(orgId: string) {
    ensuredLive.delete(orgLiveStreams(orgId).prefix);
    const revoked = await this.revokeAll(tokenPrefix(orgId));
    const names = await this.s2.listStreams(orgStreamPrefix(orgId));
    for (let i = 0; i < names.length; i += 20) await Promise.all(names.slice(i, i + 20).map((n) => this.s2.deleteStream(n)));
    return { revoked, streams: names.length };
  }

  /**
   * Revocation takes up to 10 minutes to reach every s2 node (https://s2.dev/docs/api/access-tokens/revoke), so it backs up
   * short expiries rather than replacing them. Expired tokens are listed too; revoking them is harmless.
   */
  private async revokeAll(prefix: string) {
    const tokens = await this.s2.listTokens(prefix);
    for (let i = 0; i < tokens.length; i += 20) await Promise.all(tokens.slice(i, i + 20).map((t) => this.s2.revokeToken(t.id)));
    return tokens.length;
  }
}
