import { describe, expect, it } from "vite-plus/test";
import { S2 } from "./s2.ts";

/** A fetch whose first `drops` calls throw as workerd does when a pooled connection was closed, then answers 200 {}. */
function dropping(drops: number) {
  const calls: string[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    calls.push(`${init.method ?? "GET"} ${new URL(url).pathname}`);
    if (calls.length <= drops) throw Object.assign(new Error("Network connection lost."), { retryable: true });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  return { calls, s2: new S2({ token: "t", basin: "b", fetch: f }) };
}

describe("s2 requests on a dropped connection", () => {
  it("sends idempotent ones again: making sure of a stream, a read, an unconditional fence", async () => {
    const a = dropping(2);
    await a.s2.ensureStream("orgs/o/s/events", {});
    expect(a.calls).toEqual(Array(3).fill("PUT /v1/streams/orgs%2Fo%2Fs%2Fevents"));
    const b = dropping(1);
    await b.s2.checkTail("x");
    expect(b.calls).toHaveLength(2);
    const c = dropping(1);
    await c.s2.fence("x", "token");
    expect(c.calls).toHaveLength(2);
  });

  it("gives up after three tries", async () => {
    const a = dropping(3);
    await expect(a.s2.ensureStream("x", {})).rejects.toThrow("Network connection lost.");
    expect(a.calls).toHaveLength(3);
  });

  it("never sends an append, a conditional fence or a token issue twice: each could have landed", async () => {
    for (const run of [(s2: S2) => s2.append("x", [{ body: "a" }]), (s2: S2) => s2.fence("x", "new", { fencingToken: "old" }), (s2: S2) => s2.issueToken("id", {}, new Date())]) {
      const a = dropping(1);
      await expect(run(a.s2)).rejects.toThrow("Network connection lost.");
      expect(a.calls).toHaveLength(1);
    }
  });

  it("does not retry an aborted request", async () => {
    const a = dropping(1);
    const ctl = new AbortController();
    ctl.abort();
    await expect(a.s2.request("https://b.b.s2.dev/v1/streams/x/records/tail", { signal: ctl.signal })).rejects.toThrow();
    expect(a.calls).toHaveLength(1);
  });
});
