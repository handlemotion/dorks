import { describe, expect, it } from "vite-plus/test";
import type { ClientEvent } from "@dorks/shared";
import { EventsFeed } from "./events.ts";
import type { Api } from "./http.ts";

type Page = { events: ClientEvent[]; hasMore: boolean };
const DORK = "d1";
const user = (seq: number, text: string, cid?: string): ClientEvent => ({ type: "user_message", text, seq, dorkId: DORK, ts: seq, ...(cid ? { cid } : {}) });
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
});
