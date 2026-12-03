import { buildVerification, verificationRequest, type BuildVerification, type VerificationStep } from "@dorks/shared";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { BoxGit } from "./box-git";
import { signalGroup, stopGroup } from "./process-group";
import { listening, type ServiceStatus } from "./services";

// The Verification's A/B run on the box (docs/services.md, "Verification"; dorks-cloud docs/prod-like-testing.md, "Gate"): the
// `verification_run` MCP tool and `dorks verification run`. It runs the PR's base and its head one after the other on this box, on the same
// port, each against a fresh branch of scrubbed production when the server gives one (`databases`: neither half sees what the other, or
// the agent, wrote), replays the same load against both, and measures every route itself. Each half reports to Sentry under its own
// environment (box-<id>-base, box-<id>-head). The server reads Sentry for both halves, compares, and posts the `Dorks / Verification`
// check on the head commit.
//
// What to run comes from, in order: the repository's .dorks/verification.json (reviewed in the PR like any code), the build's Verification
// (`verification` in configure: set on the build's page, or proposed with machine_draft and approved), else the build's only service with a
// port. The load: the tool's `paths`, then the plan's `load` (requests inline, or script files), else .dorks/load/*.mjs.
//
//   { "service": "web",                       a build service by name, or {command, port, ready?, cwd?}
//     "ready": "/health",                     the path that answers once it is up (default /)
//     "setup": "npm ci",                      once per checkout, again only when it or a lockfile changes (optional)
//     "seed": "node .dorks/seed.mjs",         data the branch lacks, before a half's first request (optional)
//     "migrate": "npm run migrate",           before each half, on its own branch (head only, on a shared database) (optional)
//     "load": [{ "path": "/items/7", "route": "/items/:id", "weight": 3 }, ".dorks/load/*.mjs"],
//     "rounds": 3, "requests": 200, "concurrency": 4,
//     "profile": "steady" }                   or "stress": each round doubles the concurrency (4, 8, 16), the same for both halves
//
// A load script exports a list of requests ({path, method?, route?, weight?, headers?, body?}) or a function the runner calls again
// and again with a small HTTP client until the round's request count is reached. A .json load file is a list of requests, or
// {requests: [...]}: what `verification_traffic` writes from production's traffic (traffic.ts). Only GET and HEAD are sent unless the team allows
// writes (server setting `writes`): the branch's data is scrubbed, but the app's side effects (mail, payments, webhooks) are real.
//
// Fast by default: head runs in the repository itself (installed and warm; uncommitted changes included, and then no check is posted),
// base in a checkout kept for the box's life, each half's service starts once and serves all its rounds, and a setup runs again only
// when its command or a lockfile changes.

export type ServiceSpec = { command: string; port: number; ready?: string; cwd?: string; name?: string };
export type Req = { method: string; path: string; route?: string; weight?: number; headers?: Record<string, string>; body?: string };
export type LoadEntry = string | Partial<Req>;
export type Plan = {
  service: ServiceSpec;
  setup?: string;
  seed?: string;
  migrate?: string;
  load: LoadEntry[];
  rounds: number;
  requests: number;
  concurrency: number;
  /** steady: every round at `concurrency`; stress: each round doubles it (capped at MAX_STRESS), the same for base and head. */
  profile: Profile;
  /** Where the plan came from, for the result. */
  source: "repository" | "build";
};
export type Profile = "steady" | "stress";
export type LoadScript = { file: string; requests?: Req[]; fn?: (http: Http) => Promise<void> };
export type RouteStats = { requests: number; failures: number; p95Ms: number | null };
/** How a route answered in one round, kept on the box (the server's RouteStats stay as they are): 2xx/3xx, and 4xx. */
export type Answers = Record<string, { ok: number; client: number }>;
export type Http = {
  get: (path: string, opts?: { route?: string; headers?: Record<string, string> }) => Promise<{ status: number; body: string }>;
  head: (path: string, opts?: { route?: string; headers?: Record<string, string> }) => Promise<{ status: number; body: string }>;
  request: (method: string, path: string, opts?: { route?: string; headers?: Record<string, string>; body?: string }) => Promise<{ status: number; body: string }>;
};
/** The session's build, from the bridge (`verification` rpc): its Verification and services, and the work directory service paths start from. */
export type BuildContext = { verification: BuildVerification | null; services: Pick<ServiceStatus, "name" | "command" | "cwd" | "port" | "state">[]; workDir: string };

export class PlanError extends Error {}
class ReadOnlyLoadError extends PlanError {}

const READ = new Set(["GET", "HEAD"]);
const PLAN_FILE = ".dorks/verification.json";
/** Earlier filenames, in precedence order after the canonical one. */
const LEGACY_PLAN_FILES = [".dorks/preview-env.json", ".dorks/prodlike.json"];
const DEFAULT_LOAD = [".dorks/load/*.mjs", ".dorks/load/*.json"];
/** The stress profile's ceiling: the box's own CPU runs the load and the service, so past this the box is measured, not the change. */
export const MAX_STRESS = 64;

const EXAMPLE =
  `Fastest: call verification_run with the paths your change touches, e.g. {"paths": ["/api/items", "/api/items/7"]}. To keep them for every run, ` +
  `write ${PLAN_FILE} (reviewed in the PR like any code), e.g. { "service": "web", "ready": "/health", "load": [{ "path": "/api/items" }, ` +
  `{ "path": "/api/items/7", "route": "/api/items/:id", "weight": 3 }] }, where "service" is one of the build's services (service_list) ` +
  `or {"command": "npm start", "port": 3000}; or ask the owner to set the Verification on the build's page.`;

type RawPlan = Record<string, unknown>;

