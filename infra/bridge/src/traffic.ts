import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

// Production traffic, sanitized, as a Verification load (docs/services.md, "Production traffic as load"): the `verification_traffic` MCP
// tool and `dorks verification traffic <file>`. The agent hands it what production served (a HAR, an access log, an NDJSON request log,
// a Sentry span or transaction export); it keeps the read requests, strips everything personal, weights each route by its share of the
// traffic and writes a load file `verification_run` replays (.dorks/load/traffic.json, reviewed in the PR like any code).
//
// Sanitizing is fail-closed: a request whose path holds an email, a token or a long secret is dropped (it cannot be replayed and must
// not be kept); query parameters with a sensitive name or value go; headers, cookies, bodies, hosts and client addresses are never read.
// The file is then scanned again, whole, and nothing is written when anything personal is left.

export class TrafficError extends Error {}

export type TrafficRequest = { path: string; route?: string; method?: "HEAD"; weight: number };
export type TrafficResult = {
  requests: TrafficRequest[];
  /** What came in, what was kept and why the rest was dropped. */
  stats: { seen: number; kept: number; routes: number; dropped: Record<string, number>; strippedParams: number; format: string };
};

type Hit = { method: string; url: string; route?: string; count: number; status?: number };

const READ = new Set(["GET", "HEAD"]);
const STATIC = /\.(?:js|mjs|css|map|png|jpe?g|gif|svg|ico|webp|avif|woff2?|ttf|eot|otf|mp4|webm|mp3|wasm|txt|xml)$/i;

// What is personal or secret, in a path segment, a query value or anywhere in the written file.
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/;
const KNOWN_KEY = /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bxox[abpr]-[A-Za-z0-9-]{10,}|\bAKIA[0-9A-Z]{16}\b/;
const BEARER = /\bbearer\s+[A-Za-z0-9._~+/-]{12,}/i;
/** A phone number: digits with a + or separators (a bare run of digits is an id). */
const PHONE = /^(?=.*[+\s().-])\+?[\d\s().-]{9,}$/;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const CARD = /\b(?:\d[ -]?){13,19}\b/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC = /^\d+$/;
const HEX_ID = /^[0-9a-f]{16,32}$/i; // Mongo ids, md5s: row ids, not secrets (longer hex is treated as a token)
/** A long run of mixed letters and digits: a token, a session id, a signed key. */
const SECRETISH = (s: string) => s.length >= 20 && /[A-Za-z]/.test(s) && /\d/.test(s) && /^[A-Za-z0-9_\-+/=.~%]+$/.test(s) && !UUID.test(s) && !HEX_ID.test(s);
const SENSITIVE_PARAM =
  /^(?:.*(?:token|secret|password|passwd|pwd|auth|session|sig|signature|key|credential|otp|nonce|jwt|cookie|ssn|email|e-mail|phone|mobile|address|dob|birth|card|cvv|iban|account)|code|state|name|first_?name|last_?name|q|query|search|ip)$/i;

/** Whether a value is personal or secret, wherever it appears. */
function personal(v: string): string | null {
  let d = v;
  try {
    d = decodeURIComponent(v);
  } catch {}
  if (EMAIL.test(d)) return "email";
  if (JWT.test(d)) return "token";
  if (KNOWN_KEY.test(d)) return "key";
  if (BEARER.test(d)) return "token";
  if (luhnCard(d)) return "card";
  return null;
}

function luhnCard(s: string): boolean {
  const m = s.match(CARD);
  if (!m) return false;
  const digits = m[0].replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
    sum += n;
  }
  return sum % 10 === 0;
}

// ---- reading the formats

/** One object of a JSON export: a request log line, a Sentry span or transaction row, or an entry of our own load format. */
function hitOf(o: Record<string, unknown>): Hit | null {
  const str = (...ks: string[]) => ks.map((k) => o[k]).find((v): v is string => typeof v === "string" && v.length > 0);
  const transaction = str("transaction", "span.description", "name");
  // A Sentry transaction is named "GET /items/:id": its method and route.
  const named = transaction?.match(/^([A-Z]+)\s+(\/\S*)$/);
  const method = (str("method", "http.method", "http.request.method", "request.method", "request_method") ?? named?.[1] ?? "GET").toUpperCase();
  const url = str("url", "path", "http.url", "http.target", "url.full", "url.path", "request.url", "request_uri", "uri", "request");
  const route = str("route", "http.route") ?? named?.[2];
  if (!url && !route) return null;
  return { method, url: url ?? route!, route, count: countOf(o), status: statusOf(o) };
}

