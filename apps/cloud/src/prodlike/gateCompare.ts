// Prod-like testing, the gate's comparison (gate.ts runs it): base against head, route by route. Pure, no runtime imports, so the unit
// tests load it as it is.
import type { CheckConclusion } from "../github/checks";
import type { RouteMetrics } from "./tracesSentry";

/** One route in one round of one half, as the box measured it. */
export type ClientRoute = { requests: number; failures: number; p95Ms: number | null };
export type Half = { sha: string; rounds: Record<string, ClientRoute>[] };
export type ServerHalf = { routes: RouteMetrics[]; errors: { issue: string; title: string; count: number }[] } | null;

export type RouteRow = {
  route: string;
  requests: [number, number];
  /** Client p95, median over rounds. */
  p95Ms: [number | null, number | null];
  /** Rounds in which head's p95 was more than 20% above base's. */
  slowerRounds: number;
  rounds: number;
  errorRate: [number | null, number | null];
  dbPerRequest: [number | null, number | null];
  serverP95Ms: [number | null, number | null];
  findings: string[];
};
export type Comparison = { verdict: CheckConclusion; rows: RouteRow[]; newErrors: { issue: string; title: string; count: number }[]; notes: string[] };

export const THRESHOLDS = { p95Slower: 1.2, p95Rounds: 3, minRequests: 5, errorRatePoints: 0.01, errorRateFactor: 2, dbGrowth: 1.5 };

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};
const round2 = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);

export function compare(base: Half, head: Half, server: { base: ServerHalf; head: ServerHalf }, T = THRESHOLDS): Comparison {
  const routes = new Set<string>();
  for (const h of [base, head]) for (const r of h.rounds) for (const k of Object.keys(r)) routes.add(k);
  for (const h of [server.base, server.head]) for (const r of h?.routes ?? []) routes.add(r.route);
  const notes: string[] = [];
  const rows: RouteRow[] = [];
  let failed = false;
  const sum = (h: Half, route: string, k: "requests" | "failures") => h.rounds.reduce((a, r) => a + (r[route]?.[k] ?? 0), 0);
  for (const route of [...routes].sort()) {
    const findings: string[] = [];
    const req: [number, number] = [sum(base, route, "requests"), sum(head, route, "requests")];
    const fail: [number, number] = [sum(base, route, "failures"), sum(head, route, "failures")];
    const sb = server.base?.routes.find((r) => r.route === route) ?? null;
    const sh = server.head?.routes.find((r) => r.route === route) ?? null;
    // p95: round by round, so one noisy round cannot fail the check.
    const pairs = base.rounds.map((r, i) => [r[route]?.p95Ms ?? null, head.rounds[i]?.[route]?.p95Ms ?? null] as const);
    const counted = pairs.filter(([b, h], i) => b !== null && h !== null && (base.rounds[i]![route]?.requests ?? 0) >= T.minRequests && (head.rounds[i]![route]?.requests ?? 0) >= T.minRequests);
    const slower = counted.filter(([b, h]) => h! > b! * T.p95Slower).length;
    if (slower >= T.p95Rounds) ((failed = true), findings.push(`p95 more than ${Math.round((T.p95Slower - 1) * 100)}% slower in ${slower} of ${counted.length} rounds`));
    else if (slower > 0 && counted.length < T.p95Rounds) findings.push(`slower in ${slower} of ${counted.length} rounds (too few rounds to judge)`);
    // Compare each source like-for-like. Sampling must not hide a regression observed by the HTTP replay.
    type Rates = [number | null, number | null];
    const worse = ([base, head]: Rates) => head !== null && head > Math.max((base ?? 0) + T.errorRatePoints, (base ?? 0) * T.errorRateFactor);
    const http: Rates = [req[0] ? fail[0] / req[0] : null, req[1] ? fail[1] / req[1] : null];
    const telemetry: Rates | null = sb?.failureRate != null && sh?.failureRate != null ? [sb.failureRate, sh.failureRate] : null;
    const er = telemetry && (worse(telemetry) || !worse(http)) ? telemetry : http;
    if (worse(er)) ((failed = true), findings.push(`error rate ${pct(er[0])} → ${pct(er[1])}`));
    // Queries per request: an N+1 shows as a jump of at least one query and 50%.
    const db: [number | null, number | null] = [sb?.dbPerRequest ?? null, sh?.dbPerRequest ?? null];
    if (db[0] !== null && db[1] !== null && db[1] - db[0] >= 1 && db[1] >= db[0] * T.dbGrowth) ((failed = true), findings.push(`queries per request ${db[0]} → ${db[1]}`));
    if (!req[0] && req[1]) findings.push("new in head");
    rows.push({
      route,
      requests: req,
      p95Ms: [
        round2(median(base.rounds.map((r) => r[route]?.p95Ms).filter((v): v is number => typeof v === "number"))),
        round2(median(head.rounds.map((r) => r[route]?.p95Ms).filter((v): v is number => typeof v === "number"))),
      ],
      slowerRounds: slower,
      rounds: counted.length,
      errorRate: [round2(er[0]), round2(er[1])],
      dbPerRequest: db,
      serverP95Ms: [sb?.p95Ms ?? null, sh?.p95Ms ?? null],
      findings,
    });
  }
  const baseIssues = new Set((server.base?.errors ?? []).map((e) => e.issue));
  const newErrors = (server.head?.errors ?? []).filter((e) => !baseIssues.has(e.issue));
  if (newErrors.length) failed = true;
  const total = rows.reduce((a, r) => a + r.requests[0] + r.requests[1], 0);
  if (!server.base || !server.head) notes.push("No Sentry data: compared on the box's own measurements only (no error groups, no queries per request).");
  if (!total) notes.push("No requests were made: nothing to compare.");
  const verdict: CheckConclusion = failed ? "failure" : total ? "success" : "neutral";
  return { verdict, rows, newErrors, notes };
}

