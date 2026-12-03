import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { boxEnvironment, devTelemetry, errorGroups, events, period, quoted, routeMetrics, sentryTarget, TelemetryError } from "../../src/prodlike/tracesSentry.ts";

const SID = "0b6f5c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e";
const env = { DEV: "1" } as never;
const target = { apiUrl: "https://sentry.test", org: "dorks", project: "dorks-boxes", projectId: "42", dsn: "https://k@o1.ingest.sentry.io/42", token: "sntrys_test" };

function fakeSentry(handler: (u: URL) => { status: number; body: unknown }) {
  const urls: URL[] = [];
  devTelemetry.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    urls.push(u);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer sntrys_test");
    const r = handler(u);
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
  return urls;
}

test("a box's environment is its whole session id (unique across every org in Dorks' project)", () => {
  assert.equal(boxEnvironment(SID), "box-0b6f5c1e2d3a4b5c8d9e0f1a2b3c4d5e");
});

test("Dorks' project from the Worker's secrets; any API origin but sentry.io and its regions is refused", () => {
  const vars = { PRODLIKE_SENTRY_TOKEN: "t", PRODLIKE_SENTRY_ORG: "o", PRODLIKE_SENTRY_PROJECT: "p", PRODLIKE_SENTRY_PROJECT_ID: "1", PRODLIKE_SENTRY_DSN: "https://k@o1.ingest.sentry.io/1" };
  assert.equal(sentryTarget({ ...vars } as never)?.apiUrl, "https://sentry.io");
  assert.equal(sentryTarget({ ...vars, PRODLIKE_SENTRY_API: "https://us.sentry.io" } as never)?.apiUrl, "https://us.sentry.io");
  assert.equal(sentryTarget({ ...vars, PRODLIKE_SENTRY_API: "https://evil.example" } as never), null);
  assert.equal(sentryTarget({ ...vars, PRODLIKE_SENTRY_TOKEN: "" } as never), null, "no token: no traces, configure adds nothing");
});

test("every query is pinned to box environments and Dorks' project; an agent's route is quoted so it cannot add terms", async () => {
  const urls = fakeSentry(() => ({ status: 200, body: { data: [] } }));
  await events(env, target, { dataset: "spans", fields: ["count()"], query: `transaction:${quoted('GET /x" environment:production')}`, environments: [boxEnvironment(SID)], period: "1h" });
  const u = urls[0]!;
  assert.equal(u.pathname, "/api/0/organizations/dorks/events/");
  assert.deepEqual(u.searchParams.getAll("environment"), [boxEnvironment(SID)]);
  assert.equal(u.searchParams.get("project"), "42");
  assert.equal(u.searchParams.get("query"), 'transaction:"GET /x\\" environment:production"');
  await assert.rejects(events(env, target, { dataset: "errors", fields: ["count()"], environments: ["production"] }), /box environments only/);
  await assert.rejects(events(env, target, { dataset: "errors", fields: ["count()"], environments: [] }), /box environments only/);
  assert.throws(() => quoted("a\nb"), TelemetryError);
  assert.equal(period("15m"), "15m");
  assert.throws(() => period("30d"), /at most 14d/);
  assert.throws(() => period("1h environment:x"), TelemetryError);
});

test("an environment nothing was sent under yet is no events, not an error (Sentry answers 404, found live)", async () => {
  fakeSentry(() => ({ status: 404, body: { detail: "Unknown environments selected" } }));
  assert.deepEqual(await errorGroups(env, target, [boxEnvironment(SID)], { start: 0, end: 1 }), []);
});

test("per route: requests and p95 from http.server transactions, queries per request from db spans without pool connects", async () => {
  const urls = fakeSentry((u) => {
    const q = u.searchParams.get("query") ?? "";
    if (q.startsWith("is_transaction:true"))
      return { status: 200, body: { data: [{ transaction: "GET /customers/:id/orders", "count()": 40, "p95(span.duration)": 98.123, "failure_rate()": 0.025 }] } };
    return { status: 200, body: { data: [{ transaction: "GET /customers/:id/orders", "count()": 440 }] } };
  });
  const rows = await routeMetrics(env, target, [boxEnvironment(SID)], { start: 1000, end: 2000 });
  assert.deepEqual(rows, [{ route: "GET /customers/:id/orders", requests: 40, p95Ms: 98.12, failureRate: 0.03, dbPerRequest: 11 }]);
  const db = urls.find((u) => u.searchParams.get("query")?.startsWith("span.op:db*"))!;
  assert.match(db.searchParams.get("query")!, /!span\.description:\*\.connect/);
  assert.equal(db.searchParams.get("start"), new Date(1000).toISOString());
});
