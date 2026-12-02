import { describe, expect, it, vi } from "vite-plus/test";
import { uiApp } from "../src/http/ui";
import { startPhoneLink, type Dial } from "../src/services/phoneLink";
import { fakeFetch, harness } from "./harness";

// The relay link: the Mac pairs with the cloud relay, dials it, and runs relayed requests against its own UI API, only those
// services/team.ts lets through (test/team.test.ts).

const CLOUD = "https://relay.test";

type Sent = { t: string; id?: string; status?: number; data?: string };

function fakeRelay(autoOpen = true) {
  const r = { sent: [] as Sent[], dials: [] as { url: string; auth: string }[], sock: undefined as undefined | ReturnType<typeof makeSock> };
  function makeSock() {
    const s = {
      readyState: 0,
      onopen: null as ((e: unknown) => void) | null,
      onmessage: null as ((m: { data: unknown }) => void) | null,
      onclose: null as ((e: { code?: number }) => void) | null,
      onerror: null as ((e: unknown) => void) | null,
      send: (d: string) => void r.sent.push(JSON.parse(d) as Sent),
      close: () => void (s.readyState = 3),
      open() {
        s.readyState = 1;
        s.onopen?.({});
      },
      frame: (o: object) => s.onmessage?.({ data: JSON.stringify(o) }),
    };
    return s;
  }
  const dial: Dial = (url, headers) => {
    r.dials.push({ url, auth: headers.authorization! });
    r.sock = makeSock();
    if (autoOpen) queueMicrotask(() => r.sock!.open());
    return r.sock;
  };
  return { r, dial };
}

const until = async (f: () => boolean) => {
  for (let i = 0; i < 200 && !f(); i++) await new Promise((ok) => setTimeout(ok, 5));
  expect(f()).toBe(true);
};
const body = (sent: Sent[], id: string) =>
  sent
    .filter((s) => s.id === id && s.t === "chunk")
    .map((s) => Buffer.from(s.data!, "base64").toString())
    .join("");

