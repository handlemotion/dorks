import { describe, expect, it } from "vite-plus/test";
import { parseDsn, reportError } from "../../src/runtime/sentryReport";

describe("sentryReport", () => {
  it("reads a DSN as its envelope endpoint and key", () => {
    expect(parseDsn("https://abc123@o1.ingest.us.sentry.io/4507")).toEqual({
      url: "https://o1.ingest.us.sentry.io/api/4507/envelope/",
      key: "abc123",
      dsn: "https://abc123@o1.ingest.us.sentry.io/4507",
    });
    expect(parseDsn(undefined)).toBeNull();
    expect(parseDsn("not a dsn")).toBeNull();
    expect(parseDsn("https://o1.ingest.sentry.io/4507")).toBeNull();
  });

  it("posts one event envelope with the error, tags and extra", async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => (sent.push({ url, init }), new Response("{}"))) as unknown as typeof fetch;
    await reportError(
      { SENTRY_DSN: "https://k@sentry.example/42", SENTRY_ENVIRONMENT: "box-abc" },
      new Error("hook threw"),
      { message: "pi: extension_error", tags: { pi_report: "extension_error", session: undefined }, extra: { kind: "extension_error" } },
      f,
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://sentry.example/api/42/envelope/");
    expect(String((sent[0]!.init.headers as Record<string, string>)["x-sentry-auth"])).toContain("sentry_key=k");
    const [header, item, event] = (sent[0]!.init.body as string).split("\n").map((l) => JSON.parse(l));
    expect(item).toEqual({ type: "event" });
    expect(header.event_id).toBe(event.event_id);
    expect(event.environment).toBe("box-abc");
    expect(event.exception.values[0]).toMatchObject({ type: "Error", value: "hook threw" });
    expect(event.tags).toEqual({ pi_report: "extension_error" });
    expect(event.extra).toEqual({ kind: "extension_error" });
  });

  it("only logs without a DSN, and never throws when Sentry is unreachable", async () => {
    let calls = 0;
    const f = (async () => (calls++, Promise.reject(new Error("offline")))) as unknown as typeof fetch;
    await reportError({}, new Error("x"), {}, f);
    expect(calls).toBe(0);
    await expect(reportError({ SENTRY_DSN: "https://k@sentry.example/42" }, "boom", {}, f)).resolves.toBeUndefined();
    expect(calls).toBe(1);
  });

  it("in development also posts the envelope, without the DSN, to Sentry Local's receiver", async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => (sent.push({ url, init }), new Response("{}"))) as unknown as typeof fetch;
    await reportError({ DEV: "1" }, new Error("dev only"), {}, f);
    expect(sent.map((s) => s.url)).toEqual(["http://localhost:8969/stream"]);
    const [header, , event] = (sent[0]!.init.body as string).split("\n").map((l) => JSON.parse(l));
    expect(header.dsn).toBeUndefined();
    expect(event.environment).toBe("development");
    sent.length = 0;
    await reportError({ DEV: "1", SENTRY_SPOTLIGHT: "0", SENTRY_DSN: "https://k@sentry.example/42" }, new Error("x"), {}, f);
    expect(sent.map((s) => s.url)).toEqual(["https://sentry.example/api/42/envelope/"]);
  });
});