const pct = (v: number | null) => (v === null ? "–" : `${Math.round(v * 1000) / 10}%`);
const ms = (v: number | null) => (v === null ? "–" : `${Math.round(v)}`);
const pair = (p: [number | null, number | null], f: (v: number | null) => string) => `${f(p[0])} → ${f(p[1])}`;

export function markdown(c: Comparison, run: { baseSha: string; headSha: string; rounds: number }): { title: string; summary: string } {
  const failing = c.rows.filter((r) => r.findings.some((f) => !f.includes("too few") && f !== "new in head"));
  const title =
    c.verdict === "failure"
      ? `${c.newErrors.length ? `${c.newErrors.length} new error group(s)` : ""}${c.newErrors.length && failing.length ? ", " : ""}${failing.length ? `${failing.length} route(s) regressed` : ""}`
      : c.verdict === "success"
        ? `No regression on ${c.rows.length} route(s), ${run.rounds} round(s)`
        : "Nothing to compare";
  const lines = [
    `A/B on the same box and the same branch data: base \`${run.baseSha.slice(0, 7)}\` vs head \`${run.headSha.slice(0, 7)}\`, ${run.rounds} round(s) each.`,
    "",
    "| Route | Requests | p95 ms (box) | p95 ms (server) | Error rate | Queries/request | Result |",
    "|---|---|---|---|---|---|---|",
    ...c.rows.map(
      (r) =>
        `| \`${r.route.replaceAll("|", "\\|")}\` | ${r.requests[0]} / ${r.requests[1]} | ${pair(r.p95Ms, ms)} | ${pair(r.serverP95Ms, ms)} | ${pair(r.errorRate, pct)} | ${pair(r.dbPerRequest, (v) => (v === null ? "–" : String(v)))} | ${r.findings.length ? r.findings.join("; ") : "ok"} |`,
    ),
  ];
  if (c.newErrors.length) lines.push("", "**New error groups in head:**", ...c.newErrors.map((e) => `- ${e.title.replaceAll("\n", " ").slice(0, 200)} (${e.count})`));
  if (c.notes.length) lines.push("", ...c.notes.map((n) => `_${n}_`));
  lines.push(
    "",
    `Fails on: a new error group; a route's error rate up by more than max(1 point, 2x); queries per request up by 1 and 50%; p95 more than 20% slower in ${THRESHOLDS.p95Rounds} or more rounds.`,
  );
  return { title, summary: lines.join("\n") };
}
