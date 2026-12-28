import { describe, expect, it } from "vite-plus/test";
import type { ClientEvent } from "@dorks/shared";
import { followSession, type SessionCursor } from "./cloud-live.ts";
import { EventsFeed } from "./events.ts";
import type { Api } from "./http.ts";

type Page = { events: ClientEvent[]; hasMore: boolean };
const DORK = "d1";
const user = (seq: number, text: string, cid?: string): ClientEvent => ({ type: "user_message", text, seq, dorkId: DORK, ts: seq, ...(cid ? { cid } : {}) });
const assistant = (seq: number, messageId: string, text: string): ClientEvent => ({ type: "assistant_message", messageId, text, seq, dorkId: DORK, ts: seq });
const status = (seq: number, state: "creating" | "working" | "idle"): ClientEvent => ({ type: "status", state, seq, dorkId: DORK, ts: seq });
const tick = () => new Promise((r) => setTimeout(r, 0));

/** A feed that follows a stream (as a cloud session's does), over an api whose reads and sends the test answers by hand. */
function followed() {
  const reads: { after?: number; resolve: (p: Page) => void }[] = [];
  const sends: { text: string; cid?: string; resolve: () => void; reject: (e: unknown) => void }[] = [];
  const api = {
    events: (_id: string, q: { after?: number } = {}) => new Promise<Page>((resolve) => reads.push({ after: q.after, resolve })),
    sendMessage: (_id: string, text: string, cid?: string) => new Promise<object>((resolve, reject) => sends.push({ text, cid, resolve: () => resolve({}), reject })),
  } as unknown as Api;
  const feed = new EventsFeed(
    api,
    DORK,
    40,
    () => {},
    () => 10,
    40,
    (f) => {
      void f.loadInitial();
      return () => {};
    },
  );
  const stop = feed.subscribe(() => {});
  const texts = () => feed.getSnapshot().view.blocks.flatMap((b) => (b.kind === "user" ? [b.text] : []));
  return { feed, reads, sends, stop, texts };
}