/** The repository's plan and its filename, or null when there is none. */
function readRepoPlan(dir: string): { name: string; raw: RawPlan } | null {
  const name = [PLAN_FILE, ...LEGACY_PLAN_FILES].find((f) => existsSync(join(dir, f)));
  if (!name) return null;
  const path = join(dir, name);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new PlanError(`${name} is not valid JSON: ${(e as Error).message}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new PlanError(`${name} must be a JSON object`);
  return { name, raw: raw as RawPlan };
}

/** .dorks/verification.json in `dir` alone, without a build. */
export function readPlan(dir: string): Plan {
  const file = readRepoPlan(dir);
  if (!file) throw new PlanError(`No ${PLAN_FILE} in this repository and no Verification on the build. ${EXAMPLE}`);
  return resolvePlan({ repo: file.raw, build: null, repoRoot: dir });
}

/** The real path of `p`, through its deepest existing ancestor when it does not exist yet. */
function realPath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    const parent = dirname(p);
    return parent === p ? p : join(realPath(parent), basename(p));
  }
}

function buildServiceSpec(name: string, build: BuildContext | null, repoRoot: string, what: string): ServiceSpec {
  const s = build?.services.find((x) => x.name === name);
  if (!s)
    throw new PlanError(
      `${what}: no build service is called "${name}"${build?.services.length ? ` (the build has ${build.services.map((x) => x.name).join(", ")})` : " (this build has no services)"}`,
    );
  if (!s.port) throw new PlanError(`${what}: the build service "${name}" has no port, so nothing can send it requests`);
  // A build service's directory is under ~/work. The run needs it relative to the repository, so base's checkout runs it in the same place.
  // Real paths on both sides: git names the repository by its real path (/private/tmp on macOS, a symlinked home), the build by its own.
  const rel = relative(realPath(repoRoot), realPath(resolve(build!.workDir, s.cwd ?? "")));
  const inside = !rel.startsWith("..") && !isAbsolute(rel);
  return { command: s.command, port: s.port, cwd: inside && rel ? rel : undefined, name: s.name };
}

/** The build's Verification, checked (configure hands it over unchecked by the server's version). */
function verificationOf(build: BuildContext | null): BuildVerification | null {
  if (!build?.verification) return null;
  const t = buildVerification.safeParse(build.verification);
  if (!t.success) throw new PlanError(`the build's Verification is not valid: ${t.error.issues[0]?.message ?? "invalid"}`);
  return t.data;
}

/** The file's service (an object, or a build service's name), the Verification's, else the build's only one with a port. */
function planService(repo: RawPlan | null, verification: BuildVerification | null, build: BuildContext | null, repoRoot: string): ServiceSpec {
  const s = repo?.service;
  if (typeof s === "string") return buildServiceSpec(s, build, repoRoot, PLAN_FILE);
  if (s !== undefined) {
    const x = s as Record<string, unknown>;
    const port = x?.port as number;
    if (!x || typeof x !== "object" || typeof x.command !== "string" || !x.command.trim() || !Number.isInteger(port) || port < 1 || port > 65535)
      throw new PlanError(`${PLAN_FILE}: service must be the name of a build service, or {command, port, ready?, cwd?}`);
    return { command: x.command, port, ready: typeof x.ready === "string" ? x.ready : undefined, cwd: typeof x.cwd === "string" ? x.cwd : undefined };
  }
  if (verification?.service) return buildServiceSpec(verification.service, build, repoRoot, "the build's Verification");
  const withPort = (build?.services ?? []).filter((x) => x.port);
  if (withPort.length === 1) return buildServiceSpec(withPort[0]!.name, build, repoRoot, "the build");
  throw new PlanError(
    withPort.length
      ? `Which service should the run start? The build has ${withPort.map((x) => x.name).join(", ")}: name one as "service" in ${PLAN_FILE} or the build's Verification. ${EXAMPLE}`
      : `Nothing says which server to start: no ${PLAN_FILE}, and the build has no service with a port. ${EXAMPLE}`,
  );
}

/** A command field of the file. */
function command(repo: RawPlan | null, k: string): string | undefined {
  const v = repo?.[k];
  if (v !== undefined && (typeof v !== "string" || !v.trim())) throw new PlanError(`${PLAN_FILE}: ${k} must be a command (a string)`);
  return v as string | undefined;
}

// Field by field: the file's fields over the build's Verification.

/** `ready` belongs to the service: the build's only when the file names no service of its own. */
function planReady(repo: RawPlan | null, verification: BuildVerification | null): string | undefined {
  if (typeof repo?.ready === "string") return repo.ready;
  return repo?.service === undefined ? verification?.ready : undefined;
}

function planCommands(repo: RawPlan | null, verification: BuildVerification | null): Pick<Plan, "setup" | "seed" | "migrate"> {
  return {
    setup: command(repo, "setup"),
    seed: command(repo, "seed") ?? verification?.seed,
    migrate: command(repo, "migrate") ?? command(repo, "migrations") ?? verification?.migrations, // `migrations`: the build's name for it
  };
}

function planLoad(repo: RawPlan | null, verification: BuildVerification | null, where: string): LoadEntry[] {
  const load = repo?.load ?? verification?.load;
  if (load !== undefined && (!Array.isArray(load) || !load.every((x) => typeof x === "string" || (x && typeof x === "object"))))
    throw new PlanError(`${where}: load must be a list of requests ({path, route?, weight?}) or script files`);
  return (load as LoadEntry[] | undefined) ?? [];
}

/** The plan's load profile: steady unless it says stress. */
function planProfile(v: unknown, where: string): Profile {
  if (v === undefined) return "steady";
  if (v !== "steady" && v !== "stress") throw new PlanError(`${where}: profile must be "steady" or "stress"`);
  return v;
}

/**
 * The plan: the repository's file (`repo`) over the build's Verification, over the build's only service with a port. Throws a PlanError
 * that says what to write when nothing names a service.
 */
export function resolvePlan(o: { repo: RawPlan | null; build: BuildContext | null; repoRoot: string }): Plan {
  const { repo, build, repoRoot } = o;
  const verification = verificationOf(build);
  const where = repo ? PLAN_FILE : "the build's Verification";
  const int = (k: "rounds" | "requests" | "concurrency", def: number, min: number, max: number) => {
    const v = repo?.[k] ?? verification?.[k] ?? def;
    if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) throw new PlanError(`${where}: ${k} must be a whole number from ${min} to ${max}`);
    return v as number;
  };
  const service = planService(repo, verification, build, repoRoot);
  const ready = planReady(repo, verification);
  if (ready !== undefined) service.ready = ready;
  if (service.ready !== undefined && !service.ready.startsWith("/")) throw new PlanError(`${where}: ready must be a path, like /health`);
  const profile = planProfile(repo ? repo.profile : verification?.profile, where);
  return {
    service,
    ...planCommands(repo, verification),
    load: planLoad(repo, verification, where),
    rounds: int("rounds", 3, 1, 10),
    requests: int("requests", 200, 10, 5000),
    concurrency: int("concurrency", 4, 1, 32),
    profile,
    source: repo ? "repository" : "build",
  };
}

/** The files a plan's load list names, inside `dir` (a trailing *.mjs or *.json is a directory's files of that kind). */
export function loadFiles(dir: string, patterns: string[], opts: { allowNone?: boolean } = {}): string[] {
  const out: string[] = [];
  for (const p of patterns) {
    const glob = p.match(/\/\*\.(m?js|json)$/)?.[1];
    const abs = resolve(dir, glob ? p.slice(0, -`/*.${glob}`.length) : p);
    if (relative(dir, abs).startsWith("..") || isAbsolute(relative(dir, abs))) throw new PlanError(`load file ${p} is outside the repository`);
    if (glob) {
      if (!existsSync(abs)) continue;
      const kind = glob === "json" ? /\.json$/ : /\.m?js$/;
      for (const f of readdirSync(abs).sort()) if (kind.test(f)) out.push(join(abs, f));
    } else if (existsSync(abs)) out.push(abs);
    else throw new PlanError(`load file ${p} does not exist`);
  }
  if (!out.length && !opts.allowNone) throw new PlanError(`No load scripts: add one under .dorks/load/, or give requests inline. ${EXAMPLE}`);
  return out;
}

function requireWriteAllowance(method: string, path: string, writes: boolean, where = "") {
  if (READ.has(method) || writes) return;
  throw new ReadOnlyLoadError(`${where}${method} ${path} is a write, and this team's load is read-only (GET and HEAD). An owner can allow writes in Settings › Verification.`);
}

/** One request (inline in a plan, a build's Verification, a load script or the tool's `paths`), checked; a write is refused unless allowed. */
export function checkRequest(r: unknown, writes: boolean, where: string): Req {
  const v = typeof r === "string" ? { path: r } : r;
  const p = verificationRequest.passthrough().safeParse(v && typeof v === "object" && typeof (v as Req).method === "string" ? { ...v, method: (v as Req).method.toUpperCase() } : v);
  if (!p.success) throw new PlanError(`${where}: ${p.error.issues[0]?.message ?? "a request is {path, method?, route?, weight?}"}`);
  const x = p.data as Record<string, unknown>;
  const method = p.data.method ?? "GET";
  requireWriteAllowance(method, p.data.path, writes, `${where}: `);
  return {
    method,
    path: p.data.path,
    route: p.data.route,
    weight: p.data.weight ?? 1,
    headers: x.headers && typeof x.headers === "object" ? (x.headers as Record<string, string>) : undefined,
    body: typeof x.body === "string" ? x.body : undefined,
  };
}

