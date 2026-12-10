import { emptyView, fold, foldHistory, foldMany, type ClientEvent, type DorkView, type QuestionSubmission } from "@dorks/shared";
import type { Api } from "./http.ts";
import { ApiError } from "./http.ts";
import type { SessionCursor } from "./cloud-live.ts";
import type { Store } from "./store.ts";

export interface EventsState {
  /** The folded transcript, with not-yet-confirmed sends appended as user blocks. */
  view: DorkView;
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

const EMPTY: EventsState = { view: emptyView(), loading: true, canLoadMore: false, loadingMore: false, error: undefined };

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
  private pending: { id: string; text: string }[] = [];
  private pendingCounter = 0;
  private oldest = Number.POSITIVE_INFINITY;
  private hasMore = false;
  private started = false;
  /** What the feed shows is a page kept from an earlier visit (`seed`), until the first read replaces it. */
  private seeded = false;
  private initialRead: Promise<SessionCursor | undefined> | undefined;
  private initialCursor: SessionCursor | undefined;
  private loadingMore = false;
  private error: ApiError | undefined;
  private chain: Promise<void> = Promise.resolve();
  private tailQueued = false;
  private failures = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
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

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    this.idleSince = undefined;
    if (this.listeners.size === 1) {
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

  /** Events pushed by the live stream (rows as `GET /events` serves them): folded in turn with the reads, after any read in flight. */
  ingest(events: ClientEvent[]) {
    if (!events.length) return;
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

  loadMore() {
    if (!this.started || !this.hasMore || this.loadingMore) return;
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
      this.error = undefined;
    } catch (e) {
      this.fail(e);
    } finally {
      this.loadingMore = false;
      this.publish();
    }
  }

  /**
   * Shows a message the server already has but the transcript will carry only once the agent reads it (a cloud session's first
   * message, while its box starts). The transcript's own row replaces it.
   */
  show(text: string) {
    if (this.pending.some((p) => p.text === text)) return;
    this.pending.push({ id: `pending-${this.pendingCounter++}`, text });
    this.publish();
  }

  /** Sends a message and shows it at once; if the server refuses, the optimistic row is removed and the error is rethrown. */
  async send(text: string): Promise<void> {
    const entry = { id: `pending-${this.pendingCounter++}`, text };
    this.pending.push(entry);
    this.publish();
    try {
      await this.api.sendMessage(this.dorkId, text);
    } catch (e) {
      this.pending = this.pending.filter((p) => p !== entry);
      this.publish();
      throw e;
    }
    this.requestTail();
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
      if (e.type === "user_message" && !known) {
        const i = this.pending.findIndex((p) => p.text.trim() === e.text.trim());
        if (i >= 0) this.pending.splice(i, 1); // the server has it now: the confirmed row replaces the optimistic one
      }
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
  }

  private publish() {
    const view: DorkView = this.pending.length ? { ...this.folded, blocks: [...this.folded.blocks, ...this.pending.map((p) => ({ kind: "user" as const, id: p.id, text: p.text }))] } : this.folded;
    this.state = { view, loading: !this.started && !this.seeded && !this.error, canLoadMore: this.hasMore, loadingMore: this.loadingMore, error: this.error };
    for (const l of [...this.listeners]) l();
  }
}
