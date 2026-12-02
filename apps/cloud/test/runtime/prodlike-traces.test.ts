// Prod-like traces and the PR check (src/prodlike/tracesSentry.ts, gateCompare.ts): the Sentry queries are pinned to the box's own
// environments, and the A/B comparison fails on what docs/prod-like-testing.md says ("Gate"). The live run against Sentry, a real
// bridge and a real agent is scripts/prodlike-traces-e2e.mjs.
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { compare, markdown, type Half, type ServerHalf } from "../../src/prodlike/gateCompare.ts";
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

test("a box's environment is its whole session id (unique across every org in Dorks' project), and each A/B half has its own", () => {
  assert.equal(boxEnvironment(SID), "box-0b6f5c1e2d3a4b5c8d9e0f1a2b3c4d5e");
  assert.equal(boxEnvironment(SID, "head"), "box-0b6f5c1e2d3a4b5c8d9e0f1a2b3c4d5e-head");
  assert.ok(boxEnvironment(SID, "base").length <= 64, "Sentry's limit");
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
  assert.deepEqual(await errorGroups(env, target, [boxEnvironment(SID, "head")], { start: 0, end: 1 }), []);
});

test("per route: requests and p95 from http.server transactions, queries per request from db spans without pool connects", async () => {
  const urls = fakeSentry((u) => {
    const q = u.searchParams.get("query") ?? "";
    if (q.startsWith("is_transaction:true"))
      return { status: 200, body: { data: [{ transaction: "GET /customers/:id/orders", "count()": 40, "p95(span.duration)": 98.123, "failure_rate()": 0.025 }] } };
    return { status: 200, body: { data: [{ transaction: "GET /customers/:id/orders", "count()": 440 }] } };
  });
  const rows = await routeMetrics(env, target, [boxEnvironment(SID, "head")], { start: 1000, end: 2000 });
  assert.deepEqual(rows, [{ route: "GET /customers/:id/orders", requests: 40, p95Ms: 98.12, failureRate: 0.03, dbPerRequest: 11 }]);
  const db = urls.find((u) => u.searchParams.get("query")?.startsWith("span.op:db*"))!;
  assert.match(db.searchParams.get("query")!, /!span\.description:\*\.connect/);
  assert.equal(db.searchParams.get("start"), new Date(1000).toISOString());
});

// ---- the comparison

const round = (routes: Record<string, [number, number, number]>) => Object.fromEntries(Object.entries(routes).map(([k, [requests, failures, p95Ms]]) => [k, { requests, failures, p95Ms }]));
const half = (sha: string, rounds: Record<string, [number, number, number]>[]): Half => ({ sha, rounds: rounds.map(round) });
const server = (routes: [string, number, number, number, number][], errors: [string, string, number][] = []): ServerHalf => ({
  routes: routes.map(([route, requests, p95Ms, failureRate, dbPerRequest]) => ({ route, requests, p95Ms, failureRate, dbPerRequest })),
  errors: errors.map(([issue, title, count]) => ({ issue, title, count })),
});
const A = "a".repeat(40),
  B = "b".repeat(40);

test("the same code twice passes; an N+1 and a new error group fail it", () => {
  const same = half(A, [{ "GET /o": [50, 0, 100] }, { "GET /o": [50, 0, 104] }, { "GET /o": [50, 0, 98] }]);
  const ok = compare(same, { ...same, sha: B }, { base: server([["GET /o", 150, 99, 0, 2]]), head: server([["GET /o", 150, 101, 0, 2]]) });
  assert.equal(ok.verdict, "success");
  assert.deepEqual(ok.rows[0]!.findings, []);

  const bad = compare(
    same,
    { ...same, sha: B },
    {
      base: server([["GET /o", 150, 99, 0, 2]], [["DORKS-1", "known", 3]]),
      head: server(
        [["GET /o", 150, 140, 0, 12]],
        [
          ["DORKS-1", "known", 3],
          ["DORKS-2", "TypeError: x is undefined", 5],
        ],
      ),
    },
  );
  assert.equal(bad.verdict, "failure");
  assert.deepEqual(bad.rows[0]!.findings, ["queries per request 2 → 12"]);
  assert.deepEqual(
    bad.newErrors.map((e) => e.issue),
    ["DORKS-2"],
    "a group base also had is not new",
  );
  const md = markdown(bad, { baseSha: A, headSha: B, rounds: 3 });
  assert.equal(md.title, "1 new error group(s), 1 route(s) regressed");
  assert.match(md.summary, /\| `GET \/o` \| 150 \/ 150 \|/);
  assert.match(md.summary, /TypeError: x is undefined \(5\)/);
});

test("p95 fails only when head is more than 20% slower in 3 or more rounds; fewer rounds only warn", () => {
  const base = half(A, [{ r: [50, 0, 100] }, { r: [50, 0, 100] }, { r: [50, 0, 100] }]);
  const slow3 = half(B, [{ r: [50, 0, 130] }, { r: [50, 0, 125] }, { r: [50, 0, 140] }]);
  const slow2 = half(B, [{ r: [50, 0, 130] }, { r: [50, 0, 100] }, { r: [50, 0, 140] }]);
  assert.equal(compare(base, slow3, { base: null, head: null }).verdict, "failure");
  assert.equal(compare(base, slow2, { base: null, head: null }).verdict, "success", "one noisy round passes");
  const two = compare(half(A, [{ r: [50, 0, 100] }, { r: [50, 0, 100] }]), half(B, [{ r: [50, 0, 150] }, { r: [50, 0, 150] }]), { base: null, head: null });
  assert.equal(two.verdict, "success");
  assert.match(two.rows[0]!.findings[0]!, /too few rounds/);
  // Routes with too few requests in a round are not judged on p95.
  assert.equal(
    compare(half(A, [{ r: [2, 0, 1] }, { r: [2, 0, 1] }, { r: [2, 0, 1] }]), half(B, [{ r: [2, 0, 9] }, { r: [2, 0, 9] }, { r: [2, 0, 9] }]), { base: null, head: null }).verdict,
    "success",
  );
});

test("error rate fails above max(1 point, 2x) base; without Sentry the box's own 5xx count is used", () => {
  const base = half(A, [{ r: [100, 1, 10] }]);
  assert.equal(compare(base, half(B, [{ r: [100, 2, 10] }]), { base: null, head: null }).verdict, "success", "1% → 2%: 2x but only 1 point");
  assert.equal(compare(base, half(B, [{ r: [100, 4, 10] }]), { base: null, head: null }).verdict, "failure");
  const c = compare(base, half(B, [{ r: [100, 1, 10] }]), { base: null, head: null });
  assert.match(c.notes.join(" "), /No Sentry data/);
});

test("the final Sentry comparison keeps an HTTP regression visible", () => {
  const base = half(A, [{ r: [100, 1, 10] }]);
  const head = half(B, [{ r: [100, 4, 10] }]);
  const sampled: ServerHalf = { routes: [{ route: "r", requests: 90, failureRate: 0, p95Ms: 10, dbPerRequest: 1 }], errors: [] };
  const result = compare(base, head, { base: sampled, head: sampled });
  assert.equal(result.verdict, "failure");
  assert.deepEqual(result.rows[0].errorRate, [0.01, 0.04]);
});

test("no requests at all is neutral, never a pass", () => {
  const c = compare(half(A, []), half(B, []), { base: null, head: null });
  assert.equal(c.verdict, "neutral");
  assert.equal(markdown(c, { baseSha: A, headSha: B, rounds: 0 }).title, "Nothing to compare");
});