/** Imports a load script: a list of requests or a function (a .json file: a list, or {requests}). Writes are refused here unless the team allows them. */
export async function importLoad(file: string, writes: boolean): Promise<LoadScript> {
  if (file.endsWith(".json")) {
    let doc: unknown;
    try {
      doc = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      throw new PlanError(`${file} is not valid JSON: ${(e as Error).message}`);
    }
    const list = Array.isArray(doc) ? doc : (doc as { requests?: unknown } | null)?.requests;
    if (!Array.isArray(list) || !list.length) throw new PlanError(`${file}: a JSON load file is a list of requests ({path, method?, route?, weight?}), or {requests: [...]}`);
    return { file, requests: list.map((r, i) => checkRequest(r, writes, `${file}, request ${i + 1}`)) };
  }
  const mod = (await import(`${pathToFileURL(file).href}?t=${Date.now()}`)) as { default?: unknown; requests?: unknown };
  const v = mod.default ?? mod.requests;
  if (typeof v === "function") return { file, fn: v as LoadScript["fn"] };
  if (!Array.isArray(v) || !v.length) throw new PlanError(`${file}: export default a list of requests ({path, method?, route?, weight?}) or a function (http) => …`);
  return { file, requests: v.map((r, i) => checkRequest(r, writes, `${file}, request ${i + 1}`)) };
}

/** A run's load: the tool's paths, then the plan's inline requests and script files (.dorks/load/*.mjs when it names no file). */
export async function loadScripts(dir: string, entries: LoadEntry[], extra: LoadEntry[], writes: boolean): Promise<LoadScript[]> {
  const inline: Req[] = [];
  const files: string[] = [];
  [...extra, ...entries].forEach((e, i) => {
    if (typeof e === "string" && !e.startsWith("/")) files.push(e);
    else inline.push(checkRequest(e, writes, i < extra.length ? "paths" : `load entry ${i - extra.length + 1}`));
  });
  const fromFiles = files.length ? loadFiles(dir, files) : loadFiles(dir, DEFAULT_LOAD, { allowNone: true });
  const scripts: LoadScript[] = [...(inline.length ? [{ file: "inline", requests: inline }] : []), ...(await Promise.all(fromFiles.map((f) => importLoad(f, writes))))];
  if (!scripts.length) throw new PlanError(`No load: nothing says which requests to send. ${EXAMPLE}`);
  return scripts;
}

export const p95 = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]! * 100) / 100;
};

/** The key a request is counted under: its method and route (or path without the query), as Sentry names transactions. */
export const routeKey = (method: string, path: string, route?: string) => `${method} ${route ?? path.split("?")[0]}`;

/**
 * One round against `origin`: `count` requests from the scripts (weighted lists picked in proportion, functions called in turn),
 * `concurrency` at a time. Returns per-route stats; a failure is a 5xx or a network error.
 */
export async function runLoad(
  origin: string,
  scripts: LoadScript[],
  o: { count: number; concurrency: number; writes: boolean; timeoutMs?: number; answers?: Answers },
): Promise<Record<string, RouteStats>> {
  const times = new Map<string, number[]>();
  const fails = new Map<string, number>();
  let sent = 0;
  const send = async (method: string, path: string, opts: { route?: string; headers?: Record<string, string>; body?: string } = {}) => {
    method = method.toUpperCase();
    requireWriteAllowance(method, path, o.writes);
    if (!path.startsWith("/")) throw new PlanError(`path must start with / (${path})`);
    sent++;
    const key = routeKey(method, path, opts.route);
    const t0 = performance.now();
    let status = 0;
    let body = "";
    try {
      const res = await fetch(origin + path, { method, headers: opts.headers, body: opts.body, signal: AbortSignal.timeout(o.timeoutMs ?? 30_000) });
      body = await res.text();
      status = res.status;
    } catch {
      status = 0;
    }
    const ms = performance.now() - t0;
    if (!times.has(key)) times.set(key, []);
    times.get(key)!.push(ms);
    if (status === 0 || status >= 500) fails.set(key, (fails.get(key) ?? 0) + 1);
    if (o.answers) {
      const a = (o.answers[key] ??= { ok: 0, client: 0 });
      if (status >= 200 && status < 400) a.ok++;
      else if (status >= 400 && status < 500) a.client++;
    }
    return { status, body };
  };
  const http: Http = { get: (p, x) => send("GET", p, x), head: (p, x) => send("HEAD", p, x), request: (m, p, x) => send(m, p, x) };
  // The weighted pool of the list scripts, and the function scripts.
  const pool: Req[] = [];
  for (const s of scripts) for (const r of s.requests ?? []) for (let i = 0; i < Math.round((r.weight ?? 1) * 10); i++) pool.push(r);
  const fns = scripts.filter((s) => s.fn).map((s) => s.fn!);
  let turn = 0;
  const worker = async () => {
    while (sent < o.count) {
      const k = turn++;
      if (fns.length && (!pool.length || k % 2 === 1)) await fns[k % fns.length]!(http);
      else {
        const r = pool[(k * 7919) % pool.length]!;
        await send(r.method, r.path, r);
      }
    }
  };
  await Promise.all(Array.from({ length: o.concurrency }, worker));
  const out: Record<string, RouteStats> = {};
  for (const [k, xs] of times) out[k] = { requests: xs.length, failures: fails.get(k) ?? 0, p95Ms: p95(xs) };
  return out;
}

// ---- processes

function sh(command: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, log: (s: string) => void): Promise<void> {
  return new Promise((res, rej) => {
    const child = spawn("sh", ["-c", command], { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let tail = "";
    const keep = (d: Buffer) => (tail = (tail + d.toString()).slice(-4000));
    child.stdout!.on("data", keep);
    child.stderr!.on("data", keep);
    const timer = setTimeout(() => child.pid && signalGroup(child.pid, "SIGTERM"), timeoutMs);
    child.on("error", (e) => (clearTimeout(timer), rej(new PlanError(`\`${command}\` in ${cwd} could not start: ${e.message}`))));
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) return res();
      log(tail);
      const why = signal ? `stopped by ${signal}${signal === "SIGTERM" ? ` after ${Math.round(timeoutMs / 60_000)} min` : ""}` : `exit ${code}`;
      rej(new PlanError(`\`${command}\` in ${cwd} failed (${why}):\n${tail.trim().split("\n").slice(-15).join("\n")}`));
    });
  });
}

/** Stops the child's whole process group (process-group.ts), so the port is free for the next half. */
async function stop(child: ChildProcess) {
  if (child.pid) await stopGroup(child.pid);
}

const START_MS = 120_000;

