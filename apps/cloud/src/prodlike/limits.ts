// The monthly allowance for production-like testing (PLAN_CONFIG.teams.prodlike in src/entitlements.ts): metered, shown, and enforced. Nothing is billed
// by usage: past a limit, that part of production-like testing pauses until the 1st of the next month (UTC), and the Validation Engine (tests
// on the box's own running servers) keeps working.
//
// - Traces (every Teams org: boxes report to Dorks' Sentry project). Read hourly from Sentry, all boxes at once, grouped by
//   environment (prodlikeUsageSweep, the */10 cron), attributed to orgs through prodlike_trace_boxes. Past spans or errors: configure stops
//   handing boxes the DSN (tracesEnv) and A/B runs are refused (gate.ts). Each box also keeps its per-hour span budget (traces.ts).
// - Hosted data (only when Dorks runs the org's Neon project; the customer's own Neon is theirs and not limited). Compute from
//   twin_usage (recorded hourly from Neon's counters, src/prodlike/setup.ts), storage from the project's latest size. Past either: new
//   box branches are not made (store.ts ensureBranch), so boxes test without production data, and A/B runs are refused.
import { entitlementsFor, type ProdlikeAllowance } from "../entitlements";
import type { RuntimeEnv } from "../runtime/env";
import { boxOf, countsByEnvironment, sentryTarget, type TracesEnv } from "./tracesSentry";

const HOUR = 3_600_000;
const monthStart = (now: number) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
};
const nextMonth = (now: number) => {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
};
const day = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export type Meter = { used: number; limit: number };
export type ProdlikeAllowanceView = {
  /** This month's window (UTC): usage counts from since, and resets at resetsAt. */
  since: number;
  resetsAt: number;
  spans: Meter;
  errors: Meter;
  /** Only when Dorks runs the org's Neon project (hosted); null with the org's own Neon or no data. */
  hosted: { storageGb: Meter; computeCuHours: Meter } | null;
  /** What is paused now and why, in words for the person reading; null when nothing is. */
  paused: { traces: string | null; data: string | null };
};

const round = (n: number, places = 2) => Math.round(n * 10 ** places) / 10 ** places;
const fmt = (n: number) => n.toLocaleString("en-US");

/** The org's allowance this month, what it used, and what is paused. Cheap: D1 only. */
export async function prodlikeAllowance(env: RuntimeEnv, orgId: string, now = Date.now()): Promise<ProdlikeAllowanceView> {
  const since = monthStart(now);
  const resetsAt = nextMonth(now);
  const [ent, traces, hostedRow, compute] = await Promise.all([
    entitlementsFor(env, orgId),
    env.DB.prepare("select coalesce(sum(spans), 0) as spans, coalesce(sum(errors), 0) as errors from prodlike_trace_usage where org_id = ? and hour >= ?")
      .bind(orgId, Math.floor(since / HOUR))
      .first<{ spans: number; errors: number }>(),
    env.DB.prepare("select usage_snapshot from org_prodlike where org_id = ? and mode = 'hosted'").bind(orgId).first<{ usage_snapshot: string | null }>(),
    env.DB.prepare("select coalesce(sum(compute_seconds), 0) as c from twin_usage where org_id = ? and recorded_at >= ?").bind(orgId, since).first<{ c: number }>(),
  ]);
  const a: ProdlikeAllowance = ent.prodlike;
  const spans = { used: traces?.spans ?? 0, limit: a.spans };
  const errors = { used: traces?.errors ?? 0, limit: a.errors };
  let hosted: ProdlikeAllowanceView["hosted"] = null;
  if (hostedRow) {
    const snap = hostedRow.usage_snapshot ? (JSON.parse(hostedRow.usage_snapshot) as { storageBytes?: number }) : {};
    hosted = {
      storageGb: { used: round((snap.storageBytes ?? 0) / 1e9), limit: a.hostedStorageGb },
      computeCuHours: { used: round((compute?.c ?? 0) / 3600), limit: a.hostedComputeCuHours },
    };
  }
  const resume = `They resume on ${day(resetsAt)}.`;
  const over = (m: Meter) => m.used >= m.limit;
  const tracesPaused =
    spans.limit === 0
      ? "Production-like testing comes with Dorks Teams."
      : over(spans)
        ? `This month's ${fmt(spans.limit)} spans for production-like testing are used up, so boxes stop sending traces and A/B runs pause. ${resume}`
        : over(errors)
          ? `This month's ${fmt(errors.limit)} error events for production-like testing are used up, so boxes stop sending traces and A/B runs pause. ${resume}`
          : null;
  const dataPaused = !hosted
    ? null
    : over(hosted.storageGb)
      ? `Your production copy (${hosted.storageGb.used} GB) is larger than the ${hosted.storageGb.limit} GB that Dorks hosts, so new boxes start without production data. Connect your own Neon to lift the limit.`
      : over(hosted.computeCuHours)
        ? `This month's ${hosted.computeCuHours.limit} compute hours for the production copy Dorks hosts are used up, so new boxes start without production data until ${day(resetsAt)}. Connect your own Neon to lift the limit.`
        : null;
  return { since, resetsAt, spans, errors, hosted, paused: { traces: tracesPaused, data: dataPaused } };
}

