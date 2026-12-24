import { describe, expect, it } from "vite-plus/test";
import { keepSame, Query } from "./store.ts";

/** A Query whose reads the test answers one by one. */
function controlled() {
  const pending: ((v: string[]) => void)[] = [];
  const q = new Query<string[]>(() => new Promise((r) => pending.push(r)), { retryDelay: () => 10, onUnauthorized: () => {} });
  const answer = async (v: string[]) => {
    pending.shift()!(v);
    await new Promise((r) => setTimeout(r, 0));
  };
  return { q, answer, pending };
}

describe("optimistic writes", () => {
  it("survive a read that started before the server confirmed them, and give way to one that started after", async () => {
    const { q, answer, pending } = controlled();
    q.subscribe(() => {});
    await answer(["a", "b"]);
    const w = q.optimistic((rows) => rows.filter((r) => r !== "a")); // archive "a"
    expect(q.getSnapshot().data).toEqual(["b"]);
    q.invalidate(); // a live invalidation: this read may have been served before the write
    w.settle();
    await answer(["a", "b"]);
    expect(q.getSnapshot().data).toEqual(["b"]); // the stale read does not bring the row back
    q.invalidate(); // the client's own read after the write
    await answer(["b", "c"]);
    expect(q.getSnapshot().data).toEqual(["b", "c"]);
    q.invalidate();
    await answer(["a", "c"]); // restored elsewhere later: the patch is gone, the server's data shows as is
    expect(q.getSnapshot().data).toEqual(["a", "c"]);
    expect(pending).toHaveLength(0);
  });

  it("an invalidation during an unwatched prefetch is not lost to its answer", async () => {
    const { q, answer, pending } = controlled();
    q.prefetch();
    q.invalidate(); // a live change while the prefetch is in flight, nobody watching yet
    await answer(["old"]);
    q.subscribe(() => {}); // the chat opens within the freshness window
    expect(pending).toHaveLength(1); // still read again: the prefetch's answer predates the change
    await answer(["new"]);
    expect(q.getSnapshot().data).toEqual(["new"]);
  });

  it("are taken back when the server refuses them", async () => {
    const { q, answer } = controlled();
    q.subscribe(() => {});
    await answer(["a"]);
    const w = q.optimistic(() => []);
    expect(q.getSnapshot().data).toEqual([]);
    w.rollback();
    expect(q.getSnapshot().data).toEqual(["a"]);
  });

  it("with `until`, stay past newer reads until the server's data has the change", async () => {
    const { q, answer } = controlled();
    q.subscribe(() => {});
    await answer(["open"]);
    const w = q.optimistic(
      () => ["merged"],
      (rows) => rows[0] !== "open",
    );
    w.settle();
    q.invalidate();
    await answer(["open"]); // the poller has not seen the merge yet
    expect(q.getSnapshot().data).toEqual(["merged"]);
    q.invalidate();
    await answer(["merged"]);
    q.invalidate();
    await answer(["open"]); // dropped once recorded: a later change shows
    expect(q.getSnapshot().data).toEqual(["open"]);
  });
});

describe("a read that changed little", () => {
  const rows = () => [
    { id: "a", title: "A", prs: [{ number: 1 }] },
    { id: "b", title: "B", prs: [] as { number: number }[] },
  ];

  it("keeps the object of every row that says the same, wherever it moved", () => {
    const prev = rows();
    expect(keepSame(prev, rows())).toBe(prev);
    const [a, b] = rows();
    const next = keepSame(prev, [{ id: "c", title: "C", prs: [] }, { ...b!, title: "B2" }, a!]);
    expect(next.map((r) => r.title)).toEqual(["C", "B2", "A"]);
    expect(next[2]).toBe(prev[0]);
    expect(next[1]).not.toBe(prev[1]);
    expect(next[1]!.prs).toBe(prev[1]!.prs);
  });

  it("sees keys and rows that went away", () => {
    expect(keepSame<object>({ a: 1, b: undefined }, { a: 1 })).toEqual({ a: 1 });
    expect(keepSame<object>({ a: 1, b: undefined }, { a: 1, c: undefined })).toHaveProperty("c");
    expect(keepSame([1, 2], [1])).toEqual([1]);
    expect(keepSame<unknown>({ a: 1 }, null)).toBeNull();
  });

  it("tells no one when nothing changed", async () => {
    let title = "A";
    const q = new Query(async () => [{ id: "a", title }], { retryDelay: () => 10, onUnauthorized: () => {} });
    let calls = 0;
    q.subscribe(() => calls++);
    const settled = () => new Promise((r) => setTimeout(r, 0));
    await settled();
    expect(calls).toBe(1);
    q.invalidate();
    await settled();
    expect(calls).toBe(1);
    title = "A2";
    q.invalidate();
    await settled();
    expect(calls).toBe(2);
    expect(q.getSnapshot().data).toEqual([{ id: "a", title: "A2" }]);
  });
});
