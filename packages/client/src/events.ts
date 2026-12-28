import { emptyView, fold, foldHistory, foldMany, type Block, type ClientEvent, type DorkView, type QuestionSubmission } from "@dorks/shared";
import type { Api } from "./http.ts";
import { ApiError } from "./http.ts";
import type { SessionCursor } from "./cloud-live.ts";
import type { Store } from "./store.ts";

export interface EventsState {
  /** The folded transcript, with not-yet-confirmed sends appended as user blocks (`send`: "sending", "sent" or "failed"). */
  view: DorkView;
  /** A message went out and nothing of the agent's turn has come back yet: the thread shows the agent starting at once. */
  awaitingReply: boolean;
  /** Nothing has loaded yet. */
  loading: boolean;
  /** Older events exist on the server. */
  canLoadMore: boolean;
  loadingMore: boolean;
  error: ApiError | undefined;
}

/** Two reads of the same row: equal when nothing in it changed (rows are small, flat JSON). */
const sameEvent = (a: ClientEvent, b: ClientEvent) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Same keys holding the same values; `depth` more levels are compared the same way (a block's `input`, `hook`, `peer`). */
function sameValue(a: unknown, b: unknown, depth: number): boolean {
  if (a === b) return true;
  if (depth < 0 || typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((k) => sameValue(x[k], y[k], depth - 1));
}

/**
 * A refold builds every block anew; keep the old object for each block that did not change, so the UI (which memoizes rendered
 * messages by block) only redraws what an older page or a rewritten row actually changed.
 */
function keepUnchanged(prev: DorkView, next: DorkView): DorkView {
  if (!prev.blocks.length) return next;
  const byId = new Map(prev.blocks.map((b) => [b.id, b]));
  const blocks = next.blocks.map((b) => {
    const old = byId.get(b.id);
    return old && sameValue(old, b, 2) ? old : b;
  });
  return { ...next, blocks };
}

const EMPTY: EventsState = { view: emptyView(), awaitingReply: false, loading: true, canLoadMore: false, loadingMore: false, error: undefined };

/**
 * A message the transcript does not carry yet: shown at once, sent one at a time in the order written, and kept (failed) when the
 * server refuses it, for Retry. `state`: "sending" until the server answers, then "sent" until the transcript's row (the agent has
 * read it) replaces it. `cid`: its client id, which the server's echo names (POST messages' `cid`); `text` what the bubble
 * shows; `prepare` gives the text to send (after its attachments upload), `sent` is that text once known.
 */
type Outgoing = {
  id: string;
  cid?: string;
  text: string;
  at: number;
  state: "sending" | "sent" | "failed";
  prepare?: () => Promise<string>;
  sent?: string;
  /** Optimistic initial prompt shown only while a newly created chat's transcript has no blocks yet (via `show`). */
  initial?: boolean;
};

/** How long the thread shows the agent starting after a send when nothing of its turn comes back. */
const AWAIT_REPLY_MS = 15_000;

/** A client id for a message (32 hex digits, a command id the server accepts). */
const newCid = () => crypto.randomUUID().replaceAll("-", "");

/**
 * The live transcript of one dork: the newest page, then a tail by `seq`, folded through the shared pure `fold`.
 *
 * A growing assistant message keeps ONE row whose text grows in place (same seq), so the tail re-reads from `lastSeq - 1`
 * (`after` is exclusive) and a row that comes back with a seq at or below what was folded forces a re-fold from scratch;
 * `fold` alone would ignore it. Tail reads and live rows run one step at a time, so they cannot overtake the first page.
 */
export class EventsFeed implements Store<EventsState> {
  private state = EMPTY;
  private readonly listeners = new Set<() => void>();
  private readonly bySeq = new Map<number, ClientEvent>();
  private folded: DorkView = emptyView();
  /** The view before its newest event was folded in: a row that grows in place (same seq) is re-applied to it, not refolded from scratch. */
  private beforeLast: DorkView = emptyView();
  private pending: Outgoing[] = [];
  private pendingCounter = 0;
  /** Confirmed user blocks that replaced an optimistic row: the row's id stays their `key`, so the bubble is not drawn again. */
  private readonly keys = new Map<string, string>();
  private sends: Promise<void> = Promise.resolve();
  private awaitingUntil = 0;
  private awaitTimer: ReturnType<typeof setTimeout> | undefined;
  /** The echo of the last message sent: an event after it is the agent's turn under way. */
  private awaitingAfter = Number.POSITIVE_INFINITY;
  private oldest = Number.POSITIVE_INFINITY;
  private hasMore = false;
  private started = false;
  /** What the feed shows is a page kept from an earlier visit (`seed`), until the first read replaces it. */
  private seeded = false;
  private initialRead: Promise<SessionCursor | undefined> | undefined;
  private initialCursor: SessionCursor | undefined;
  private loadingMore = false;
  private error: ApiError | undefined;
  private olderError: ApiError | undefined;
  private chain: Promise<void> = Promise.resolve();
  private tailQueued = false;
  private failures = 0;
  private olderFailures = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private olderRetryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Starts pushing this transcript's events (a cloud org's s2 stream) while someone watches; returns how to stop. */
  private readonly follow: ((feed: EventsFeed) => () => void) | undefined;
  private unfollow: (() => void) | undefined;
  /** When the last subscriber left (or the feed was made); undefined while someone watches. The client drops long-idle feeds. */
  idleSince: number | undefined = Date.now();

  private readonly api: Api;
  private readonly dorkId: string;
  private readonly pageSize: number;
  /** Older pages are bigger than the first: the thread asks for them ahead of the reader, and each is one round trip and one refold. */
  private readonly olderPageSize: number;
  private readonly onUnauthorized: () => void;
  private readonly retryDelay: (n: number) => number;

  constructor(api: Api, dorkId: string, pageSize: number, onUnauthorized: () => void, retryDelay: (n: number) => number, olderPageSize = pageSize, follow?: (feed: EventsFeed) => () => void) {
    this.follow = follow;
    this.api = api;
    this.dorkId = dorkId;
    this.pageSize = pageSize;
    this.olderPageSize = olderPageSize;
    this.onUnauthorized = onUnauthorized;
    this.retryDelay = retryDelay;
  }

  getSnapshot = () => this.state;

  /** Whether the initial REST page has loaded into this feed at least once. */
  get hasStarted(): boolean {
    return this.started;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    this.idleSince = undefined;
    if (this.listeners.size === 1) {
      // A background prefetch that failed before anyone watched left `error` set with no retry timer; clear it so opening the chat shows loading while retrying.
      if (!this.started && this.error) {
        this.error = undefined;
        this.publish();
      }
      // A cloud follow can start directly from the first page’s cursor.
      if (this.follow) this.unfollow = this.follow(this);
      else this.requestTail();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;
      this.idleSince = Date.now();
      this.unfollow?.();
      this.unfollow = undefined;
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
      clearTimeout(this.olderRetryTimer);
      this.olderRetryTimer = undefined;
    };
  };

  /** The live stream says the transcript advanced (or the connection was re-established): catch up. */
  requestTail() {
    if (this.listeners.size === 0 || this.tailQueued) return;
    this.tailQueued = true;
    this.enqueue(async () => {
      this.tailQueued = false;
      await this.tail();
    });
  }

  /** Reads the newest page before anything shows the transcript (its chat is about to open), so it opens with it. */
  prefetch() {
    if (this.started || this.tailQueued) return;
    this.tailQueued = true;
    this.enqueue(async () => {
      this.tailQueued = false;
      if (!this.started) await this.tail();
    });
  }

  /**
   * Shows the newest page as an earlier visit read it (the phone keeps each chat's), so the chat opens on it before any read. The
   * first read then replaces it: rows the server no longer serves go, and blocks that did not change keep their objects (by id), so
   * the transcript redraws only what is new.
   */
  seed(events: ClientEvent[]) {
    if (this.started || this.initialRead || this.bySeq.size || !events.length) return;
    this.seeded = true;
    this.upsert(events);
    this.publish();
  }

  /**
   * Events pushed by a cloud session's stream (rows as `GET /events` serves them). Once the first page is in they fold in at once,
   * also while a read is in flight: a row of that stream never changes after it is written, so the read can only bring the same
   * rows again, and a message's echo or the agent's next words are not held back by a round trip to the server. Before the first
   * page (or over a page kept from an earlier visit, which that read replaces) they wait their turn behind it.
   */
  ingest(events: ClientEvent[]) {
    if (!events.length) return;
    if (this.started && !this.seeded) {
      this.upsert(events);
      this.publish();
      return;
    }
    this.enqueue(async () => {
      this.upsert(events);
      this.publish();
    });
  }

  /**
   * Rows the local server pushed with its live message (from the first one that changed on). Folded in turn with the reads when they
   * continue what the feed holds; before the first page, or after a gap (a row this feed never saw), it reads the tail instead.
   */
  push(events: ClientEvent[]) {
    if (this.listeners.size === 0) return; // nobody shows it: the next subscriber reads the tail
    if (!events.length) return this.requestTail();
    this.enqueue(async () => {
      const first = Math.min(...events.map((e) => e.seq));
      if (!this.started || first > this.folded.lastSeq + 1) return void (await this.tail());
      this.upsert(events);
      this.error = undefined;
      this.publish();
    });
  }

  /** Reads the newest rows again now (a pull to refresh): resolves once they are folded in, read or not. */
  refresh(): Promise<void> {
    return new Promise((resolve) =>
      this.enqueue(async () => {
        await this.tail();
        resolve();
      }),
    );
  }

  loadMore() {
    if (!this.started || !this.hasMore || this.loadingMore) return;
    clearTimeout(this.olderRetryTimer);
    this.olderRetryTimer = undefined;
    this.loadingMore = true;
    this.publish();
    void this.readOlder(this.oldest);
  }

  /** An exclusive older page and a live tail read cover separate ends of the transcript. Fold either as it arrives. */
  private async readOlder(before: number) {
    try {
      const page = await this.api.events(this.dorkId, { before, limit: this.olderPageSize });
      this.upsert(page.events);
      this.hasMore = page.hasMore;
      this.olderError = undefined;
      this.olderFailures = 0;
    } catch (e) {
      this.failOlder(e);
    } finally {
      this.loadingMore = false;
      this.publish();
    }
  }

  /**
   * Shows a message the server already has but the transcript will carry only once the agent reads it (a cloud session's first
   * message, while its box starts). Shown only while the transcript has no blocks yet; replaced by its own row or dropped once
   * any transcript content (or older pages) loads.
   */
  show(text: string) {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (this.folded.blocks.length > 0 || this.hasMore) return;
    if (this.pending.some((p) => p.text.trim() === trimmed)) return;
    for (const e of this.bySeq.values()) {
      if (e.type === "user_message" && e.text.trim() === trimmed) return;
    }
    this.pending.push({ id: `pending-${this.pendingCounter++}`, text, at: Date.now(), state: "sent", initial: true });
    this.publish();
  }

  /**
   * Shows a message at once and sends it after the ones before it. Resolves once the server has it; rejects with its refusal, and the
   * row stays, failed, for `retry` or `discard`. `prepare`: the text to send, when it waits on something (attachments uploading);
   * `text` is shown meanwhile.
   */
  send(text: string, opts: { prepare?: () => Promise<string> } = {}): Promise<void> {
    const entry: Outgoing = { id: `pending-${this.pendingCounter++}`, cid: newCid(), text, at: Date.now(), state: "sending", prepare: opts.prepare };
    this.pending.push(entry);
    this.awaitReply();
    this.publish();
    return this.deliver(entry);
  }

  /** Resolves once every message sent from here so far has reached the server or been refused (never rejects). */
  flushed(): Promise<void> {
    return this.sends;
  }

  /** Sends a failed message again, with the same client id (the server keeps one copy if the first try did reach it). */
  retry(id: string): Promise<void> {
    const entry = this.pending.find((p) => p.id === id && p.state === "failed");
    if (!entry) return Promise.resolve();
    entry.state = "sending";
    this.awaitReply();
    this.publish();
    return this.deliver(entry);
  }

  /** Drops a failed message from the thread; resolves its text, for the composer to take back. */
  discard(id: string): string | undefined {
    const entry = this.pending.find((p) => p.id === id && p.state === "failed");
    if (!entry) return undefined;
    this.pending = this.pending.filter((p) => p !== entry);
    this.publish();
    return entry.text;
  }

  private deliver(entry: Outgoing): Promise<void> {
    const run = async () => {
      if (!this.pending.includes(entry)) return; // its echo came in meanwhile
      try {
        entry.sent ??= entry.prepare ? await entry.prepare() : entry.text;
        await this.api.sendMessage(this.dorkId, entry.sent, entry.cid);
      } catch (e) {
        if (this.pending.includes(entry)) entry.state = "failed";
        this.stopAwaiting();
        this.publish();
        throw e;
      }
      // The server has it: one check, until the transcript's row (the agent read it) replaces the row.
      if (this.pending.includes(entry)) {
        entry.state = "sent";
        this.publish();
      }
      // The echo comes with the session's stream when one is followed (a cloud session); a local server's is read.
      if (!this.unfollow) this.requestTail();
    };
    const done = this.sends.then(run);
    // A refused message does not hold back the ones after it.
    this.sends = done.catch(() => {});
    return done;
  }

  private awaitReply() {
    this.awaitingUntil = Date.now() + AWAIT_REPLY_MS;
    this.awaitingAfter = Number.POSITIVE_INFINITY;
    clearTimeout(this.awaitTimer);
    this.awaitTimer = setTimeout(() => this.stopAwaiting(true), AWAIT_REPLY_MS);
  }

  private stopAwaiting(publish = false) {
    if (!this.awaitingUntil) return;
    this.awaitingUntil = 0;
    clearTimeout(this.awaitTimer);
    if (publish) this.publish();
  }

  async answerQuestion(response: QuestionSubmission): Promise<void> {
    await this.api.answerQuestion(this.dorkId, response);
    this.requestTail();
  }

  private enqueue(job: () => Promise<void>) {
    this.chain = this.chain.then(job, job);
  }

  /** Shares the initial read between prefetch, its first subscribers and the cloud stream. */
  loadInitial(): Promise<SessionCursor | undefined> {
    if (this.started) return Promise.resolve(this.initialCursor);
    return (this.initialRead ??= this.readInitial());
  }

  private async readInitial() {
    try {
      const page = await this.api.events(this.dorkId, { limit: this.pageSize });
      this.started = true;
      this.initialCursor = page.resume;
      this.hasMore = page.hasMore;
      if (this.seeded) this.replaceSeed(page.events);
      else this.upsert(page.events);
      this.error = undefined;
      this.failures = 0;
    } catch (e) {
      this.fail(e);
    } finally {
      this.initialRead = undefined;
      this.publish();
    }
    return this.initialCursor;
  }

  private async tail() {
    if (!this.started) {
      await this.loadInitial();
      return;
    }
    try {
      // `after` is exclusive; start one below the newest seq so a message that grew in place is re-read.
      let after = Math.max(0, this.folded.lastSeq - 1);
      for (;;) {
        const page = await this.api.events(this.dorkId, { after, limit: 200 });
        this.upsert(page.events);
        const last = page.events.at(-1)?.seq;
        if (!page.hasMore || last === undefined || last <= after) break;
        after = last;
      }
      this.error = undefined;
      this.failures = 0;
    } catch (e) {
      this.fail(e);
    }
    this.publish();
  }

  /** Folds the first read from scratch in place of the kept page, keeping the shown blocks it did not change. */
  private replaceSeed(events: ClientEvent[]) {
    const shown = this.folded;
    this.seeded = false;
    this.bySeq.clear();
    this.oldest = Number.POSITIVE_INFINITY;
    this.folded = this.beforeLast = emptyView();
    this.upsert(events);
    this.folded = keepUnchanged(shown, this.folded);
  }

  private failOlder(e: unknown) {
    this.olderError = e instanceof ApiError ? e : new ApiError(0, { code: "failed", message: "Something went wrong" });
    if (this.olderError.status === 401) this.onUnauthorized();
    else if (this.listeners.size > 0 && !this.olderRetryTimer) {
      this.olderRetryTimer = setTimeout(
        () => {
          this.olderRetryTimer = undefined;
          this.loadMore();
        },
        this.retryDelay(this.olderFailures++),
      );
    }
  }

  private fail(e: unknown) {
    this.error = e instanceof ApiError ? e : new ApiError(0, { code: "failed", message: "Something went wrong" });
    if (this.error.status === 401) this.onUnauthorized();
    else if (this.listeners.size > 0 && !this.retryTimer) {
      this.retryTimer = setTimeout(
        () => {
          this.retryTimer = undefined;
          this.requestTail();
        },
        this.retryDelay(this.failures++),
      );
    }
  }

  /** A new row: the server's copy of a message sent from here replaces its optimistic row, and the agent's first row ends the wait. */
  private confirm(e: ClientEvent) {
    if (e.type !== "user_message") {
      if (e.seq > this.awaitingAfter) this.stopAwaiting(); // the agent's turn has begun
      return;
    }
    // Found by its client id (or, from a server that does not echo one, by its text); the row keeps the optimistic one's key.
    const byCid = e.cid ? this.pending.findIndex((p) => p.cid === e.cid) : -1;
    const i = byCid >= 0 ? byCid : this.pending.findIndex((p) => (!e.cid || !p.cid) && (p.sent ?? p.text).trim() === e.text.trim());
    if (i < 0) return;
    const [mine] = this.pending.splice(i, 1);
    this.keys.set(`u${e.seq}`, mine!.id);
    if (this.awaitingUntil) this.awaitingAfter = e.seq;
  }

  /** Drops optimistic initial prompts once any real transcript blocks or older pages exist so they can never stick at the bottom. */
  private dropInitial() {
    if (this.folded.blocks.length > 0 || this.hasMore) {
      this.pending = this.pending.filter((p) => !p.initial);
    }
  }

  private upsert(events: ClientEvent[]) {
    const ordered = [...events].sort((a, b) => a.seq - b.seq);
    let refold = false;
    // New rows past the folded view, folded together after the loop: one copy of the blocks per batch, not one per row.
    const fresh: ClientEvent[] = [];
    for (const e of ordered) {
      const known = this.bySeq.get(e.seq);
      // The tail re-reads the newest row every time: unchanged, it changes nothing.
      if (known && sameEvent(known, e)) continue;
      this.bySeq.set(e.seq, e);
      this.oldest = Math.min(this.oldest, e.seq);
      if (!known) this.confirm(e);
      if (e.seq > (fresh.at(-1)?.seq ?? this.folded.lastSeq)) fresh.push(e);
      else if (!refold && !fresh.length && e.seq === this.folded.lastSeq && this.beforeLast.lastSeq < e.seq) {
        this.folded = fold(this.beforeLast, e); // the newest row grew in place: re-apply just it
      } else refold = true; // an older page, or an older row rewritten
    }
    const last = fresh.pop();
    if (!refold && last) {
      this.beforeLast = fresh.length ? foldMany(this.folded, fresh) : this.folded;
      this.folded = fold(this.beforeLast, last);
    }
    if (refold) {
      const all = [...this.bySeq.values()].sort((a, b) => a.seq - b.seq);
      const last = all.pop();
      this.beforeLast = foldHistory(all);
      const next = last ? fold(this.beforeLast, last) : this.beforeLast;
      this.folded = keepUnchanged(this.folded, next);
    }
    this.dropInitial();
  }

  private readonly keyedBlocks = new WeakMap<object, Block>();
  /** The confirmed block with its optimistic row's key, the same copy every time. */
  private keyed(b: Extract<Block, { kind: "user" }>): Block {
    let k = this.keyedBlocks.get(b);
    if (!k) this.keyedBlocks.set(b, (k = { ...b, key: this.keys.get(b.id) }));
    return k;
  }

  private publish() {
    let blocks = this.folded.blocks;
    if (this.keys.size) blocks = blocks.map((b) => (b.kind === "user" && this.keys.has(b.id) && b.key === undefined ? this.keyed(b) : b));
    if (this.pending.length) blocks = [...blocks, ...this.pending.map((p) => ({ kind: "user" as const, id: p.id, key: p.id, text: p.text, at: p.at, send: p.state }))];
    const view: DorkView = blocks === this.folded.blocks ? this.folded : { ...this.folded, blocks };
    const awaitingReply = this.awaitingUntil > Date.now() && !this.pending.some((p) => p.state === "failed");
    const error = this.error ?? this.olderError;
    this.state = { view, awaitingReply, loading: !this.started && !this.seeded && !this.pending.length && !error, canLoadMore: this.hasMore, loadingMore: this.loadingMore, error };
    for (const l of [...this.listeners]) l();
  }
}