const first = (o: Record<string, unknown>, keys: string[]) => keys.map((k) => o[k]).find((v) => v !== undefined);

/** How many requests a row stands for (a Sentry aggregate's count), else 1. */
function countOf(o: Record<string, unknown>): number {
  const n = Number(first(o, ["count", "count()", "hits", "requests", "weight"]) ?? 1);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function statusOf(o: Record<string, unknown>): number | undefined {
  const n = Number(first(o, ["status", "http.status_code", "http.response.status_code", "status_code"]));
  return Number.isFinite(n) ? n : undefined;
}

// Common and combined log formats, nginx and Apache: `"GET /items/7?x=1 HTTP/1.1" 200`.
const LOG_LINE = /"([A-Z]+) (\S+) HTTP\/[\d.]+" (\d{3})/;

/** Reads a traffic export: HAR, a JSON list (or {data|requests|entries: [...]}), NDJSON, or an access log. */
export function parseTraffic(text: string): { hits: Hit[]; format: string } {
  const t = text.trim();
  if (!t) throw new TrafficError("the file is empty");
  if (t.startsWith("{") || t.startsWith("[")) {
    let doc: unknown;
    try {
      doc = JSON.parse(t);
    } catch {
      doc = undefined;
    }
    if (doc !== undefined) {
      const har = (doc as { log?: { entries?: unknown } }).log?.entries;
      if (Array.isArray(har)) {
        const hits = har.flatMap((e: any) =>
          typeof e?.request?.url === "string" ? [{ method: String(e.request.method ?? "GET").toUpperCase(), url: e.request.url, count: 1, status: Number(e.response?.status) || undefined }] : [],
        );
        return { hits, format: "HAR" };
      }
      const list = Array.isArray(doc) ? doc : ((doc as any).data ?? (doc as any).requests ?? (doc as any).entries);
      if (!Array.isArray(list)) throw new TrafficError("a JSON file must be a HAR, a list of requests, or {data: [...]} (a Sentry export)");
      return {
        hits: list.flatMap((x) =>
          x && typeof x === "object" ? [hitOf(x as Record<string, unknown>)].filter((h): h is Hit => !!h) : typeof x === "string" ? [{ method: "GET", url: x, count: 1 }] : [],
        ),
        format: "JSON",
      };
    }
  }
  const lines = t.split(/\r?\n/).filter((l) => l.trim());
  if (lines.every((l) => l.trim().startsWith("{"))) {
    const hits: Hit[] = [];
    for (const l of lines) {
      try {
        const h = hitOf(JSON.parse(l));
        if (h) hits.push(h);
      } catch {}
    }
    return { hits, format: "NDJSON" };
  }
  const hits = lines.flatMap((l) => {
    const m = l.match(LOG_LINE);
    return m ? [{ method: m[1]!, url: m[2]!, count: 1, status: Number(m[3]) }] : [];
  });
  if (!hits.length) throw new TrafficError("no requests found: give a HAR, a JSON or NDJSON request log, a Sentry export, or an nginx/Apache access log");
  return { hits, format: "access log" };
}

// ---- sanitizing

type Clean = { path: string; route: string } | { drop: string };

/** One URL, sanitized: the path and the safe query parameters, and the route it belongs to. */
function sanitize(url: string, route: string | undefined, counter: { strippedParams: number }): Clean {
  let u: URL;
  try {
    u = new URL(url, "http://x");
  } catch {
    return { drop: "unreadable" };
  }
  if (!u.pathname.startsWith("/")) return { drop: "unreadable" };
  const segments: string[] = [];
  for (const s of u.pathname.split("/")) {
    const t = segment(s);
    if (t.drop) return { drop: t.drop };
    segments.push(t.template!);
  }
  if (STATIC.test(u.pathname)) return { drop: "static file" };
  const q = safeQuery(u.searchParams, counter);
  // A route from the export (Sentry's transaction name) wins: it is what the box's numbers are compared under.
  const r = route?.startsWith("/") && !personal(route) ? route.split("?")[0]! : segments.join("/") || "/";
  return { path: u.pathname + (q ? `?${q}` : ""), route: r };
}

/** One path segment: its place in the route (an id becomes :id), or why the request is dropped. */
function segment(s: string): { template?: string; drop?: string } {
  if (!s) return { template: s };
  let d = s;
  try {
    d = decodeURIComponent(s);
  } catch {}
  const kind = personal(d);
  if (kind) return { drop: kind === "token" || kind === "key" ? "a token in the path" : "personal data in the path" };
  if (SECRETISH(d)) return { drop: "a token in the path" };
  if (NUMERIC.test(d)) return { template: ":id" };
  if (UUID.test(d)) return { template: ":uuid" };
  if (HEX_ID.test(d)) return { template: ":hash" };
  if (PHONE.test(d) || IPV4.test(d)) return { drop: "personal data in the path" };
  return { template: s };
}

/** The query parameters that are safe to keep; the rest (sensitive names, personal or secret values) are counted and dropped. */
function safeQuery(params: URLSearchParams, counter: { strippedParams: number }): string {
  const kept = new URLSearchParams();
  for (const [k, v] of params) {
    if (SENSITIVE_PARAM.test(k) || personal(v) || SECRETISH(v) || PHONE.test(v) || IPV4.test(v)) counter.strippedParams++;
    else kept.append(k, v);
  }
  return kept.toString();
}

/** Why a request is not replayed at all, before its URL is read: a write, an error, or a route with no concrete path. */
function skipReason(h: Hit): { drop: string } | null {
  if (!READ.has(h.method)) return { drop: "writes (bodies are not in traces, and side effects are real)" };
  if (h.status !== undefined && (h.status >= 400 || h.status < 200)) return { drop: h.status >= 500 ? "server errors in production" : "client errors" };
  // A Sentry row with only a route ("/items/:id") has no concrete path to send.
  if (/(^|\/)(:[A-Za-z_]+|\{[^}]+\}|\*)/.test(h.url.split("?")[0]!)) return { drop: "a route with no concrete path (add a sample path for it)" };
  return null;
}