/** Starts the service and waits until its ready path answers below 500. The port is checked free first, so what answers is this child. */
async function start(spec: ServiceSpec, dir: string, env: NodeJS.ProcessEnv, log: (s: string) => void, label = "the service"): Promise<ChildProcess> {
  // Something outlived the half before (a daemon the base's command forked off its group, a `docker compose up -d`): it would answer
  // instead of this half, and the run would compare base with itself.
  if (await listening(spec.port))
    throw new PlanError(
      `Port ${spec.port} is still in use before ${label} starts: a process the previous half started outlived it (out of its process group, e.g. a daemon or a container), and it would be measured instead. Make the command run in the foreground.`,
    );
  const child = spawn("sh", ["-c", spec.command], { cwd: resolve(dir, spec.cwd ?? "."), env: { ...env, PORT: String(spec.port) }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let tail = "";
  const keep = (d: Buffer) => (tail = (tail + d.toString()).slice(-4000));
  child.stdout!.on("data", keep);
  child.stderr!.on("data", keep);
  child.on("error", () => {});
  const url = `http://127.0.0.1:${spec.port}${spec.ready ?? "/"}`;
  let last = "no answer";
  for (const end = Date.now() + START_MS; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
    if (child.exitCode !== null || child.signalCode !== null)
      throw new PlanError(`the service (\`${spec.command}\`) exited (${child.exitCode ?? child.signalCode}) before it was ready:\n${tail.trim().split("\n").slice(-15).join("\n")}`);
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      await res.arrayBuffer();
      if (res.status < 500) return child;
      last = `HTTP ${res.status}`;
    } catch {}
  }
  log(tail);
  await stop(child);
  throw new PlanError(`the service did not answer ${url} below 500 within ${START_MS / 1000} s (last: ${last}):\n${tail.trim().split("\n").slice(-15).join("\n")}`);
}

/** Git as this process's user: the MCP server runs as the agent's. */
async function git(dir: string, ...args: string[]): Promise<string> {
  const r = await new BoxGit(process.env).run(args, dir, 15 * 60_000);
  if (r.code !== 0) throw new PlanError(`git ${args.join(" ")}: ${r.stderr.trim() || `exit ${r.code}`}`);
  return r.stdout.trim();
}

/** The PR's base: the merge base of HEAD with the remote's default branch (or `baseRef`). */
export async function baseOf(dir: string, baseRef?: string): Promise<string> {
  if (!baseRef) {
    await git(dir, "fetch", "--quiet", "origin").catch(() => {});
    const head = await git(dir, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD").catch(() => "refs/remotes/origin/main");
    baseRef = head.replace(/^refs\/remotes\//, "");
  }
  return git(dir, "merge-base", "HEAD", baseRef);
}

// ---- checkouts and setup, kept between runs

const LOCKFILES = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock", "Gemfile.lock", "poetry.lock", "uv.lock", "requirements.txt", "go.sum", "Cargo.lock", "composer.lock"];
const CACHE_ROOT = join(tmpdir(), "dorks-verification");
const KEEP_CHECKOUTS = 3;

function lockDigest(dir: string): string {
  const h = createHash("sha256");
  for (const f of LOCKFILES) if (existsSync(join(dir, f))) h.update(f).update(readFileSync(join(dir, f)));
  return h.digest("hex");
}

/** Where the setup that ran in `dir` is recorded (its command and lockfiles), outside the checkout so head's tree stays clean. */
const setupMarker = (dir: string) => join(CACHE_ROOT, `setup-${createHash("sha256").update(dir).digest("hex").slice(0, 16)}`);

/** Base's checkout: a detached worktree per commit, kept (and reused) for the box's life; the oldest are removed. */
async function checkout(repo: string, sha: string): Promise<string> {
  mkdirSync(CACHE_ROOT, { recursive: true });
  const dir = join(CACHE_ROOT, `${createHash("sha256").update(repo).digest("hex").slice(0, 8)}-${sha.slice(0, 12)}`);
  if (existsSync(join(dir, ".git")) && (await git(dir, "rev-parse", "HEAD").catch(() => "")) === sha) return dir;
  await git(repo, "worktree", "prune").catch(() => {});
  rmSync(dir, { recursive: true, force: true });
  rmSync(setupMarker(dir), { force: true }); // a new checkout has nothing installed, whatever ran in the one before at this path
  await git(repo, "worktree", "add", "--detach", "--quiet", dir, sha);
  // The oldest checkouts of this repository go, so a long session does not fill the disk.
  const prefix = dir.slice(CACHE_ROOT.length + 1, CACHE_ROOT.length + 10);
  const mine = readdirSync(CACHE_ROOT)
    .filter((d) => d.startsWith(prefix) && join(CACHE_ROOT, d) !== dir)
    .map((d) => ({ d: join(CACHE_ROOT, d), t: statSync(join(CACHE_ROOT, d)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const old of mine.slice(KEEP_CHECKOUTS - 1)) {
    await git(repo, "worktree", "remove", "--force", old.d).catch(() => rmSync(old.d, { recursive: true, force: true }));
    rmSync(setupMarker(old.d), { force: true });
  }
  return dir;
}

/**
 * Runs the plan's setup in `dir` unless it already ran there with the same command and lockfiles. Without a setup, a checkout whose
 * lockfiles match the repository's borrows its installed node_modules (linked), so base needs no install of its own.
 */
async function setup(command: string | undefined, dir: string, repo: string, env: NodeJS.ProcessEnv, log: (s: string) => void, label: string): Promise<string | undefined> {
  if (!command) {
    if (dir === repo || lockDigest(dir) !== lockDigest(repo)) return;
    // A workspace's node_modules links its own packages: borrowed, base would run head's code for them. It needs a setup of its own.
    if (isWorkspace(repo))
      return "base did not borrow head's node_modules (a workspace's links point at head's packages): give the plan a setup, e.g. pnpm install --frozen-lockfile, if base fails to start";
    for (const nm of nodeModulesDirs(repo)) {
      const target = join(dir, relative(repo, nm));
      if (!existsSync(target) && existsSync(join(target, ".."))) symlinkSync(nm, target, "dir");
    }
    return;
  }
  const key = createHash("sha256").update(command).update(lockDigest(dir)).digest("hex");
  const marker = setupMarker(dir);
  if (existsSync(marker) && readFileSync(marker, "utf8") === key) {
    log(`${label}: setup already done (same command and lockfiles)`);
    return;
  }
  log(`${label}: ${command}`);
  await sh(command, dir, env, LONG_MS, log);
  mkdirSync(CACHE_ROOT, { recursive: true });
  writeFileSync(marker, key);
}

/** A JavaScript monorepo: its node_modules hold links to its own packages. */
function isWorkspace(repo: string): boolean {
  if (["pnpm-workspace.yaml", "lerna.json", "nx.json", "turbo.json"].some((f) => existsSync(join(repo, f)))) return true;
  try {
    return "workspaces" in (JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as object);
  } catch {
    return false;
  }
}

/** node_modules directories of a repository (or links to them), at most three levels down (a monorepo's packages), not nested. */
function nodeModulesDirs(repo: string, depth = 0, dir = repo): string[] {
  if (depth > 3) return [];
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") {
      if (e.isDirectory() || (e.isSymbolicLink() && isDir(join(dir, e.name)))) out.push(join(dir, e.name));
    } else if (e.isDirectory() && !e.name.startsWith(".")) out.push(...nodeModulesDirs(repo, depth + 1, join(dir, e.name)));
  }
  return out;
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// ---- the A/B run

export type Call = (op: "verification_ab", args: Record<string, unknown>) => Promise<any>;
/** The bridge's services, so a build service holding the run's port is stopped for the run and started again after. */
export type ServiceControl = { list: () => Promise<Pick<ServiceStatus, "name" | "port" | "state">[]>; stop: (name: string) => Promise<unknown>; start: (name: string) => Promise<unknown> };
export type AbOptions = {
  dir: string;
  call: Call;
  build?: BuildContext | null;
  services?: ServiceControl;
  baseRef?: string;
  rounds?: number;
  requests?: number;
  /** Overrides the plan's profile: "stress" ramps the concurrency each round. */
  profile?: Profile;
  /** Extra requests from the tool (`paths`): strings or {path, method?, route?, weight?}. */
  paths?: LoadEntry[];
  log?: (s: string) => void;
  env?: NodeJS.ProcessEnv;
  reportWaitMs?: number;
};
export type AbResult = {
  runId: string;
  pending: boolean;
  verdict: string;
  title: string;
  summary: string;
  checkUrl: string | null;
  checkNote: string | null;
  /** Head was the working tree with uncommitted changes: no check was posted. */
  dirty: boolean;
  notes: string[];
};

/** The run's steps as the chat's card shows them (`verification_run`): sent to the server as they change, in order, never failing the run. */
class Steps {
  private list: VerificationStep[];
  private sending: Promise<unknown> = Promise.resolve();
  constructor(
    labels: Record<StepKey, string>,
    private send: (steps: VerificationStep[]) => Promise<unknown>,
  ) {
    this.list = STEP_KEYS.map((k) => ({ label: labels[k], state: "pending" as const }));
  }
  set(key: StepKey, state: VerificationStep["state"], detail?: string) {
    const i = STEP_KEYS.indexOf(key);
    this.list[i] = { label: this.list[i]!.label, state, ...(detail ? { detail: detail.slice(0, 200) } : {}) };
    const snapshot = this.list.map((s) => ({ ...s }));
    this.sending = this.sending.then(() => this.send(snapshot)).catch(() => {});
  }
  /** The step that was running when the run failed is the one that failed (else the next one to run). */
  fail(detail: string) {
    const running = this.list.findIndex((s) => s.state === "running");
    const i = running >= 0 ? running : this.list.findIndex((s) => s.state === "pending");
    if (i >= 0) this.set(STEP_KEYS[i]!, "failed", detail.split("\n")[0]);
  }
  get steps() {
    return this.list.map((s) => ({ ...s }));
  }
  flushed() {
    return this.sending;
  }
}

const STEP_KEYS = ["data", "checkout", "setup", "base", "head", "sentry", "compare"] as const;
type StepKey = (typeof STEP_KEYS)[number];

/** Spans one request is assumed to make, to size the load inside the box's span budget. */
const SPANS_PER_REQUEST = 10;
/** Idle time after a half before its service stops, so the Sentry SDK flushes (a SIGTERM can drop the last batch). */
const FLUSH_MS = 2_500;
const LONG_MS = 10 * 60_000;
/** Sentry has seen nothing of either half after this long: the app does not report to it; compare the box's numbers now. */
const NO_SENTRY_MS = 45_000;

type Started = {
  runId: string;
  backgroundReport?: boolean;
  environments: { base: string; head: string } | null;
  dsn: string | null;
  sampleRate: number;
  writes: boolean;
  budget: { spans: number; budget: number; remaining: number } | null;
  /** A fresh branch of scrubbed production per half, under the app's variable. Absent: both halves share the box's DATABASE_URL. */
  databases?: { envVar: string; base: string; head: string } | null;
};

/** Requests per round that fit what is left of the box's span budget this hour. */
function sizeRounds(s: Started, rounds: number, wanted: number, log: (s: string) => void): number {
  if (!s.budget || !(s.sampleRate > 0)) return wanted;
  const fits = Math.floor((s.budget.remaining * 0.8) / (2 * rounds * SPANS_PER_REQUEST * s.sampleRate));
  if (fits < wanted) log(`span budget: ${s.budget.remaining} of ${s.budget.budget} left this hour, so ${Math.max(fits, 0)} requests a round instead of ${wanted}`);
  if (Math.min(wanted, fits) < 10)
    throw new PlanError(`This box's span budget is nearly used (${s.budget.spans} of ${s.budget.budget} in the last hour); run again later, or with fewer rounds or requests`);
  return Math.min(wanted, fits);
}

/** Runs a plan's command if it has one. */
async function step(command: string | undefined, label: string, cwd: string, env: NodeJS.ProcessEnv, log: (s: string) => void) {
  if (!command) return;
  log(`${label}: ${command}`);
  await sh(command, cwd, env, LONG_MS, log);
}

/** One half: start its service once, warm it up, run every round, let the SDK flush, stop. */
async function runHalf(
  p: Plan,
  dir: string,
  env: NodeJS.ProcessEnv,
  scripts: LoadScript[],
  o: { rounds: number; perRound: number; concurrency: number; profile: Profile; writes: boolean; label: string; log: (s: string) => void },
) {
  const rounds: Record<string, RouteStats>[] = [];
  const answers: Answers[] = [];
  const origin = `http://127.0.0.1:${p.service.port}`;
  const t0 = Date.now();
  const child = await start(p.service, dir, env, o.log, o.label === "head" ? "your change" : o.label);
  o.log(`${o.label}: up in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  try {
    await runLoad(origin, scripts, { count: Math.min(20, o.perRound), concurrency: Math.min(2, o.concurrency), writes: o.writes }); // warm-up, not counted
    for (let r = 0; r < o.rounds; r++) {
      if (child.exitCode !== null || child.signalCode !== null) throw new PlanError(`the ${o.label} service exited during round ${r + 1}`);
      const a: Answers = {};
      const concurrency = roundConcurrency(o.profile, o.concurrency, r);
      rounds.push(await runLoad(origin, scripts, { count: o.perRound, concurrency, writes: o.writes, answers: a }));
      answers.push(a);
      o.log(`${o.label} round ${r + 1}/${o.rounds}: ${o.perRound} requests, ${concurrency} at a time`);
    }
    await new Promise((res) => setTimeout(res, FLUSH_MS)); // the SDK sends its last spans before the service stops
  } finally {
    await stop(child);
  }
  return { rounds, answers };
}

type Half = Awaited<ReturnType<typeof runHalf>>;

const sum = (rounds: Answers[], key: string) => rounds.reduce((t, r) => ({ ok: t.ok + (r[key]?.ok ?? 0), client: t.client + (r[key]?.client ?? 0) }), { ok: 0, client: 0 });

/**
 * What the status codes say about the comparison, before it is reported. The server counts only 5xx and network errors as failures, so:
 * - a route base served (2xx/3xx, never 4xx) that answers 4xx on head is a route the change broke (a 404, a 401): those answers count
 *   as head's failures;
 * - a route that answered no 2xx/3xx on either half was never exercised (a wrong path, a missing auth header): said in the notes;
 * - when that is every route, there is nothing to compare, and the run stops instead of posting a pass.
 */
export function judgeAnswers(base: Half, head: Half, notes: string[]): void {
  const keys = new Set([...base.answers, ...head.answers].flatMap((r) => Object.keys(r)));
  const dead: string[] = [];
  const broke: string[] = [];
  for (const key of keys) {
    const b = sum(base.answers, key);
    const h = sum(head.answers, key);
    if (!b.ok && !h.ok) dead.push(key);
    else if (b.ok && !b.client && h.client) {
      broke.push(key);
      head.rounds.forEach((round, i) => {
        const st = round[key];
        if (st) st.failures = Math.min(st.requests, st.failures + (head.answers[i]?.[key]?.client ?? 0));
      });
    }
  }
  if (keys.size && dead.length === keys.size)
    throw new PlanError(
      `No request answered 2xx or 3xx on base or on your change (${dead.slice(0, 5).join(", ")}${dead.length > 5 ? ", …" : ""}), so nothing was compared. ` +
        "Check the paths exist on the base too (a 404), and give requests the headers they need (a 401 or 403: a load script can set headers).",
    );
  if (broke.length) notes.push(`${broke.join(", ")}: base answered 2xx/3xx and your change 4xx, so those answers count as failures.`);
  if (dead.length) notes.push(`${dead.join(", ")}: answered no 2xx or 3xx on either half, so it was not compared (a wrong path, or it needs auth headers).`);
}

/** A round's concurrency: the plan's, or under stress doubled each round up to MAX_STRESS. Base and head get the same for the same round. */
export const roundConcurrency = (profile: Profile, concurrency: number, round: number) => (profile === "stress" ? Math.min(MAX_STRESS, concurrency * 2 ** round) : concurrency);

/**
 * Under stress, the box's p95 per round for the busiest routes, base then head: the server's table has one p95 per route, and a load
 * problem shows as a gap that widens round by round.
 */
export function stressNote(base: Record<string, RouteStats>[], head: Record<string, RouteStats>[], concurrency: number[], max = 6): string {
  const total = new Map<string, number>();
  for (const r of [...base, ...head]) for (const [k, v] of Object.entries(r)) total.set(k, (total.get(k) ?? 0) + v.requests);
  const ms = (v: number | null | undefined) => (v === null || v === undefined ? "–" : String(Math.round(v)));
  const lines = [...total.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([k]) => {
      const fails = (rs: Record<string, RouteStats>[]) => rs.reduce((n, r) => n + (r[k]?.failures ?? 0), 0);
      const f = [fails(base), fails(head)];
      return `${k}: base ${base.map((r) => ms(r[k]?.p95Ms)).join("/")} ms, head ${head.map((r) => ms(r[k]?.p95Ms)).join("/")} ms${f[0] || f[1] ? ` (failures ${f[0]} → ${f[1]})` : ""}`;
    });
  return [
    `Stress: ${concurrency.join(", ")} requests in flight in rounds 1 to ${concurrency.length}, the same for base and head. A gap that widens ` +
      "round by round is a load problem (locks, pool exhaustion, N+1 queries). The box's p95 per round:",
    ...lines,
  ].join("\n  ");
}

/** Reports until the server has Sentry's data for both halves (or the wait is over, or Sentry sees nothing at all: then it compares). */
async function reportUntilIngested(report: (final: boolean) => Promise<any>, waitMs: number, log: (s: string) => void, notes: string[]) {
  const t0 = Date.now();
  let r = await report(false);
  while (r.state === "ingesting" && Date.now() - t0 < waitMs) {
    const seen = (r.seen?.base ?? 0) + (r.seen?.head ?? 0);
    if (seen === 0 && Date.now() - t0 > NO_SENTRY_MS) {
      notes.push(
        "Sentry saw none of the run's requests, so errors, queries per request and server p95 are missing: the app does not report to Sentry. " +
          "Initialize a Sentry SDK in it (every SDK reads SENTRY_DSN, SENTRY_ENVIRONMENT and SENTRY_TRACES_SAMPLE_RATE, which this box sets), " +
          "e.g. Node: npm i @sentry/node and start it with node --import @sentry/node/preload.",
      );
      break;
    }
    log(`waiting for Sentry: ${JSON.stringify(r.seen)} of ${JSON.stringify(r.sent)} requests seen`);
    await new Promise((res) => setTimeout(res, 5_000));
    r = await report(false);
  }
  return r.state === "ingesting" ? report(true) : r;
}

function submitReport(started: Started, report: (final: boolean) => Promise<any>, waitMs: number | undefined, log: (s: string) => void, notes: string[]) {
  if (started.backgroundReport) return report(false);
  if (!started.environments) return report(true);
  return reportUntilIngested(report, waitMs ?? 180_000, log, notes);
}

/** Frees the run's port: a build service on it is stopped (and started again after the run); anything else is the agent's to stop. */
async function freePort(port: number, services: ServiceControl | undefined, log: (s: string) => void): Promise<string | null> {
  if (!(await listening(port))) return null;
  const holder = (await services?.list().catch(() => []))?.find((s) => s.port === port && (s.state === "running" || s.state === "starting"));
  if (!holder || !services) throw new PlanError(`Port ${port} is in use by another process: stop it first (the run starts base and head there in turn, and would measure whatever answers)`);
  log(`stopping service ${holder.name} (it holds port ${port}) for the run`);
  await services.stop(holder.name);
  for (const end = Date.now() + 10_000; Date.now() < end && (await listening(port));) await new Promise((r) => setTimeout(r, 200));
  if (await listening(port)) throw new PlanError(`Port ${port} is still in use after stopping ${holder.name}`);
  return holder.name;
}

type Halves = {
  plan: Plan;
  basePlan: Plan;
  repo: string;
  baseDir: string;
  scripts: LoadScript[];
  started: Started;
  env: NodeJS.ProcessEnv;
  common: Omit<Parameters<typeof runHalf>[4], "label">;
  steps: Steps;
};

/** Both halves, each on its own fresh branch when the server made them, else on the box's database with base first. */
async function runHalves(h: Halves, notes: string[]): Promise<{ base: Half; head: Half }> {
  const { plan, basePlan, repo, baseDir, scripts, started, common, steps } = h;
  const log = common.log;
  const db = started.databases ?? null;
  const halfEnv = (which: "base" | "head"): NodeJS.ProcessEnv => ({
    ...h.env,
    ...(started.environments ? { SENTRY_ENVIRONMENT: started.environments[which], SENTRY_DSN: started.dsn ?? "", SENTRY_TRACES_SAMPLE_RATE: String(started.sampleRate) } : {}),
    ...(db ? { [db.envVar]: db[which] } : {}),
  });
  steps.set("setup", "running");
  const borrowed = await setup(basePlan.setup, baseDir, repo, halfEnv("base"), log, "base");
  if (borrowed) notes.push(borrowed);
  await setup(plan.setup, repo, repo, halfEnv("head"), log, "head");
  steps.set("setup", basePlan.setup || plan.setup ? "passed" : "skipped");
  const load = `${common.rounds * common.perRound} requests`;
  const half = async (which: "base" | "head", p: Plan, dir: string) => {
    steps.set(which, "running", load);
    const result = await runHalf(p, dir, halfEnv(which), scripts, { ...common, label: which });
    steps.set(which, "passed", load);
    return result;
  };
  if (!db) {
    // One database for both: seed once, base first, then head's migrations (they could break base).
    notes.push("Both halves ran on this box's own database (the server gave no fresh branches), so base saw whatever the agent wrote to it.");
    await step(plan.seed, "seed", repo, halfEnv("head"), log);
    const base = await half("base", basePlan, baseDir);
    await step(plan.migrate, "head migrate", repo, halfEnv("head"), log);
    return { base, head: await half("head", plan, repo) };
  }
  // Each half on its own fresh branch: base migrated by base, head by head, both seeded by head's seed (the PR's data needs).
  await step(basePlan.migrate, "base migrate", baseDir, halfEnv("base"), log);
  await step(plan.seed, "base seed", repo, halfEnv("base"), log);
  const base = await half("base", basePlan, baseDir);
  await step(plan.migrate, "head migrate", repo, halfEnv("head"), log);
  await step(plan.seed, "head seed", repo, halfEnv("head"), log);
  return { base, head: await half("head", plan, repo) };
}

/** judgeAnswers, with the card's Compare step (not Traces) the one marked failed when nothing was compared. */
function judgeOrFail(base: Half, head: Half, notes: string[], steps: Steps) {
  try {
    judgeAnswers(base, head, notes);
  } catch (e) {
    steps.set("sentry", "skipped");
    throw e;
  }
}

/** Base's plan: its own file when it has one (its command may differ), else head's. Both must listen on the same port. */
function basePlanOf(baseDir: string, repo: string, plan: Plan, build: BuildContext | null): Plan {
  const file = readRepoPlan(baseDir);
  // Resolved against the repository, not the checkout: a build service's directory is under ~/work, and its path relative to the
  // repository is where base runs it in its checkout too.
  const basePlan = file ? resolvePlan({ repo: file.raw, build, repoRoot: repo }) : plan;
  if (basePlan.service.port !== plan.service.port) throw new PlanError(`base and head start on different ports (${basePlan.service.port}, ${plan.service.port}): the run needs the same`);
  return basePlan;
}

/** The run's plan: the repository's file or the build's, with the tool's profile over the plan's. */
function planOf(o: AbOptions, repo: string): Plan {
  const plan = resolvePlan({ repo: readRepoPlan(repo)?.raw ?? null, build: o.build ?? null, repoRoot: repo });
  return o.profile ? { ...plan, profile: o.profile } : plan;
}

export async function runAb(o: AbOptions): Promise<AbResult> {
  const log = o.log ?? (() => {});
  const notes: string[] = [];
  const repo = await git(o.dir, "rev-parse", "--show-toplevel");
  const headSha = await git(repo, "rev-parse", "HEAD");
  const baseSha = await baseOf(repo, o.baseRef);
  // Head is the working tree: committed, it is HEAD and the check goes on it; with uncommitted changes they are tested too, and no
  // check is posted (GitHub's check would name a commit that does not hold them).
  const dirty = (await git(repo, "status", "--porcelain")) !== "";
  if (baseSha === headSha && !dirty)
    throw new PlanError("HEAD is its base and nothing is uncommitted: there is no change to compare. Commit your change on a branch, or run with uncommitted changes to compare them with HEAD.");
  const draft = dirty ? { draft: true } : {};
  const plan = planOf(o, repo);
  const rounds = o.rounds ?? plan.rounds;
  const started = (await o.call("verification_ab", { action: "start", baseSha, headSha, ...draft })) as Started;
  const writes = started.writes === true;
  const steps = runSteps(o, started, !!started.databases);
  let restart: string | null = null;
  try {
    const scripts = await loadScripts(repo, plan.load, o.paths ?? [], writes);
    const perRound = sizeRounds(started, rounds, o.requests ?? plan.requests, log);
    steps.set("checkout", "running");
    const baseDir = await checkout(repo, baseSha);
    const basePlan = basePlanOf(baseDir, repo, plan, o.build ?? null);
    steps.set("checkout", "passed");
    steps.set("setup", "running", `port ${plan.service.port}`);
    restart = await freePort(plan.service.port, o.services, log);
    const common = { rounds, perRound, concurrency: plan.concurrency, profile: plan.profile, writes, log };
    const { base, head } = await runHalves({ plan, basePlan, repo, baseDir, scripts, started, env: o.env ?? process.env, common, steps }, notes);
    judgeOrFail(base, head, notes, steps);
    if (plan.profile === "stress")
      notes.unshift(
        stressNote(
          base.rounds,
          head.rounds,
          Array.from({ length: rounds }, (_, r) => roundConcurrency("stress", plan.concurrency, r)),
        ),
      );
    if (started.environments) steps.set("sentry", "running");
    const report = (final: boolean) =>
      o.call("verification_ab", {
        action: "report",
        runId: started.runId,
        base: { sha: baseSha, rounds: base.rounds },
        head: { sha: headSha, rounds: head.rounds },
        final,
        background: started.backgroundReport,
        ...draft,
        steps: steps.steps,
      });
    const r = await submitReport(started, report, o.reportWaitMs, log, notes);
    if (dirty) notes.push("Head was your working tree with uncommitted changes, so no check was posted. Commit and run again to post it on the PR.");
    return {
      runId: started.runId,
      pending: r.state === "ingesting",
      verdict: r.verdict,
      title: r.title,
      summary: r.summary,
      checkUrl: r.checkUrl ?? null,
      checkNote: r.checkNote ?? null,
      dirty,
      notes,
    };
  } catch (e) {
    await abortRun(o, started.runId, steps, e);
    if (e instanceof ReadOnlyLoadError)
      throw new PlanError(
        `${e.message}\n` +
          "Keep the team's setting in place. Retry Verification on an affected read route when one exists. " +
          "Exercise the write against a running development service with isolated test data, and report which coverage the load policy blocked.",
      );
    throw e;
  } finally {
    if (restart && o.services) await restartService(o.services, restart, notes);
  }
}

// ---- the check: is the plan right, before a run spends production branches on it

export type CheckOptions = Pick<AbOptions, "dir" | "build" | "services" | "paths" | "log" | "env"> & {
  /** A plan to try instead of the repository's file (same shape as .dorks/verification.json); only a check takes one. */
  plan?: Record<string, unknown>;
};
export type CheckResult = { ok: boolean; text: string };

/**
 * A quick check of what `verification_run` would do, on head only and on this box's own data: the plan it resolves (and from where),
 * its service started once, each request sent once (writes listed, never sent), and what answered. No branches, no check, a few
 * seconds: the way to get a build's Verification or a .dorks/verification.json right before saving it.
 */
export async function runCheck(o: CheckOptions): Promise<CheckResult> {
  const log = o.log ?? (() => {});
  const repo = await git(o.dir, "rev-parse", "--show-toplevel");
  if (o.plan !== undefined && (!o.plan || typeof o.plan !== "object" || Array.isArray(o.plan))) throw new PlanError("plan must be an object, like .dorks/verification.json");
  const file = o.plan ? { name: "the plan you gave", raw: o.plan } : readRepoPlan(repo);
  const plan = resolvePlan({ repo: file?.raw ?? null, build: o.build ?? null, repoRoot: repo });
  const scripts = await loadScripts(repo, plan.load, o.paths ?? [], true); // shapes only: writes are listed, never sent
  const lines = describePlan(plan, file?.name ?? "the build's Verification");
  const restart = await freePort(plan.service.port, o.services, log);
  const env = o.env ?? process.env;
  const results: string[] = [];
  let ok = true;
  try {
    await setup(plan.setup, repo, repo, env, log, "head");
    const t0 = Date.now();
    const child = await start(plan.service, repo, env, log, "your change");
    lines.push(`Up in ${((Date.now() - t0) / 1000).toFixed(1)} s.`);
    try {
      ok = await sendOnce(`http://127.0.0.1:${plan.service.port}`, scripts, results);
    } finally {
      await stop(child);
    }
  } catch (e) {
    if (!(e instanceof PlanError)) throw e;
    ok = false;
    results.push(`Failed: ${e.message}`);
  } finally {
    if (restart && o.services) await restartService(o.services, restart, results);
  }
  return {
    ok,
    text: [
      ok ? "Verification check passed: the service starts and every request answers 2xx or 3xx." : "Verification check found problems:",
      ...lines,
      "Requests:",
      ...results,
      ok ? "Next: verification_run (it runs base and your change on fresh copies of production data and posts the check)." : "",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

function describePlan(plan: Plan, from: string): string[] {
  return [
    `Plan from ${from}: start \`${plan.service.command}\`${plan.service.cwd ? ` in ${plan.service.cwd}` : ""} on port ${plan.service.port}, ready at ${plan.service.ready ?? "/"}.`,
    `Setup: ${plan.setup ?? "none"}. Migrate: ${plan.migrate ?? "none"}. Seed: ${plan.seed ?? "none"} (a run does these on each half's own branch; this check does not).`,
    `A run: ${plan.rounds} rounds of ${plan.requests} requests, ${plan.concurrency} at a time, per half.`,
  ];
}

/** What a status says about a request of the load. */
function statusWhy(status: number): string {
  if (status === 0) return "no answer";
  if (status === 404) return "404: the path does not exist";
  if (status === 401 || status === 403) return `${status}: it needs auth headers (a load script can set them)`;
  return String(status);
}

/** Each distinct request of the load once (writes listed, not sent), and each script function once. Whether all answered 2xx or 3xx. */
async function sendOnce(origin: string, scripts: LoadScript[], results: string[]): Promise<boolean> {
  let ok = true;
  const once = async (method: string, path: string, opts: { route?: string; headers?: Record<string, string>; body?: string } = {}) => {
    method = method.toUpperCase();
    const what = `${method} ${path}${opts.route ? ` (${opts.route})` : ""}`;
    if (!READ.has(method)) {
      results.push(`- ${what}: a write, not sent in a check (sent in a run only when the team allows writes)`);
      return { status: 0, body: "" };
    }
    const t = performance.now();
    let status = 0;
    let body = "";
    try {
      const res = await fetch(origin + path, { method, headers: opts.headers, signal: AbortSignal.timeout(30_000) });
      body = await res.text();
      status = res.status;
    } catch {}
    const bad = status === 0 || status >= 400;
    if (bad) ok = false;
    results.push(`- ${what}: ${statusWhy(status)}, ${Math.round(performance.now() - t)} ms${bad ? "  <- fix this before a run" : ""}`);
    return { status, body };
  };
  const http: Http = { get: (p, x) => once("GET", p, x), head: (p, x) => once("HEAD", p, x), request: (m, p, x) => once(m, p, x) };
  const seen = new Set<string>();
  for (const sc of scripts) {
    for (const r of sc.requests ?? []) {
      if (seen.has(`${r.method} ${r.path}`)) continue;
      seen.add(`${r.method} ${r.path}`);
      await once(r.method, r.path, r);
    }
    if (sc.fn)
      await sc.fn(http).catch((e) => {
        ok = false;
        results.push(`- ${sc.file}: the script threw: ${(e as Error).message ?? e}`);
      });
  }
  return ok;
}

/** The run failed on the box: the server's fresh branches go now rather than at the run's expiry, and the card shows which step failed and why. */
async function abortRun(o: AbOptions, runId: string, steps: Steps, e: unknown) {
  const why = e instanceof Error ? e.message : String(e);
  steps.fail(why);
  await steps.flushed();
  await o.call("verification_ab", { action: "abort", runId, steps: steps.steps, error: why.slice(0, 1000) }).catch(() => {});
}

/** The run's card steps, with what the server already settled (fresh data) marked. The last two settle when the server reports. */
function runSteps(o: AbOptions, started: Started, fresh: boolean): Steps {
  const steps = new Steps(
    {
      data: fresh ? "Prod data" : "Box data",
      checkout: "Checkout",
      setup: "Setup",
      base: "Base",
      head: "Your change",
      sentry: "Traces",
      compare: "Compare",
    },
    (list) => o.call("verification_ab", { action: "progress", runId: started.runId, steps: list }),
  );
  steps.set("data", fresh ? "passed" : "skipped");
  if (!started.environments) steps.set("sentry", "skipped");
  return steps;
}

/** Starts again the build service the run stopped, and says so in the result. */
async function restartService(services: ServiceControl, name: string, notes: string[]) {
  await services.start(name).then(
    () => notes.push(`Your service ${name} held the run's port: it was stopped for the run and is running again.`),
    () => notes.push(`Your service ${name} held the run's port and was stopped for the run; it did not start again: start it with service_start.`),
  );
}

/** What the run needs from the bridge: the build's Verification and services (an older bridge has no `verification`: no build context). */
export async function boxDeps(call: (method: string, params: unknown, timeoutMs?: number) => Promise<any>): Promise<{ build: BuildContext | null; services: ServiceControl }> {
  const build = ((await call("verification", {}).catch(() => null)) as BuildContext | null) ?? null;
  const services: ServiceControl = {
    list: async () => ((await call("service", { action: "list" })) as { services: ServiceStatus[] }).services,
    stop: (name) => call("service", { action: "stop", name }, 30_000),
    start: (name) => call("service", { action: "start", name }, 150_000),
  };
  return { build, services };
}

export function describeAb(r: AbResult): string {
  if (r.pending)
    return [
      `Verification A/B run ${r.runId}: preliminary HTTP result, ${r.verdict.toUpperCase()}, ${r.title}`,
      `Cloud is finalizing the run. Before wrapping up, get the final verdict with dorks verification status ${r.runId}.`,
      ...(r.checkUrl ? [`GitHub check: ${r.checkUrl}`] : []),
      ...r.notes.map((n) => `Note: ${n}`),
      "",
      r.summary,
    ].join("\n");
  return [
    `Verification A/B run ${r.runId}: ${r.verdict.toUpperCase()}, ${r.title}`,
    r.checkUrl ? `GitHub check: ${r.checkUrl}` : r.dirty ? "" : "No check posted.",
    ...(r.checkNote && !r.dirty ? [`Note: ${r.checkNote}`] : []),
    ...r.notes.map((n) => `Note: ${n}`),
    ...(r.verdict === "success" ? [] : ["Investigate this result, fix recoverable issues, and rerun Verification before wrapping up. Report any remaining blocker."]),
    "",
    r.summary,
  ]
    .filter((l, i, all) => l !== "" || i === all.length - 2)
    .join("\n");
}

/** The telemetry_query result as text. */
export function describeTelemetry(r: any): string {
  if (!r) return "No result.";
  const head = `Sentry, environment ${r.environment}, last ${r.since}:`;
  if (r.kind === "usage") return `${head} ${r.spans} spans of this box's ${r.budget} per hour (${r.remaining} left); sample rate ${r.sampleRate}.`;
  if (r.kind === "errors")
    return r.errors.length ? [head, ...r.errors.map((e: any) => `- ${e.count}× ${e.title}${e.route ? ` (${e.route})` : ""}, issue ${e.issue}, last ${e.lastSeen}`)].join("\n") : `${head} no errors.`;
  if (r.kind === "spans")
    return r.spans.length
      ? [head, ...r.spans.map((s: any) => `- ${s.op} ${String(s.description ?? "").slice(0, 120)}: ${s.count}×, p95 ${s.p95Ms} ms, avg ${s.avgMs} ms`)].join("\n")
      : `${head} no spans.`;
  if (r.kind === "p95")
    return r.routes.length
      ? [head, ...r.routes.map((x: any) => `- ${x.route}: ${x.requests} requests, p95 ${x.p95Ms} ms, failure rate ${x.failureRate}, ${x.dbPerRequest ?? "?"} queries per request`)].join("\n")
      : `${head} no requests. Did the service start with SENTRY_DSN and SENTRY_ENVIRONMENT from its environment?`;
  return JSON.stringify(r);
}