/** Configure calls this when it hands a box Dorks' DSN: which org the box's environments belong to, for the hourly reading. */
export async function rememberBox(env: RuntimeEnv, orgId: string, box: string) {
  await env.DB.prepare("insert into prodlike_trace_boxes (box, org_id, created_at) values (?, ?, ?) on conflict (box) do nothing").bind(box, orgId, Date.now()).run();
}

/**
 * The ten-minute cron: reads each full hour of the last six that has not been read yet, spans and errors per box environment, and records
 * them per org (prodlike_trace_usage). An hour is read once its end is two minutes past (Sentry's ingestion), and marked read only when
 * both readings succeeded, so a failure is retried on the next tick.
 */
export async function prodlikeUsageSweep(env: TracesEnv, now = Date.now()) {
  const c = sentryTarget(env);
  if (!c) return { hours: 0 };
  const last = Math.floor((now - 2 * 60_000) / HOUR) - 1; // the newest full hour that has had time to arrive
  const { results } = await env.DB.prepare("select hour from prodlike_trace_hours where hour between ? and ?")
    .bind(last - 5, last)
    .all<{ hour: number }>();
  const done = new Set(results.map((r) => r.hour));
  let hours = 0;
  for (let hour = last - 5; hour <= last; hour++) {
    if (done.has(hour)) continue;
    const w = { start: hour * HOUR, end: (hour + 1) * HOUR };
    try {
      const [spans, errors] = await Promise.all([countsByEnvironment(env, c, "spans", w), countsByEnvironment(env, c, "errors", w)]);
      const perBox = new Map<string, { spans: number; errors: number }>();
      for (const [e, n] of spans) perBox.set(boxOf(e), { spans: (perBox.get(boxOf(e))?.spans ?? 0) + n, errors: perBox.get(boxOf(e))?.errors ?? 0 });
      for (const [e, n] of errors) perBox.set(boxOf(e), { spans: perBox.get(boxOf(e))?.spans ?? 0, errors: (perBox.get(boxOf(e))?.errors ?? 0) + n });
      const boxes = [...perBox.keys()];
      const owners = new Map<string, string>();
      for (let i = 0; i < boxes.length; i += 90) {
        const chunk = boxes.slice(i, i + 90);
        const { results: rows } = await env.DB.prepare(`select box, org_id from prodlike_trace_boxes where box in (${chunk.map(() => "?").join(", ")})`)
          .bind(...chunk)
          .all<{ box: string; org_id: string }>();
        for (const r of rows) owners.set(r.box, r.org_id);
      }
      const perOrg = new Map<string, { spans: number; errors: number }>();
      for (const [box, u] of perBox) {
        const org = owners.get(box);
        if (!org) continue; // a box from before metering (or a test environment): nobody's allowance
        const t = perOrg.get(org) ?? { spans: 0, errors: 0 };
        perOrg.set(org, { spans: t.spans + u.spans, errors: t.errors + u.errors });
      }
      await env.DB.batch([
        ...[...perOrg].map(([org, u]) =>
          env.DB.prepare(
            "insert into prodlike_trace_usage (org_id, hour, spans, errors, recorded_at) values (?, ?, ?, ?, ?) on conflict (org_id, hour) do update set spans = excluded.spans, errors = excluded.errors, recorded_at = excluded.recorded_at",
          ).bind(org, hour, u.spans, u.errors, now),
        ),
        env.DB.prepare("insert into prodlike_trace_hours (hour, recorded_at) values (?, ?) on conflict (hour) do nothing").bind(hour, now),
      ]);
      hours++;
    } catch (e) {
      console.error(`prodlike usage: hour ${hour} not read:`, e instanceof Error ? e.message : e);
    }
  }
  return { hours };
}

/** Whether new box branches are paused for the org (hosted data past its allowance); the reason when they are. */
export async function hostedDataPaused(env: RuntimeEnv, orgId: string): Promise<string | null> {
  const hosted = await env.DB.prepare("select 1 as ok from org_prodlike where org_id = ? and mode = 'hosted'").bind(orgId).first();
  if (!hosted) return null;
  return (await prodlikeAllowance(env, orgId)).paused.data;
}
