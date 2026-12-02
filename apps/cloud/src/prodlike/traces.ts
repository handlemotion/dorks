// Prod-like testing, traces (docs/prod-like-testing.md, "Traces"): each box reports to a Sentry project Dorks runs, under its own
// environment (box-<session id>), and the agent reads its own box's telemetry through the Worker. The customer connects nothing.
//
// - configure (src/runtime/bridge.ts) adds tracesEnv: SENTRY_DSN (public by design), SENTRY_ENVIRONMENT, SENTRY_TRACES_SAMPLE_RATE
//   and PREVIEW_ENV_SPAN_BUDGET, the way it adds the data branch's DATABASE_URL. Any Sentry SDK reads the first three by itself.
// - The agent's telemetry_query (bridge op `telemetry`) reaches telemetryOp, which calls Sentry's Events API with Dorks' token and
//   always forces environment = this box's (or one half of its A/B run). The token never leaves the Worker, and no query can read
//   another box's events.
// - The span budget per box-hour: Sentry cannot cap one environment, so the Worker measures it (spans in the box's environments over
//   the trailing hour, `usage`), the A/B run refuses to start past it, and the load runner sizes its traffic to what is left.
// - Per-org settings (budget, sample rate, writes in load, whether to post the PR check) are optional: defaults apply without a row.
//   A customer's own Sentry (connected through Sentry's OAuth integration, never a pasted token) is a later, optional addition that
//   only labels results with production's baseline; boxes keep reporting to Dorks' project.
import type { RuntimeEnv } from "../runtime/env";
import { prodlikeAllowed } from "./gate";
import { rememberBox, prodlikeAllowance } from "./limits";
import { boxEnvironment, errorGroups, events, period, quoted, routeMetrics, sentryTarget, TelemetryError, type SentryTarget, type TracesEnv } from "./tracesSentry";

export { boxEnvironment, devTelemetry, errorGroups, events, routeMetrics, sentryTarget, TelemetryError, type RouteMetrics, type SentryTarget, type TracesEnv } from "./tracesSentry";

export type ProdlikeSettings = {
  /** Spans one box may send in an hour (all its environments); the A/B run and the load runner stay inside it. */
  spanBudgetPerBoxHour: number;
  /** SENTRY_TRACES_SAMPLE_RATE for boxes, 0..1. */
  tracesSampleRate: number;
  /** Load may send writes (POST, PUT, PATCH, DELETE). Off by default: the box's branch is scrubbed, its side effects are not. */
  writes: boolean;
  /** Post the A/B run as the `Dorks / Verification` check run on the PR's head commit. */
  check: boolean;
};
export const DEFAULTS: ProdlikeSettings = { spanBudgetPerBoxHour: 20_000, tracesSampleRate: 1, writes: false, check: true };

function num(v: unknown, def: number, min: number, max: number, what: string): number {
  if (v === undefined || v === null) return def;
  if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) throw new TelemetryError(400, "invalid", `${what} must be a number from ${min} to ${max}`);
  return v;
}

// ---- per-org settings (optional; defaults without a row)

export async function prodlikeSettings(env: RuntimeEnv, orgId: string): Promise<ProdlikeSettings & { updatedAt: number | null; updatedBy: string | null }> {
  const r = await env.DB.prepare("select config, updated_by, updated_at from org_prodlike_settings where org_id = ?")
    .bind(orgId)
    .first<{ config: string; updated_by: string | null; updated_at: number }>();
  return { ...DEFAULTS, ...(r ? (JSON.parse(r.config) as Partial<ProdlikeSettings>) : {}), updatedAt: r?.updated_at ?? null, updatedBy: r?.updated_by ?? null };
}

