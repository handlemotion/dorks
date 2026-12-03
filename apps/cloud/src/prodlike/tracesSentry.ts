// Prod-like traces: the Sentry side (traces.ts has the rest). No runtime imports, so the unit tests load it as it is. Every query is
// pinned to box environments: events() refuses anything else, and an agent's route or operation is quoted, so it cannot add terms.
import type { RuntimeEnv } from "../runtime/env";

export class TelemetryError extends Error {
  readonly status: 400 | 404 | 409 | 502;
  /** Codes of @dorks/shared's AppError (never forbidden: that one stops the bridge). */
  readonly code: "invalid" | "not_found" | "not_configured" | "failed";
  constructor(status: TelemetryError["status"], code: TelemetryError["code"], message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Where boxes report: Dorks' own Sentry project, from the Worker's vars and secrets. */
export type TracesEnv = RuntimeEnv & {
  /** Secret: a Sentry auth token that reads events of the project (org:read, project:read, event:read). */
  PRODLIKE_SENTRY_TOKEN?: string;
  PRODLIKE_SENTRY_ORG?: string;
  PRODLIKE_SENTRY_PROJECT?: string;
  /** The project's numeric id (the Events API filters by it). */
  PRODLIKE_SENTRY_PROJECT_ID?: string;
  /** The project's public DSN, handed to boxes. */
  PRODLIKE_SENTRY_DSN?: string;
  /** Sentry's API origin: https://sentry.io (default) or the org's region, https://us.sentry.io. */
  PRODLIKE_SENTRY_API?: string;
};

export type SentryTarget = { apiUrl: string; org: string; project: string; projectId: string; dsn: string };

/** DEV=1 only: swaps Sentry's fetch (unit and smoke tests never reach Sentry). */
export const devTelemetry: { fetch?: typeof fetch } = {};
export const fetchOf = (env: RuntimeEnv): typeof fetch => (env.DEV === "1" && devTelemetry.fetch) || fetch;

/** The session's environment in Sentry. */
export const boxEnvironment = (sessionId: string) => `box-${sessionId.replaceAll("-", "").toLowerCase().slice(0, 32)}`;
export const verificationEnvironment = (sessionId: string, runId: string) => `${boxEnvironment(sessionId)}-v${runId.replaceAll("-", "").slice(0, 24)}`;
export const BOX_ENV = /^box-[0-9a-z_]{1,32}(-base|-head|-v[0-9a-f]{24})?$/;

/** Dorks' Sentry project, when the Worker has one; sentry.io or one of its regions only (DEV: any http origin). */
export function sentryTarget(env: TracesEnv): (SentryTarget & { token: string }) | null {
  const { PRODLIKE_SENTRY_TOKEN: token, PRODLIKE_SENTRY_ORG: org, PRODLIKE_SENTRY_PROJECT: project, PRODLIKE_SENTRY_PROJECT_ID: projectId, PRODLIKE_SENTRY_DSN: dsn } = env;
  if (!token || !org || !project || !projectId || !dsn) return null;
  const u = new URL(env.PRODLIKE_SENTRY_API || "https://sentry.io");
  const sentry = u.protocol === "https:" && (u.hostname === "sentry.io" || /^[a-z0-9-]+\.sentry\.io$/.test(u.hostname));
  if (!sentry && !(env.DEV === "1" && u.protocol.startsWith("http"))) return null;
  return { apiUrl: u.origin, org, project, projectId, dsn, token };
}

async function sentry<T>(env: RuntimeEnv, t: { apiUrl: string; token: string }, path: string, params?: URLSearchParams): Promise<T> {
  const url = `${t.apiUrl}/api/0${path}${params ? `?${params}` : ""}`;
  const res = await fetchOf(env)(url, { signal: AbortSignal.timeout(10_000), headers: { authorization: `Bearer ${t.token}`, accept: "application/json", "user-agent": "dorks-cloud" } });
  const text = await res.text();
  if (!res.ok) {
    let detail = "";
    try {
      detail = String((JSON.parse(text) as { detail?: unknown }).detail ?? "");
    } catch {}
    console.error(`prodlike: Sentry ${path.split("?")[0]} ${res.status} ${detail.slice(0, 200)}`);
    throw new TelemetryError(
      res.status === 400 ? 400 : res.status === 404 ? 404 : 502,
      res.status === 400 ? "invalid" : res.status === 404 ? "not_found" : "failed",
      `Sentry answered ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`,
    );
  }
  return JSON.parse(text) as T;
}

// ---- the Events API, always under the box's environment(s)

export type EventsQuery = {
  dataset: "spans" | "errors";
  fields: string[];
  query?: string;
  sort?: string;
  limit?: number;
  environments: string[];
  /** statsPeriod (15m, 1h, 24h), or an absolute window. */
  period?: string;
  start?: number;
  end?: number;
};
type Row_ = Record<string, string | number | null>;

export async function events(env: RuntimeEnv, c: SentryTarget & { token: string }, q: EventsQuery): Promise<Row_[]> {
  if (!q.environments.length || q.environments.some((e) => !BOX_ENV.test(e))) throw new Error("events: box environments only");
  // Several environments in one query: Sentry answers 404 when any of them has no events yet, read below as none at all. Callers that
  // need a sum over environments query each one (spanUsage).
  const p = new URLSearchParams();
  p.set("dataset", q.dataset);
  for (const f of q.fields) p.append("field", f);
  for (const e of q.environments) p.append("environment", e);
  p.set("project", c.projectId);
  if (q.query) p.set("query", q.query);
  if (q.sort) p.set("sort", q.sort);
  p.set("per_page", String(Math.min(Math.max(q.limit ?? 20, 1), 100)));
  if (q.start !== undefined && q.end !== undefined) {
    p.set("start", new Date(q.start).toISOString());
    p.set("end", new Date(q.end).toISOString());
  } else p.set("statsPeriod", q.period ?? "1h");
  p.set("referrer", "dorks.prodlike");
  try {
    const r = await sentry<{ data: Row_[] }>(env, c, `/organizations/${c.org}/events/`, p);
    return r.data ?? [];
  } catch (e) {
    // An environment nothing was sent under yet is unknown to Sentry (404 "Unknown environments selected"): no events.
    if (e instanceof TelemetryError && e.status === 404) return [];
    throw e;
  }
}

/** A value for Sentry's search syntax, quoted: the agent's route cannot add terms (an environment, a project) to the query. */
export function quoted(v: string): string {
  if (!/^[\x20-\x7e]{1,200}$/.test(v)) throw new TelemetryError(400, "invalid", "route must be 1 to 200 printable characters");
  return `"${v.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

export const PERIOD = /^([1-9]\d{0,2})([mhd])$/;
export function period(v: unknown): string {
  if (v === undefined || v === null || v === "") return "1h";
  const m = typeof v === "string" ? PERIOD.exec(v) : null;
  const minutes = m ? Number(m[1]) * { m: 1, h: 60, d: 1440 }[m[2] as "m" | "h" | "d"] : 0;
  if (!m || minutes > 14 * 1440) throw new TelemetryError(400, "invalid", "since must be like 15m, 1h or 2d (at most 14d)");
  return v as string;
}

export const n = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v) * 100) / 100);

export type RouteMetrics = { route: string; requests: number; p95Ms: number | null; failureRate: number | null; dbPerRequest: number | null };

/** Per route: requests (http.server transactions), server p95, failure rate, and db spans per request (an N+1 shows here). */
export async function routeMetrics(
  env: RuntimeEnv,
  c: SentryTarget & { token: string },
  environments: string[],
  w: { period?: string; start?: number; end?: number; route?: string; limit?: number },
): Promise<RouteMetrics[]> {
  const window = { period: w.period, start: w.start, end: w.end, environments, limit: w.limit ?? 50 };
  const [tx, db] = await Promise.all([
    events(env, c, {
      ...window,
      dataset: "spans",
      fields: ["transaction", "count()", "p95(span.duration)", "failure_rate()"],
      query: ["is_transaction:true", w.route].filter(Boolean).join(" "),
      sort: "-count()",
    }),
    events(env, c, { ...window, dataset: "spans", fields: ["transaction", "count()"], query: ["span.op:db*", "!span.description:*.connect", w.route].filter(Boolean).join(" "), sort: "-count()" }),
  ]);
  const dbBy = new Map(db.map((r) => [String(r.transaction), Number(r["count()"] ?? 0)]));
  return tx.map((r) => {
    const requests = Number(r["count()"] ?? 0);
    return {
      route: String(r.transaction),
      requests,
      p95Ms: n(r["p95(span.duration)"]),
      failureRate: n(r["failure_rate()"]),
      dbPerRequest: requests ? n((dbBy.get(String(r.transaction)) ?? 0) / requests) : null,
    };
  });
}

/** Error groups in a window: issue id, title, count. */
export async function errorGroups(env: RuntimeEnv, c: SentryTarget & { token: string }, environments: string[], w: { start: number; end: number }) {
  const rows = await events(env, c, { dataset: "errors", fields: ["issue", "title", "count()"], sort: "-count()", limit: 100, environments, start: w.start, end: w.end });
  return rows.map((r) => ({ issue: String(r.issue), title: String(r.title ?? ""), count: Number(r["count()"] ?? 0) }));
}

/**
 * Events per box environment in a window, every box in the project at once (production-like testing's metering, limits.ts): one grouped query
 * per page of 100 environments, `environment:box-*`, followed through Sentry's cursor. Answers environment -> count.
 */
export async function countsByEnvironment(env: RuntimeEnv, c: SentryTarget & { token: string }, dataset: "spans" | "errors", w: { start: number; end: number }, maxPages = 20) {
  const out = new Map<string, number>();
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const p = new URLSearchParams();
    p.set("dataset", dataset);
    p.append("field", "environment");
    p.append("field", "count()");
    p.set("project", c.projectId);
    p.set("query", "environment:box-*");
    p.set("sort", "-count()");
    p.set("per_page", "100");
    p.set("start", new Date(w.start).toISOString());
    p.set("end", new Date(w.end).toISOString());
    p.set("referrer", "dorks.prodlike.usage");
    if (cursor) p.set("cursor", cursor);
    const res = await fetchOf(env)(`${c.apiUrl}/api/0/organizations/${c.org}/events/?${p}`, {
      headers: { authorization: `Bearer ${c.token}`, accept: "application/json", "user-agent": "dorks-cloud" },
    });
    if (res.status === 404) return out; // no box environment seen yet
    if (!res.ok) throw new TelemetryError(502, "failed", `Sentry answered ${res.status} for usage`);
    const body = (await res.json()) as { data?: Record<string, string | number | null>[] };
    for (const r of body.data ?? []) {
      const e = String(r.environment ?? "");
      if (BOX_ENV.test(e)) out.set(e, (out.get(e) ?? 0) + Number(r["count()"] ?? 0));
    }
    const next = /<[^>]*>;\s*rel="next";\s*results="true";\s*cursor="([^"]+)"/.exec(res.headers.get("link") ?? "");
    if (!next) break;
    cursor = next[1]!;
  }
  return out;
}

/** The box (session) part of an environment: box-<id>-base and box-<id>-head are historical environments of the same session. */
export const boxOf = (environment: string) => environment.replace(/-(base|head|v[0-9a-f]{24})$/, "");