describe("phone link", () => {
  it("pairs, refuses requests without an identity, answers pings, and forgets a revoked pairing", async () => {
    let claimed = false;
    const fetch = fakeFetch((url) => {
      if (url.pathname === "/v1/pair/start") return Response.json({ pairId: "p1", pollToken: "pt", code: "ABCD2345", expiresAt: Date.now() + 600_000 });
      if (url.pathname === "/v1/pair/poll") return Response.json(claimed ? { status: "claimed", macId: "mac1", macToken: "mac-secret" } : { status: "pending" });
      return new Response("{}", { status: 404 });
    });
    const h = harness({ fetch, config: { cloudUrl: CLOUD } });
    const { r, dial } = fakeRelay();
    const ui = uiApp(h.app);
    const link = startPhoneLink(h.app, (q) => ui.fetch(q), dial, 5);

    const p = await link.pair("Studio");
    expect(p).toMatchObject({ code: "ABCD-2345", url: `dorks://pair?code=ABCD2345&cloud=${encodeURIComponent(CLOUD)}` });
    expect(link.view()).toMatchObject({ paired: false, link: "off", pairing: { code: "ABCD-2345" } });

    claimed = true;
    await until(() => link.view().link === "online");
    expect(r.dials).toEqual([{ url: "wss://relay.test/v1/mac/connect", auth: "Bearer mac-secret" }]);
    expect(link.view()).toMatchObject({ paired: true, macId: "mac1", pairing: null });
    const row = h.app.db.get<{ cloud_mac_token_enc: string }>("SELECT cloud_mac_token_enc FROM settings WHERE id = 1")!;
    expect(row.cloud_mac_token_enc).not.toContain("mac-secret"); // stored encrypted

    for (const [id, method, path] of [
      ["1", "GET", "/api/settings"],
      ["2", "GET", "/api/live"],
      ["3", "POST", "/api/local-access/remote"],
    ])
      r.sock!.frame({ t: "req", id, method, path, headers: { accept: "application/json" } });
    await until(() => ["1", "2", "3"].every((id) => r.sent.some((s) => s.id === id && s.t === "end")));
    for (const id of ["1", "2", "3"]) {
      expect(r.sent.find((s) => s.id === id && s.t === "head")?.status).toBe(403);
      expect(JSON.parse(body(r.sent, id)).error.code).toBe("forbidden");
    }
    r.sock!.frame({ t: "ping" });
    await until(() => r.sent.some((s) => s.t === "pong"));

    // The relay revokes the Mac token: the pairing is forgotten.
    r.sock!.onclose?.({ code: 4401 });
    expect(link.view()).toMatchObject({ paired: false, link: "off" });
    expect(h.app.db.get<{ cloud_mac_id: string | null }>("SELECT cloud_mac_id FROM settings WHERE id = 1")!.cloud_mac_id).toBeNull();
    link.stop();
  });

  it("reconnects a stalled handshake using the saved pairing", async () => {
    const fetch = fakeFetch((url) => {
      if (url.pathname === "/v1/pair/start") return Response.json({ pairId: "p1", pollToken: "pt", code: "ABCD2345", expiresAt: Date.now() + 600_000 });
      if (url.pathname === "/v1/pair/poll") return Response.json({ status: "claimed", macId: "mac1", macToken: "mac-secret" });
      return new Response("{}", { status: 404 });
    });
    const h = harness({ fetch, config: { cloudUrl: CLOUD } });
    const { r, dial } = fakeRelay(false);
    vi.useFakeTimers();
    const link = startPhoneLink(h.app, () => new Response("{}"), dial);
    try {
      await link.pair(undefined, async () => {});
      const stalled = r.sock!;
      expect(link.view().link).toBe("connecting");

      await vi.advanceTimersByTimeAsync(11_000);
      expect(stalled.readyState).toBe(3);
      expect(r.dials).toHaveLength(2);
      expect(r.dials[1]).toEqual(r.dials[0]);
      r.sock!.open();
      await vi.advanceTimersByTimeAsync(11_000);
      expect(link.view()).toMatchObject({ paired: true, macId: "mac1", link: "online" });
      expect(r.dials).toHaveLength(2);
    } finally {
      link.stop();
      vi.useRealTimers();
    }
  });

  it("ignores a claim that arrives after the pairing was cancelled", async () => {
    let release!: () => void;
    const held = new Promise<void>((ok) => (release = ok));
    const fetch = fakeFetch((url) => {
      if (url.pathname === "/v1/pair/start") return Response.json({ pairId: "p1", pollToken: "pt", code: "ABCD2345", expiresAt: Date.now() + 600_000 });
      if (url.pathname === "/v1/pair/poll")
        // The answer's body arrives only after the owner pressed Cancel.
        return new Response(
          new ReadableStream({
            async start(c) {
              await held;
              c.enqueue(new TextEncoder().encode(JSON.stringify({ status: "claimed", macId: "mac1", macToken: "mac-secret" })));
              c.close();
            },
          }),
        );
      return new Response("{}", { status: 404 });
    });
    const h = harness({ fetch, config: { cloudUrl: CLOUD } });
    const { r, dial } = fakeRelay();
    const link = startPhoneLink(h.app, () => new Response("{}"), dial, 5);
    await link.pair();
    await until(() => fetch.calls.some((c) => c.url === "/v1/pair/poll"));
    link.cancelPair();
    release();
    await new Promise((ok) => setTimeout(ok, 50));
    expect(link.view()).toMatchObject({ paired: false, pairing: null });
    expect(r.dials).toEqual([]);
    expect(h.app.db.get<{ cloud_mac_id: string | null }>("SELECT cloud_mac_id FROM settings WHERE id = 1")!.cloud_mac_id).toBeNull();
    link.stop();
  });
});