/**
 * Production traffic as a weighted, sanitized load: the read requests, `top` routes by share of traffic (default 30), up to `samples`
 * concrete paths each (default 3, the most frequent), weights from 0.1 to 100 in proportion to each route's hits.
 */
export function trafficLoad(text: string, o: { top?: number; samples?: number } = {}): TrafficResult {
  const { hits, format } = parseTraffic(text);
  const top = o.top ?? 30;
  const samples = o.samples ?? 3;
  const dropped: Record<string, number> = {};
  const drop = (why: string, n: number) => (dropped[why] = (dropped[why] ?? 0) + n);
  const counter = { strippedParams: 0 };
  const routes = new Map<string, { method: string; route: string; hits: number; paths: Map<string, number> }>();
  let seen = 0;
  for (const h of hits) {
    seen += h.count;
    const c = skipReason(h) ?? sanitize(h.url, h.route, counter);
    if ("drop" in c) {
      drop(c.drop, h.count);
      continue;
    }
    const key = `${h.method} ${c.route}`;
    const r = routes.get(key) ?? { method: h.method, route: c.route, hits: 0, paths: new Map() };
    r.hits += h.count;
    r.paths.set(c.path, (r.paths.get(c.path) ?? 0) + h.count);
    routes.set(key, r);
  }
  const ranked = [...routes.values()].sort((a, b) => b.hits - a.hits).slice(0, top);
  if (!ranked.length) throw new TrafficError(`no replayable read requests in the file (${seen} seen; dropped: ${describeDropped(dropped) || "none"})`);
  const most = ranked[0]!.hits;
  const requests: TrafficRequest[] = [];
  for (const r of ranked) {
    const paths = [...r.paths.entries()].sort((a, b) => b[1] - a[1]).slice(0, samples);
    const share = Math.max(0.1, Math.round((r.hits / most) * 1000) / 10);
    for (const [path] of paths) {
      const weight = Math.max(0.1, Math.round((share / paths.length) * 10) / 10);
      requests.push({ path, ...(r.route !== path.split("?")[0] ? { route: r.route } : {}), ...(r.method === "HEAD" ? { method: "HEAD" as const } : {}), weight });
    }
  }
  const kept = ranked.reduce((n, r) => n + r.hits, 0);
  // The whole output, scanned again: nothing is written when anything personal is left.
  const leak = scanForPersonal(JSON.stringify(requests));
  if (leak) throw new TrafficError(`refused: the sanitized load still holds ${leak}; nothing was written`);
  return { requests, stats: { seen, kept, routes: ranked.length, dropped, strippedParams: counter.strippedParams, format } };
}