/** {spanBudgetPerBoxHour?, tracesSampleRate?, writes?, check?}: what is left out keeps its value. */
export async function setProdlikeSettings(env: RuntimeEnv, orgId: string, body: Record<string, unknown>, by: string | null) {
  const prev = await prodlikeSettings(env, orgId);
  const bool = (v: unknown, def: boolean, what: string) => {
    if (v === undefined) return def;
    if (typeof v !== "boolean") throw new TelemetryError(400, "invalid", `${what} must be true or false`);
    return v;
  };
  const next: ProdlikeSettings = {
    spanBudgetPerBoxHour: Math.round(num(body.spanBudgetPerBoxHour, prev.spanBudgetPerBoxHour, 100, 1_000_000, "spanBudgetPerBoxHour")),
    tracesSampleRate: num(body.tracesSampleRate, prev.tracesSampleRate, 0, 1, "tracesSampleRate"),
    writes: bool(body.writes, prev.writes, "writes"),
    check: bool(body.check, prev.check, "check"),
  };
  await env.DB.prepare(
    `insert into org_prodlike_settings (org_id, config, updated_by, updated_at) values (?, ?, ?, ?)
     on conflict (org_id) do update set config = excluded.config, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  )
    .bind(orgId, JSON.stringify(next), by, Date.now())
    .run();
  return prodlikeSettings(env, orgId);
}

/** Dorks' project with the org's settings, when the Worker has a project and the plan allows prod-like testing. */
export async function activeTelemetry(env: RuntimeEnv, orgId: string) {
  const target = sentryTarget(env as TracesEnv);
  if (!target || !(await prodlikeAllowed(env, orgId))) return null;
  return { target, settings: await prodlikeSettings(env, orgId) };
}

/** For configure: what the box's SDK needs to report under its own environment. Empty without a project or on a plan without it. */
export async function tracesEnv(env: RuntimeEnv, orgId: string, sessionId: string): Promise<Record<string, string>> {
  const t = await activeTelemetry(env, orgId);
  if (!t) return {};
  // Past the month's allowance the box gets no DSN, so it sends nothing (limits.ts).
  const paused = (await prodlikeAllowance(env, orgId)).paused.traces;
  if (paused) return (void console.log(`prodlike ${sessionId.slice(0, 8)}: no traces env: ${paused}`), {});
  await rememberBox(env, orgId, boxEnvironment(sessionId));
  return {
    SENTRY_DSN: t.target.dsn,
    SENTRY_ENVIRONMENT: boxEnvironment(sessionId),
    SENTRY_TRACES_SAMPLE_RATE: String(t.settings.tracesSampleRate),
    PREVIEW_ENV_SPAN_BUDGET: String(t.settings.spanBudgetPerBoxHour),
  };
}

/** The org's view: where boxes report (never the token), its settings, and this month's allowance. */
export async function telemetryView(env: RuntimeEnv, orgId: string) {
  const target = sentryTarget(env as TracesEnv);
  return {
    hosted: target ? { provider: "sentry" as const, org: target.org, project: target.project, environment: "box-<session id>" } : null,
    allowed: await prodlikeAllowed(env, orgId),
    settings: await prodlikeSettings(env, orgId),
    allowance: await prodlikeAllowance(env, orgId),
  };
}

/** Spans this box sent in the trailing hour, over all its environments, against its budget. */
export async function spanUsage(env: RuntimeEnv, c: SentryTarget & { token: string }, s: ProdlikeSettings, sessionId: string) {
  // One query per environment: Sentry refuses (404) a query naming any environment it has not seen, which would read as no spans.
  const counts = await Promise.all(
    [boxEnvironment(sessionId), boxEnvironment(sessionId, "base"), boxEnvironment(sessionId, "head")].map(async (e) => {
      const [row] = await events(env, c, { dataset: "spans", fields: ["count()"], environments: [e], period: "1h" });
      return Number(row?.["count()"] ?? 0);
    }),
  );
  const spans = counts.reduce((a, b) => a + b, 0);
  return { spans, budget: s.spanBudgetPerBoxHour, remaining: Math.max(0, s.spanBudgetPerBoxHour - spans), sampleRate: s.tracesSampleRate };
}

const n = (v: unknown) => (v === null || v === undefined ? null : Math.round(Number(v) * 100) / 100);

/**
 * The bridge's `telemetry` op (the agent's telemetry_query): {kind: errors|spans|p95|usage, route?, op?, since?, half?, limit?}.
 * errors: error groups (issue, title, count, last seen); spans: by operation and description (count, p95, avg ms); p95: per route
 * (requests, p95 ms, failure rate, db spans per request); usage: spans in the trailing hour against the budget.
 */
export async function telemetryOp(env: RuntimeEnv, s: { id: string; org_id: string }, args: Record<string, unknown>) {
  const t = await activeTelemetry(env, s.org_id);
  if (!t) throw new TelemetryError(409, "not_configured", (await prodlikeAllowed(env, s.org_id)) ? "Traces are not set up on this server" : "Production-like testing comes with Dorks Teams");
  const c = t.target;
  const kind = args.kind ?? "errors";
  const half = args.half === "base" || args.half === "head" ? args.half : args.half === undefined || args.half === null ? undefined : null;
  if (half === null) throw new TelemetryError(400, "invalid", "half must be base or head (an A/B run's halves)");
  const environments = [boxEnvironment(s.id, half)];
  const route = typeof args.route === "string" && args.route ? `transaction:${quoted(args.route)}` : "";
  const since = period(args.since);
  const limit = typeof args.limit === "number" ? Math.min(Math.max(Math.floor(args.limit), 1), 50) : 20;
  const base = { environment: environments[0], since };
  if (kind === "usage") return { kind, ...base, since: "1h", ...(await spanUsage(env, c, t.settings, s.id)) };
  if (kind === "errors") {
    const rows = await events(env, c, { dataset: "errors", fields: ["issue", "title", "transaction", "count()", "last_seen()"], query: route, sort: "-count()", limit, environments, period: since });
    return { kind, ...base, errors: rows.map((r) => ({ issue: r.issue, title: r.title, route: r.transaction, count: Number(r["count()"] ?? 0), lastSeen: r["last_seen()"] })) };
  }
  if (kind === "spans") {
    const op = typeof args.op === "string" && args.op ? `span.op:${quoted(args.op)}` : "";
    const rows = await events(env, c, {
      dataset: "spans",
      fields: ["span.op", "span.description", "count()", "p95(span.duration)", "avg(span.duration)"],
      query: [route, op].filter(Boolean).join(" "),
      sort: "-count()",
      limit,
      environments,
      period: since,
    });
    return {
      kind,
      ...base,
      spans: rows.map((r) => ({ op: r["span.op"], description: r["span.description"], count: Number(r["count()"] ?? 0), p95Ms: n(r["p95(span.duration)"]), avgMs: n(r["avg(span.duration)"]) })),
    };
  }
  if (kind === "p95") return { kind, ...base, routes: await routeMetrics(env, c, environments, { period: since, route, limit }) };
  throw new TelemetryError(400, "invalid", "kind must be errors, spans, p95 or usage");
}