describe("a followed transcript", () => {
  it("folds the stream's rows in at once, also while a read is in flight", async () => {
    const { feed, reads, stop, texts } = followed();
    reads.shift()!.resolve({ events: [user(1000, "first")], hasMore: false });
    await tick();
    expect(texts()).toEqual(["first"]);

    feed.requestTail(); // a read the server is slow to answer
    await tick();
    expect(reads).toHaveLength(1);
    feed.ingest([user(2000, "second")]);
    expect(texts()).toEqual(["first", "second"]); // not behind the read

    // The read answers with the same rows: nothing is drawn twice.
    reads.shift()!.resolve({ events: [user(1000, "first"), user(2000, "second")], hasMore: false });
    await tick();
    expect(texts()).toEqual(["first", "second"]);
    stop();
  });

  it("keeps the stream's rows behind the first page until it is in", async () => {
    const { feed, reads, stop, texts } = followed();
    feed.ingest([user(2000, "second")]);
    expect(texts()).toEqual([]);
    reads.shift()!.resolve({ events: [user(1000, "first")], hasMore: false });
    await tick();
    await tick();
    expect(texts()).toEqual(["first", "second"]);
    stop();
  });

  it("does not read the transcript again after a send: the echo comes with the stream", async () => {
    const { feed, reads, sends, stop, texts } = followed();
    reads.shift()!.resolve({ events: [], hasMore: false });
    await tick();
    const sent = feed.send("hello");
    await tick();
    sends[0]!.resolve();
    await sent;
    await tick();
    expect(reads).toHaveLength(0);
    feed.ingest([user(1000, "hello", sends[0]!.cid)]);
    expect(texts()).toEqual(["hello"]);
    expect(feed.getSnapshot().view.blocks[0]!.id).toBe("u1000");
    stop();
  });

  it("moves a sent message from sending to sent on the server's answer, and to read when the agent's echo arrives", async () => {
    const { feed, reads, sends, stop } = followed();
    reads.shift()!.resolve({ events: [], hasMore: false });
    await tick();
    const mine = () => feed.getSnapshot().view.blocks.find((b) => b.kind === "user");
    const sent = feed.send("hello");
    expect(mine()).toMatchObject({ text: "hello", send: "sending" }); // clock: the server has not answered
    await tick();
    sends[0]!.resolve();
    await sent;
    expect(mine()).toMatchObject({ send: "sent" }); // one check: the server has it, the agent not yet
    feed.ingest([user(1000, "hello", sends[0]!.cid)]); // the bridge wrote the echo: the agent read it
    expect(mine()).toMatchObject({ id: "u1000", text: "hello" });
    expect(mine()).not.toHaveProperty("send"); // two checks
    stop();
  });

  it("marks a refused message failed, and only that one", async () => {
    const { feed, reads, sends, stop } = followed();
    reads.shift()!.resolve({ events: [], hasMore: false });
    await tick();
    const sent = feed.send("nope");
    await tick();
    sends[0]!.reject(new Error("offline"));
    await sent.catch(() => {});
    expect(feed.getSnapshot().view.blocks.find((b) => b.kind === "user")).toMatchObject({ send: "failed" });
    stop();
  });

  it("shows a newly created chat's initial message immediately while its sandbox starts, then replaces it without duplicating", async () => {
    const { feed, reads, stop, texts } = followed();
    feed.show("Fix the iOS model picker");
    expect(feed.getSnapshot().loading).toBe(false);
    expect(texts()).toEqual(["Fix the iOS model picker"]);
    // Server returns empty events while the cloud box is still starting up: the optimistic message stays visible.
    reads.shift()!.resolve({ events: [], hasMore: false });
    await tick();
    expect(texts()).toEqual(["Fix the iOS model picker"]);
    const pendingKey = feed.getSnapshot().view.blocks[0]!.id;
    // Once the bridge echoes the first message, it replaces the pending row cleanly and keeps its key.
    feed.ingest([user(1000, "Fix the iOS model picker")]);
    expect(texts()).toEqual(["Fix the iOS model picker"]);
    expect(feed.getSnapshot().view.blocks[0]).toMatchObject({ id: "u1000", key: pendingKey });
    // Calling show() again after the real event arrived does not duplicate it.
    feed.show("Fix the iOS model picker");
    expect(texts()).toEqual(["Fix the iOS model picker"]);
    stop();
  });

  it("recovers history after a failed initial read in followSession instead of saving a tail-only cursor", async () => {
    let fail = true;
    let savedCursor: SessionCursor | null = null;
    const enc = new TextEncoder();
    const api = {
      events: async () => {
        if (fail) throw new Error("timeout");
        return { events: [user(1000, "past prompt")], hasMore: false, resume: { seq: 1, bseq: 1 } };
      },
      sendMessage: async () => ({}),
    } as unknown as Api;
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/read-token")) {
        return new Response(JSON.stringify({ token: "t", url: "https://b.s2.dev/v1/streams/s/records", expiresAt: Date.now() + 600_000 }), { status: 200 });
      }
      if (url.endsWith("/tail")) {
        return new Response(JSON.stringify({ tail: { seq_num: 10 } }), { status: 200 });
      }
      // SSE stream emits one live status event if connected
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          const rec = {
            seq_num: 10,
            timestamp: Date.now(),
            headers: [
              ["k", "ev"],
              ["b", "10"],
              ["c", "0"],
            ],
            body: JSON.stringify([{ type: "status", state: "working" }]),
          };
          c.enqueue(enc.encode(`event: batch\ndata: ${JSON.stringify({ records: [rec] })}\n\n`));
          init?.signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
        },
      });
      return new Response(body, { status: 200 });
    }) as typeof fetch;

    const feed = new EventsFeed(
      api,
      DORK,
      40,
      () => {},
      () => 15,
      40,
      (f) =>
        followSession({
          cloud: { realtimeUrl: "https://cloud.test/realtime" },
          fetch: fakeFetch,
          backoff: () => 15,
          dorkId: DORK,
          cursor: savedCursor,
          hasInitial: () => f.hasStarted,
          loadInitial: () => f.loadInitial(),
          catchUp: () => f.requestTail(),
          onEvents: (events, cursor) => {
            savedCursor = cursor;
            f.ingest(events);
          },
          onUnauthorized: () => {},
        }),
    );

    const stop1 = feed.subscribe(() => {});
    // Wait briefly for first (failing) loadInitial + tail-cursor SSE emission while REST is failing
    await new Promise((r) => setTimeout(r, 40));
    // User switches away before REST recovers, then REST recovers and user opens the chat again
    stop1();
    fail = false;

    const stop2 = feed.subscribe(() => {});
    for (let i = 0; i < 40; i++) {
      if (feed.getSnapshot().view.blocks.some((b) => b.kind === "user" && b.text === "past prompt")) break;
      await new Promise((r) => setTimeout(r, 15));
    }
    expect(feed.getSnapshot().view.blocks.some((b) => b.kind === "user" && b.text === "past prompt")).toBe(true);
    stop2();
  });

  it("retries immediately when subscribing after a background prefetch failed", async () => {
    let attempts = 0;
    const api = {
      events: async () => {
        attempts++;
        if (attempts === 1) throw new Error("network");
        return { events: [user(1000, "recovered")], hasMore: false };
      },
      sendMessage: async () => ({}),
    } as unknown as Api;
    const feed = new EventsFeed(
      api,
      DORK,
      40,
      () => {},
      () => 10,
      40,
    );
    feed.prefetch();
    await new Promise((r) => setTimeout(r, 20));
    expect(attempts).toBe(1);
    expect(feed.getSnapshot().error).toBeDefined();
    // Subscribing must recover the transcript instead of staying stuck in error/empty state
    const stop = feed.subscribe(() => {});
    expect(feed.getSnapshot().loading).toBe(true);
    for (let i = 0; i < 20; i++) {
      if (feed.getSnapshot().view.blocks.length > 0) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(feed.getSnapshot().view.blocks.some((b) => b.kind === "user" && b.text === "recovered")).toBe(true);
    stop();
  });

  it("drops an initial show() message once a newer page loads without it, and ignores show() on non-empty chats", async () => {
    const { feed, reads, stop, texts } = followed();
    feed.show("50 line prompt from start of chat");
    expect(texts()).toEqual(["50 line prompt from start of chat"]);

    // Chat already grew past the initial page: newest page has later messages and hasMore: true.
    reads.shift()!.resolve({
      events: [user(50_000, "Unrelated dictation question"), assistant(51_000, "m51", "Checking models now.")],
      hasMore: true,
    });
    await tick();
    expect(texts()).toEqual(["Unrelated dictation question"]);

    // Re-calling show() (e.g. when returning to the chat with a stale pending cache) must not stick it at the bottom.
    feed.show("50 line prompt from start of chat");
    expect(texts()).toEqual(["Unrelated dictation question"]);
    stop();
  });

  it("keeps an initial show() message when only status events exist, and preserves real send() rows when dropping initial", async () => {
    const { feed, reads, sends, stop, texts } = followed();
    feed.show("Initial prompt");
    reads.shift()!.resolve({ events: [status(1000, "creating")], hasMore: false });
    await tick();
    expect(texts()).toEqual(["Initial prompt"]);

    // User queues a follow-up send before the initial prompt is echoed.
    const sent = feed.send("Follow-up message");
    await tick();
    sends[0]!.resolve();
    await sent;
    expect(texts()).toEqual(["Initial prompt", "Follow-up message"]);

    // Real transcript arrives with different text for the first message: initial drops, real send stays until echoed.
    feed.ingest([user(2000, "Initial prompt (normalized)")]);
    expect(texts()).toEqual(["Initial prompt (normalized)", "Follow-up message"]);

    feed.ingest([user(3000, "Follow-up message", sends[0]!.cid)]);
    expect(texts()).toEqual(["Initial prompt (normalized)", "Follow-up message"]);
    stop();
  });

  it("drops an initial show() message when cached page events are seeded, and ignores show() after seed()", () => {
    const api = { events: () => new Promise<Page>(() => {}) } as unknown as Api;
    const feed = new EventsFeed(
      api,
      DORK,
      40,
      () => {},
      () => 10,
      40,
    );
    const texts = () => feed.getSnapshot().view.blocks.flatMap((b) => (b.kind === "user" ? [b.text] : []));

    feed.show("Old initial prompt");
    expect(texts()).toEqual(["Old initial prompt"]);
    feed.seed([user(40_000, "Recent question"), assistant(41_000, "m41", "Recent answer")]);
    expect(texts()).toEqual(["Recent question"]);
    feed.show("Old initial prompt");
    expect(texts()).toEqual(["Recent question"]);
  });

  it("keeps older-page error and backs off when loadMore fails while tail reads succeed", async () => {
    const calls: { before?: number; after?: number }[] = [];
    const delays: number[] = [];
    let olderCalls = 0;
    const api = {
      events: async (_id: string, q: { before?: number; after?: number } = {}) => {
        calls.push({ before: q.before, after: q.after });
        if (q.before !== undefined) {
          olderCalls++;
          if (olderCalls <= 2) throw new Error("boom");
          return { events: [user(1000, "older")], hasMore: false };
        }
        return { events: [user(5000, "newest")], hasMore: true };
      },
      sendMessage: async () => ({}),
    } as unknown as Api;
    const feed = new EventsFeed(
      api,
      DORK,
      40,
      () => {},
      (n) => {
        delays.push(n);
        return 25;
      },
      40,
      (f) => {
        void f.loadInitial();
        return () => {};
      },
    );
    const stop = feed.subscribe(() => {});
    await tick();
    expect(feed.getSnapshot().canLoadMore).toBe(true);

    feed.loadMore();
    await tick();
    expect(feed.getSnapshot().error).toBeDefined();
    expect(delays).toEqual([0]);

    // A succeeding tail read must not clear the older-page error or reset its retry backoff.
    await feed.refresh();
    expect(feed.getSnapshot().error).toBeDefined();

    // First scheduled retry fails with attempt index 1 (backed off), second succeeds.
    await new Promise((r) => setTimeout(r, 40));
    expect(delays).toEqual([0, 1]);
    expect(feed.getSnapshot().error).toBeDefined();

    await new Promise((r) => setTimeout(r, 40));
    expect(feed.getSnapshot().error).toBeUndefined();
    expect(feed.getSnapshot().canLoadMore).toBe(false);
    expect(feed.getSnapshot().view.blocks.flatMap((b) => (b.kind === "user" ? [b.text] : []))).toEqual(["older", "newest"]);
    stop();
  });
});