/** What personal or secret data a text holds, or null: emails, tokens, keys, card numbers. For a load file, a seed or a fixture. */
export function scanForPersonal(text: string): string | null {
  for (const token of text.split(/[\s"'`,;()[\]{}<>]+/)) {
    if (!token) continue;
    const p = personal(token);
    if (p) return `a value that looks like ${p === "email" ? "an email address" : p === "card" ? "a card number" : `a ${p}`} (${mask(token)})`;
  }
  return null;
}

const mask = (s: string) => (s.length <= 6 ? "***" : `${s.slice(0, 3)}…${s.slice(-2)}`);

export function describeDropped(d: Record<string, number>): string {
  return Object.entries(d)
    .sort((a, b) => b[1] - a[1])
    .map(([why, n]) => `${n} ${why}`)
    .join(", ");
}

/** The file `verification_traffic` writes: the requests, and where they came from (the file's name only, never its path). */
export function trafficFile(source: string, r: TrafficResult): string {
  const doc = {
    about: `Production traffic from ${basename(source)} (${r.stats.format}), sanitized by verification_traffic: ${r.stats.kept} of ${r.stats.seen} requests, ${r.stats.routes} routes, weighted by share.`,
    requests: r.requests,
  };
  return JSON.stringify(doc, null, 2) + "\n";
}

const inside = (root: string, p: string) => {
  const r = relative(root, p);
  return !r.startsWith("..") && !isAbsolute(r);
};

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/**
 * The tool: reads `file`, writes the sanitized load to `out` (default .dorks/load/traffic.json) inside `dir`, and says what it kept.
 * The raw export must sit outside the repository, so it cannot be committed by accident.
 */
export function importTraffic(o: { file: string; dir: string; out?: string; top?: number; samples?: number }): string {
  const root = real(o.dir);
  const source = resolve(o.dir, o.file);
  if (inside(root, real(source))) throw new TrafficError(`${o.file} is inside the repository, where it could be committed with production's data in it: move it out (e.g. to /tmp) and run again`);
  let text: string;
  try {
    text = readFileSync(source, "utf8");
  } catch (e) {
    throw new TrafficError(`cannot read ${o.file}: ${(e as NodeJS.ErrnoException).code ?? "error"}`);
  }
  const r = trafficLoad(text, { top: o.top, samples: o.samples });
  const out = resolve(root, o.out ?? ".dorks/load/traffic.json");
  if (!inside(root, out) || !out.endsWith(".json")) throw new TrafficError("out must be a .json file inside the repository, e.g. .dorks/load/traffic.json");
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, trafficFile(source, r));
  return describeTraffic(relative(root, out), r);
}

export function describeTraffic(out: string, r: TrafficResult): string {
  const s = r.stats;
  return [
    `Wrote ${out}: ${r.requests.length} requests over ${s.routes} routes, from ${s.kept} of ${s.seen} production requests (${s.format}).`,
    s.strippedParams ? `Stripped ${s.strippedParams} query parameters (sensitive names or personal values).` : "",
    Object.keys(s.dropped).length ? `Dropped: ${describeDropped(s.dropped)}.` : "",
    `Top routes: ${[...new Set(r.requests.map((x) => x.route ?? x.path.split("?")[0]))].slice(0, 8).join(", ")}.`,
    "verification_run replays it with no paths needed (it reads .dorks/load/*.json). Review the file, then commit it with your change.",
  ]
    .filter(Boolean)
    .join("\n");
}
