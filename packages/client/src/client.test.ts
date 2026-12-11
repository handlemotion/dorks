import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { toAppError } from "@dorks/shared";
import { createApi, deviceContext } from "./http.ts";
import { createClient, type DorksClient } from "./client.ts";
import { createSseParser } from "./live.ts";
import { startMockServer, type MockServer } from "./mock-server.ts";

async function waitFor<T>(fn: () => T | undefined | false, what: string, ms = 3000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timeout: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

let server: MockServer;
let client: DorksClient | undefined;
const unsubs: (() => void)[] = [];
const watch = <T extends { subscribe(l: () => void): () => void }>(store: T): T => {
  unsubs.push(store.subscribe(() => {}));
  return store;
};

beforeEach(async () => {
  server = await startMockServer({ configured: true, tick: 15 });
});
afterEach(async () => {
  for (const u of unsubs.splice(0)) u();
  client?.close();
  client = undefined;
  await server.close();
});

const connect = (over: Partial<Parameters<typeof createClient>[0]> = {}) => {
  client = createClient({ baseUrl: server.url, token: server.token, pageSize: 40, retryDelay: () => 20, ...over });
  client.start();
  return client;
};

describe("sse parser", () => {
  it("joins chunks, handles CRLF, ignores comments", () => {
    const got: string[] = [];
    const feed = createSseParser((d) => got.push(d));
    feed('data: {"t":"hel');
    feed('lo"}\n\n: ping\n\ndata: {"t":"do');
    feed('rks"}\r\n\r\n');
    feed("data: a\ndata: b\n\n");
    expect(got).toEqual(['{"t":"hello"}', '{"t":"dorks"}', "a\nb"]);
  });
});

describe("live stream", () => {
  it("reconnects after a drop and refetches everything it shows", async () => {
    const c = connect();
    const dorks = watch(c.dorks(false));
    await waitFor(() => c.connectionStore.getSnapshot().live === "live" && dorks.getSnapshot().status === "ready", "live");
    server.dropLive();
    const { id } = await c.api.createDork({ repo: "acme/demo", message: "x" }); // the invalidation may fall in the gap; hello must recover it
    await waitFor(() => dorks.getSnapshot().data?.some((d) => d.id === id), "listed after reconnect");
    await waitFor(() => c.connectionStore.getSnapshot().live === "live", "live again");
  });
});

describe("live stream holders", () => {
  it("stays open while anyone holds it: one holder letting go never closes it under another", async () => {
    client = createClient({ baseUrl: server.url, token: server.token, pageSize: 40, retryDelay: () => 20 });
    const c = client;
    const place = c.start(); // the cloud place, watching the home server while it resolves
    const screen = c.start(); // the screen's DorksProvider, mounted before the place lets go
    place();
    place(); // a second release of the same hold changes nothing
    const dorks = watch(c.dorks(false));
    await waitFor(() => c.connectionStore.getSnapshot().live === "live" && dorks.getSnapshot().status === "ready", "live");
    const { id } = await c.api.createDork({ repo: "acme/demo", message: "x" }); // only the stream can tell the list about it
    await waitFor(() => dorks.getSnapshot().data?.some((d) => d.id === id), "listed through the live stream");
    screen();
    expect(c.connectionStore.getSnapshot().live).toBe("connecting"); // closed with the last holder, and says so
  });
});

describe("composer queue", () => {
  it.each([true, false])("refreshes a stale queue after taking an already released item (send=%s)", async (send) => {
    // No live stream, so the queue row stays stale until the action refreshes it.
    const c = (client = createClient({ baseUrl: server.url, token: server.token }));
    const { id } = await c.api.createDork({ repo: "acme/demo", message: "Check login" });
    expect(await c.api.queueMessage(id, "Check the changelog")).toEqual({ queued: true });
    const dork = watch(c.dork(id));
    const item = await waitFor(() => dork.getSnapshot().data?.queue?.[0], "queued message");
    await c.api.removeQueued(id, item.id);

    expect(dork.getSnapshot().data?.queue).toHaveLength(1);
    expect(await c.actions.takeQueued(id, item.id, send)).toBe(false);
    await waitFor(() => dork.getSnapshot().data?.queue?.length === 0, "queue refreshed");
    await expect(c.actions.takeQueued("missing-session", item.id, send)).rejects.toMatchObject({ status: 404 });
  });
});

describe("a new dork's model and face", () => {
  it("stores the model and the face seed it was created with, and shows them on the dork", async () => {
    const c = connect();
    const created = await c.actions.createDork({ mode: "nerd", title: "Launch", message: "hi", model: "sonnet", faceSeed: "ab12cd34" });
    expect(created.model).toBe("sonnet");
    const dork = await c.api.getDork(created.id);
    expect(dork).toMatchObject({ model: "sonnet", faceSeed: "ab12cd34", title: "Launch" });
  });

  it("starts a Claude dork with no model named on Opus", async () => {
    const c = connect();
    const created = await c.actions.createDork({ mode: "nerd", message: "hi" });
    expect(created.model).toBe("opus");
    expect(await c.api.getDork(created.id)).toMatchObject({ model: "opus", agentModel: "claude-opus-5-5" });
  });

  it("refuses a model outside the known list, and a face seed that is not URL-safe, with a clear error", async () => {
    const c = connect();
    await expect(c.actions.createDork({ mode: "nerd", message: "hi", model: "gpt-9" })).rejects.toThrow(/model must be one of opus, fable, sonnet, haiku/);
    await expect(c.actions.createDork({ mode: "nerd", message: "hi", faceSeed: "a b/c" })).rejects.toThrow(/faceSeed must be/);
  });

  it("leaves the face to the dork's id when none was sent", async () => {
    const c = connect();
    const { id } = await c.actions.createDork({ mode: "nerd", message: "hi" });
    expect((await c.api.getDork(id)).faceSeed).toBeUndefined();
  });
});

describe("pi dorks", () => {
  it("are refused where the server does not offer them", async () => {
    const c = connect();
    expect((await c.api.getSettings()).piAvailable).toBeUndefined();
    await expect(c.actions.createDork({ mode: "nerd", message: "hi", provider: "pi" })).rejects.toThrow(/not on for this team/);
  });

  it("start as a nerd with no repository where the server offers them", async () => {
    await server.close();
    server = await startMockServer({ configured: true, tick: 15, pi: true });
    const c = connect();
    expect((await c.api.getSettings()).piAvailable).toBe(true);
    const { id } = await c.actions.createDork({ mode: "nerd", title: "Pi", message: "hi", provider: "pi" });
    expect(await c.api.getDork(id)).toMatchObject({ provider: "pi", mode: "nerd", repo: "" });
    await expect(c.actions.createDork({ mode: "code", repo: "acme/demo", message: "hi", provider: "pi" })).rejects.toThrow(/no repository/);
  });
});

describe("events feed", () => {
  const settled = (c: DorksClient, id: string) =>
    waitFor(() => {
      const s = c.events(id).getSnapshot();
      return !s.loading && s.view.state === "idle" && s.view;
    }, "transcript settled");

  it("tails a whole turn into the folded transcript, including a message that grows in place", async () => {
    const c = connect();
    const { id } = await c.actions.createDork({ repo: "acme/demo", message: "fix the bug", provider: "codex" });
    watch(c.events(id));
    const view = await settled(c, id);
    expect(view.blocks.map((b) => b.kind)).toEqual(["user", "assistant", "tool", "tool", "assistant", "turn"]);
    const a = view.blocks.at(-2);
    expect(a).toMatchObject({ kind: "assistant", streaming: false, final: true }); // named by the turn's finalMessageId
    expect((a as { text: string }).text).toContain("Done: fix the bug");
    expect(view.blocks[1]).toMatchObject({ kind: "assistant" });
    expect((view.blocks[1] as { final?: boolean }).final).toBeUndefined(); // a progress message stays work
    expect(view.blocks[2]).toMatchObject({ kind: "tool", status: "ok" });
  });

  it("opens on a kept page, then swaps in the first read, keeping the blocks it did not change", async () => {
    const dork = await createIdleDork();
    const c = connect();
    const page = await c.api.events(dork, { limit: 40 });
    const user = page.events.find((e) => e.type === "user_message")!;
    const ghost = { ...user, seq: 9999, text: "only in the kept page" }; // a row the server no longer serves
    const feed = c.events(dork);
    feed.seed([...page.events, ghost]);
    const kept = feed.getSnapshot();
    expect(kept.loading).toBe(false);
    expect(kept.view.blocks.some((b) => b.kind === "user" && b.text === ghost.text)).toBe(true);
    server.append(dork, { type: "assistant_delta", messageId: "m-new", text: "new since" });
    watch(feed);
    await waitFor(() => feed.getSnapshot().view.blocks.some((b) => b.kind === "assistant" && b.text === "new since"), "first read");
    const blocks = feed.getSnapshot().view.blocks;
    expect(blocks.some((b) => b.kind === "user" && b.text === ghost.text)).toBe(false);
    const same = kept.view.blocks.filter((b) => !(b.kind === "user" && b.text === ghost.text));
    expect(same.length).toBeGreaterThan(0);
    expect(same.every((b) => blocks.includes(b))).toBe(true);
  });

  it("re-reads a row rewritten in place (same seq)", async () => {
    const dork = await createIdleDork();
    const c = connect();
    watch(c.events(dork));
    await waitFor(() => !c.events(dork).getSnapshot().loading, "first page");
    const seq = server.append(dork, { type: "assistant_delta", messageId: "m-x", text: "abc" }).seq;
    await waitFor(
      () =>
        c
          .events(dork)
          .getSnapshot()
          .view.blocks.some((b) => b.kind === "assistant" && b.text === "abc"),
      "partial shown",
    );
    const earlier = c.events(dork).getSnapshot().view.blocks.slice(0, -1);
    server.rewrite(dork, seq, { text: "abcdef" });
    await waitFor(
      () =>
        c
          .events(dork)
          .getSnapshot()
          .view.blocks.some((b) => b.kind === "assistant" && b.text === "abcdef"),
      "grown in place",
    );
    expect(
      c
        .events(dork)
        .getSnapshot()
        .view.blocks.filter((b) => b.kind === "assistant" && b.id === "m-x"),
    ).toHaveLength(1);
    // Only the grown row is new: the blocks before it are the same objects.
    expect(earlier.every((b, n) => c.events(dork).getSnapshot().view.blocks[n] === b)).toBe(true);
  });

  it("keeps following the open chat while WebKit reports the focused window hidden", async () => {
    // The desktop shell's WebKit can go on saying `hidden` after its window shows again; the open chat froze until a reload (#229).
    const g = globalThis as { document?: unknown };
    const had = "document" in g;
    const before = g.document;
    g.document = { visibilityState: "hidden", hasFocus: () => true, addEventListener() {}, removeEventListener() {} };
    try {
      const dork = await createIdleDork();
      const c = connect();
      const feed = watch(c.events(dork));
      await waitFor(() => !feed.getSnapshot().loading, "first page");
      server.append(dork, { type: "assistant_delta", messageId: "m-h", text: "still live" });
      await waitFor(() => feed.getSnapshot().view.blocks.some((b) => b.kind === "assistant" && b.text === "still live"), "followed while reported hidden", 1000);
    } finally {
      if (had) g.document = before;
      else delete g.document;
    }
  });

  it("pages older history in on demand", async () => {
    const dork = await createIdleDork();
    for (let i = 0; i < 120; i++) server.append(dork, { type: "user_message", text: `m${i}` });
    const c = connect();
    const feed = watch(c.events(dork));
    await waitFor(() => !feed.getSnapshot().loading, "first page");
    expect(feed.getSnapshot().canLoadMore).toBe(true);
    const first = feed.getSnapshot().view.blocks.length;
    expect(first).toBeLessThanOrEqual(40);
    for (let i = 0; i < 6 && feed.getSnapshot().canLoadMore; i++) {
      const shown = feed.getSnapshot().view.blocks;
      feed.loadMore();
      await waitFor(() => !feed.getSnapshot().loadingMore && feed.getSnapshot().view.blocks.length > shown.length, "older page");
      // An older page keeps every block already shown as the same object, so the thread redraws only what the page added.
      expect(
        feed
          .getSnapshot()
          .view.blocks.slice(-shown.length)
          .every((b, n) => b === shown[n]),
      ).toBe(true);
    }
    expect(feed.getSnapshot().canLoadMore).toBe(false);
    const users = feed
      .getSnapshot()
      .view.blocks.filter((b) => b.kind === "user")
      .map((b) => (b as { text: string }).text);
    expect(users.filter((t) => /^m\d+$/.test(t))).toHaveLength(120);
    expect(new Set(feed.getSnapshot().view.blocks.map((b) => b.id)).size).toBe(feed.getSnapshot().view.blocks.length); // no duplicates
  });

  it("loads older history while a live tail read is still in flight", async () => {
    const dork = await createIdleDork();
    for (let i = 0; i < 10; i++) server.append(dork, { type: "user_message", text: `m${i}` });
    let tailStarted = false;
    let releaseTail = () => {};
    const heldTail = new Promise<void>((resolve) => {
      releaseTail = resolve;
    });
    const c = connect({
      pageSize: 4,
      fetch: async (url, init) => {
        if (new URL(String(url)).searchParams.has("after")) {
          tailStarted = true;
          await heldTail;
        }
        return fetch(url, init);
      },
    });
    const feed = watch(c.events(dork));
    await waitFor(() => feed.getSnapshot().canLoadMore, "newest page");
    try {
      feed.requestTail();
      await waitFor(() => tailStarted, "tail request started");
      feed.loadMore();
      const page = await waitFor(() => !feed.getSnapshot().loadingMore && feed.getSnapshot().view, "older page while tail is held", 400);
      expect(page.blocks).toContainEqual(expect.objectContaining({ text: "m0" }));
    } finally {
      releaseTail();
    }
  });

  it("shows a sent message immediately, then swaps in the confirmed row without duplicating it", async () => {
    const dork = await createIdleDork();
    const c = connect();
    const feed = watch(c.events(dork));
    await waitFor(() => !feed.getSnapshot().loading, "first page");
    const before = feed.getSnapshot().view.blocks.length;
    const sending = c.actions.sendMessage(dork, "second task");
    const optimistic = feed.getSnapshot().view.blocks.at(-1);
    expect(optimistic).toMatchObject({ kind: "user", text: "second task", send: "sending" }); // optimistic, before the server answered
    expect(feed.getSnapshot().awaitingReply).toBe(true);
    await sending;
    await waitFor(() => !feed.getSnapshot().view.blocks.some((b) => b.kind === "user" && b.send), "the echo");
    await waitFor(() => !feed.getSnapshot().awaitingReply, "the agent's turn");
    const users = feed.getSnapshot().view.blocks.filter((b) => b.kind === "user");
    const mine = users.filter((b) => b.text === "second task");
    expect(mine).toHaveLength(1);
    // The transcript's row, keyed as the optimistic one was: the bubble is not drawn again.
    expect(mine[0]).toMatchObject({ key: optimistic!.id });
    expect(mine[0]!.id).not.toBe(optimistic!.id);
    expect(mine[0]).not.toHaveProperty("send");
    expect(feed.getSnapshot().awaitingReply).toBe(false);
    expect(feed.getSnapshot().view.blocks.length).toBeGreaterThan(before);
  });

  it("sends messages written in a row in that order, each once", async () => {
    const dork = await createIdleDork();
    const c = connect();
    const feed = watch(c.events(dork));
    await waitFor(() => !feed.getSnapshot().loading, "first page");
    await Promise.all(["one", "two", "three"].map((t) => c.actions.sendMessage(dork, t)));
    const sent = () => server.dorks.get(dork)!.events.flatMap((e) => (e.type === "user_message" && ["one", "two", "three"].includes(e.text) ? [e.text] : []));
    await waitFor(() => sent().length === 3, "all three sent");
    expect(sent()).toEqual(["one", "two", "three"]);
  });

  it("queues a message written right after a send behind it, never ahead of it", async () => {
    const dork = await createIdleDork();
    // The send is slow to reach the server: a queue request racing it would find the session idle and go first.
    const c = connect({
      fetch: async (url, init) => {
        if (String(url).endsWith("/messages")) await new Promise((r) => setTimeout(r, 150));
        return fetch(url, init);
      },
    });
    const feed = watch(c.events(dork));
    await waitFor(() => !feed.getSnapshot().loading, "first page");
    const sending = c.actions.sendMessage(dork, "run the tests");
    expect(await c.actions.queueMessage(dork, "then update the changelog")).toBe(true);
    await sending;
    const said = server.dorks.get(dork)!.events.flatMap((e) => (e.type === "user_message" && e.text !== "start" ? [e.text] : []));
    expect(said).toEqual(["run the tests"]);
    expect(server.dorks.get(dork)!.queue?.map((q) => q.text)).toEqual(["then update the changelog"]);
  });

  it("keeps a refused message in the thread, failed, to retry or delete", async () => {
    const dork = await createIdleDork();
    await connectAndArchive(dork);
    const c = connect();
    const feed = watch(c.events(dork));
    await waitFor(() => !feed.getSnapshot().loading, "first page");
    const before = feed.getSnapshot().view.blocks.length;
    const err = await c.actions.sendMessage(dork, "too late").catch((e) => e);
    expect(toAppError(err).code).toBe("archived");
    const failed = feed.getSnapshot().view.blocks.at(-1)!;
    expect(failed).toMatchObject({ kind: "user", text: "too late", send: "failed" });
    expect(feed.getSnapshot().awaitingReply).toBe(false);

    // Unarchived, Retry sends it once and the transcript's row replaces it.
    await createApi({ baseUrl: server.url, token: server.token }).setArchived(dork, false);
    await feed.retry(failed.id);
    await waitFor(() => !feed.getSnapshot().view.blocks.some((b) => b.kind === "user" && b.send), "retried row confirmed");
    expect(feed.getSnapshot().view.blocks.filter((b) => b.kind === "user" && b.text === "too late")).toHaveLength(1);

    // Delete drops a failed one and hands its text back.
    await connectAndArchive(dork);
    await c.actions.sendMessage(dork, "dropped").catch(() => {});
    const dropped = feed.getSnapshot().view.blocks.at(-1)!;
    expect(feed.discard(dropped.id)).toBe("dropped");
    expect(feed.getSnapshot().view.blocks.some((b) => b.id === dropped.id)).toBe(false);
    expect(feed.getSnapshot().view.blocks.length).toBeGreaterThan(before);
  });

  async function createIdleDork() {
    const api = createApi({ baseUrl: server.url, token: server.token });
    const { id } = await api.createDork({ repo: "acme/demo", message: "start", provider: "codex" });
    await waitFor(() => server.dorks.get(id)?.state === "idle", "first turn done");
    return id;
  }
  async function connectAndArchive(id: string) {
    await createApi({ baseUrl: server.url, token: server.token }).setArchived(id, true);
  }
});

describe("message context", () => {
  const capture = (messageContext?: () => { timeZone?: string } | undefined) => {
    const bodies: unknown[] = [];
    const api = createApi({
      baseUrl: "http://dorks.test",
      token: "t",
      messageContext,
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(init?.body as string));
        return new Response("{}", { headers: { "content-type": "application/json" } });
      },
    });
    return { api, bodies };
  };

  it("sends this runtime's time zone and locale with a message by default", async () => {
    const { api, bodies } = capture();
    await api.sendMessage("d1", "what time is it?");
    expect(bodies).toEqual([{ text: "what time is it?", context: deviceContext() }]);
    expect(deviceContext()?.timeZone).toBeTruthy();
  });

  it("sends what the app provides, and the text alone when it provides nothing", async () => {
    const { api, bodies } = capture(() => ({ timeZone: "Europe/Berlin" }));
    await api.queueMessage("d1", "later");
    expect(bodies).toEqual([{ text: "later", context: { timeZone: "Europe/Berlin" } }]);
    const bare = capture(() => undefined);
    await bare.api.sendMessage("d1", "hi");
    expect(bare.bodies).toEqual([{ text: "hi" }]);
  });
});
