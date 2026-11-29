import { buildPreviewEnv, previewEnvRequest, type BuildPreviewEnv, type PreviewRunStep } from "@dorks/shared";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { listening, type ServiceStatus } from "./services";

// The Preview environment's A/B run on the box (docs/services.md, "Preview environment"; dorks-cloud docs/prod-like-testing.md, "Gate"): the
// `preview_env_run` MCP tool and `dorks preview-env run`. It runs the PR's base and its head one after the other on this box, on the same
// port, each against a fresh branch of scrubbed production when the server gives one (`databases`: neither half sees what the other, or
// the agent, wrote), replays the same load against both, and measures every route itself. Each half reports to Sentry under its own
// environment (box-<id>-base, box-<id>-head). The server reads Sentry for both halves, compares, and posts the `Dorks / Preview environment`
// check on the head commit.
//
// What to run comes from, in order: the repository's .dorks/preview-env.json (reviewed in the PR like any code), the build's Preview environment
// (`previewEnv` in configure: set on the build's page, or proposed with machine_draft and approved), else the build's only service with a
// port. The load: the tool's `paths`, then the plan's `load` (requests inline, or script files), else .dorks/load/*.mjs.
//
//   { "service": "web",                       a build service by name, or {command, port, ready?, cwd?}
//     "ready": "/health",                     the path that answers once it is up (default /)
//     "setup": "npm ci",                      once per checkout, again only when it or a lockfile changes (optional)
//     "seed": "node .dorks/seed.mjs",         data the branch lacks, before a half's first request (optional)
//     "migrate": "npm run migrate",           before each half, on its own branch (head only, on a shared database) (optional)
//     "load": [{ "path": "/items/7", "route": "/items/:id", "weight": 3 }, ".dorks/load/*.mjs"],
//     "rounds": 3, "requests": 200, "concurrency": 4 }
//
// A load script exports a list of requests ({path, method?, route?, weight?, headers?, body?}) or a function the runner calls again
// and again with a small HTTP client until the round's request count is reached. Only GET and HEAD are sent unless the team allows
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
  /** Where the plan came from, for the result. */
  source: "repository" | "build";
};
export type LoadScript = { file: string; requests?: Req[]; fn?: (http: Http) => Promise<void> };
export type RouteStats = { requests: number; failures: number; p95Ms: number | null };
export type Http = {
  get: (path: string, opts?: { route?: string; headers?: Record<string, string> }) => Promise<{ status: number; body: string }>;
  head: (path: string, opts?: { route?: string; headers?: Record<string, string> }) => Promise<{ status: number; body: string }>;
  request: (method: string, path: string, opts?: { route?: string; headers?: Record<string, string>; body?: string }) => Promise<{ status: number; body: string }>;
};
/** The session's build, from the bridge (`previewEnv` rpc): its Preview environment and services, and the work directory service paths start from. */
export type BuildContext = { previewEnv: BuildPreviewEnv | null; services: Pick<ServiceStatus, "name" | "command" | "cwd" | "port" | "state">[]; workDir: string };

export class PlanError extends Error {}

const READ = new Set(["GET", "HEAD"]);
const PLAN_FILE = ".dorks/preview-env.json";
const DEFAULT_LOAD = ".dorks/load/*.mjs";

const EXAMPLE =
  `Fastest: call preview_env_run with the paths your change touches, e.g. {"paths": ["/api/items", "/api/items/7"]}. To keep them for every run, ` +
  `write ${PLAN_FILE} (reviewed in the PR like any code), e.g. { "service": "web", "ready": "/health", "load": [{ "path": "/api/items" }, ` +
  `{ "path": "/api/items/7", "route": "/api/items/:id", "weight": 3 }] }, where "service" is one of the build's services (service_list) ` +
  `or {"command": "npm start", "port": 3000}; or ask the owner to set the Preview environment on the build's page.`;

type RawPlan = Record<string, unknown>;

/** .dorks/preview-env.json in `dir`, parsed; null when there is none. */
export function readRepoPlan(dir: string): RawPlan | null {
  const path = join(dir, PLAN_FILE);
  if (!existsSync(path)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    throw new PlanError(`${PLAN_FILE} is not valid JSON: ${(e as Error).message}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new PlanError(`${PLAN_FILE} must be a JSON object`);
  return raw as RawPlan;
}

/** .dorks/preview-env.json in `dir` alone, without a build. */
export function readPlan(dir: string): Plan {
  const raw = readRepoPlan(dir);
  if (!raw) throw new PlanError(`No ${PLAN_FILE} in this repository and no Preview environment on the build. ${EXAMPLE}`);
  return resolvePlan({ repo: raw, build: null, repoRoot: dir });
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

/** The build's Preview environment, checked (configure hands it over unchecked by the server's version). */
function previewEnvOf(build: BuildContext | null): BuildPreviewEnv | null {
  if (!build?.previewEnv) return null;
  const t = buildPreviewEnv.safeParse(build.previewEnv);
  if (!t.success) throw new PlanError(`the build's Preview environment is not valid: ${t.error.issues[0]?.message ?? "invalid"}`);
  return t.data;
}

/** The file's service (an object, or a build service's name), the Preview environment's, else the build's only one with a port. */
function planService(repo: RawPlan | null, previewEnv: BuildPreviewEnv | null, build: BuildContext | null, repoRoot: string): ServiceSpec {
  const s = repo?.service;
  if (typeof s === "string") return buildServiceSpec(s, build, repoRoot, PLAN_FILE);
  if (s !== undefined) {
    const x = s as Record<string, unknown>;
    const port = x?.port as number;
    if (!x || typeof x !== "object" || typeof x.command !== "string" || !x.command.trim() || !Number.isInteger(port) || port < 1 || port > 65535)
      throw new PlanError(`${PLAN_FILE}: service must be the name of a build service, or {command, port, ready?, cwd?}`);
    return { command: x.command, port, ready: typeof x.ready === "string" ? x.ready : undefined, cwd: typeof x.cwd === "string" ? x.cwd : undefined };
  }
  if (previewEnv?.service) return buildServiceSpec(previewEnv.service, build, repoRoot, "the build's Preview environment");
  const withPort = (build?.services ?? []).filter((x) => x.port);
  if (withPort.length === 1) return buildServiceSpec(withPort[0]!.name, build, repoRoot, "the build");
  throw new PlanError(
    withPort.length
      ? `Which service should the run start? The build has ${withPort.map((x) => x.name).join(", ")}: name one as "service" in ${PLAN_FILE} or the build's Preview environment. ${EXAMPLE}`
      : `Nothing says which server to start: no ${PLAN_FILE}, and the build has no service with a port. ${EXAMPLE}`,
  );
}

/** A command field of the file. */
function command(repo: RawPlan | null, k: string): string | undefined {
  const v = repo?.[k];
  if (v !== undefined && (typeof v !== "string" || !v.trim())) throw new PlanError(`${PLAN_FILE}: ${k} must be a command (a string)`);
  return v as string | undefined;
}

/**
 * The plan: the repository's file (`repo`) over the build's Preview environment, over the build's only service with a port. Throws a PlanError
 * that says what to write when nothing names a service.
 */
export function resolvePlan(o: { repo: RawPlan | null; build: BuildContext | null; repoRoot: string }): Plan {
  const { repo, build, repoRoot } = o;
  const previewEnv = previewEnvOf(build);
  const where = repo ? PLAN_FILE : "the build's Preview environment";
  const int = (k: "rounds" | "requests" | "concurrency", def: number, min: number, max: number) => {
    const v = repo?.[k] ?? previewEnv?.[k] ?? def;
    if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) throw new PlanError(`${where}: ${k} must be a whole number from ${min} to ${max}`);
    return v as number;
  };
  const service = planService(repo, previewEnv, build, repoRoot);
  const ready = repo ? (typeof repo.ready === "string" ? repo.ready : undefined) : previewEnv?.ready;
  if (ready !== undefined) service.ready = ready;
  if (service.ready !== undefined && !service.ready.startsWith("/")) throw new PlanError(`${where}: ready must be a path, like /health`);
  const load = repo ? repo.load : previewEnv?.load;
  if (load !== undefined && (!Array.isArray(load) || !load.every((x) => typeof x === "string" || (x && typeof x === "object"))))
    throw new PlanError(`${where}: load must be a list of requests ({path, route?, weight?}) or script files`);
  return {
    service,
    setup: command(repo, "setup"),
    seed: repo ? command(repo, "seed") : previewEnv?.seed,
    migrate: (repo ? command(repo, "migrate") : undefined) ?? previewEnv?.migrations,
    load: (load as LoadEntry[] | undefined) ?? [],
    rounds: int("rounds", 3, 1, 10),
    requests: int("requests", 200, 10, 5000),
    concurrency: int("concurrency", 4, 1, 32),
    source: repo ? "repository" : "build",
  };
}

/** The files a plan's load list names, inside `dir` (a trailing *.mjs is a directory's .mjs files). */
export function loadFiles(dir: string, patterns: string[], opts: { allowNone?: boolean } = {}): string[] {
  const out: string[] = [];
  for (const p of patterns) {
    const abs = resolve(dir, p.replace(/\/\*\.m?js$/, ""));
    if (relative(dir, abs).startsWith("..") || isAbsolute(relative(dir, abs))) throw new PlanError(`load file ${p} is outside the repository`);
    if (p.endsWith("*.mjs") || p.endsWith("*.js")) {
      if (!existsSync(abs)) continue;
      for (const f of readdirSync(abs).sort()) if (/\.m?js$/.test(f)) out.push(join(abs, f));
    } else if (existsSync(abs)) out.push(abs);
    else throw new PlanError(`load file ${p} does not exist`);
  }
  if (!out.length && !opts.allowNone) throw new PlanError(`No load scripts: add one under .dorks/load/, or give requests inline. ${EXAMPLE}`);
  return out;
}

/** One request (inline in a plan, a build's Preview environment, a load script or the tool's `paths`), checked; a write is refused unless allowed. */
export function checkRequest(r: unknown, writes: boolean, where: string): Req {
  const v = typeof r === "string" ? { path: r } : r;
  const p = previewEnvRequest.passthrough().safeParse(v && typeof v === "object" && typeof (v as Req).method === "string" ? { ...v, method: (v as Req).method.toUpperCase() } : v);
  if (!p.success) throw new PlanError(`${where}: ${p.error.issues[0]?.message ?? "a request is {path, method?, route?, weight?}"}`);
  const x = p.data as Record<string, unknown>;
  const method = p.data.method ?? "GET";
  if (!READ.has(method) && !writes)
    throw new PlanError(`${where}: ${method} ${p.data.path} is a write, and this team's load is read-only (GET and HEAD). An owner can allow writes in Settings › Preview environment.`);
  return {
    method,
    path: p.data.path,
    route: p.data.route,
    weight: p.data.weight ?? 1,
    headers: x.headers && typeof x.headers === "object" ? (x.headers as Record<string, string>) : undefined,
    body: typeof x.body === "string" ? x.body : undefined,
  };
}

/** Imports a load script: a list of requests or a function. Writes are refused here unless the team allows them. */
export async function importLoad(file: string, writes: boolean): Promise<LoadScript> {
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
  const fromFiles = files.length ? loadFiles(dir, files) : loadFiles(dir, [DEFAULT_LOAD], { allowNone: true });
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
export async function runLoad(origin: string, scripts: LoadScript[], o: { count: number; concurrency: number; writes: boolean; timeoutMs?: number }): Promise<Record<string, RouteStats>> {
  const times = new Map<string, number[]>();
  const fails = new Map<string, number>();
  let sent = 0;
  const send = async (method: string, path: string, opts: { route?: string; headers?: Record<string, string>; body?: string } = {}) => {
    method = method.toUpperCase();
    if (!READ.has(method) && !o.writes) throw new PlanError(`${method} ${path} is a write, and this team's load is read-only (GET and HEAD)`);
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
    const timer = setTimeout(() => killGroup(child), timeoutMs);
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

function killGroup(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM") {
  try {
    process.kill(-child.pid!, signal);
  } catch {}
}

/** Whether any process of the child's group is alive (the shell may be gone while the server it started still holds the port). */
function groupAlive(child: ChildProcess): boolean {
  try {
    process.kill(-child.pid!, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Stops the child's whole process group and waits until none of it is left (5 s, then SIGKILL), so the port is free for the next half. */
async function stop(child: ChildProcess) {
  if (!child.pid || !groupAlive(child)) return;
  killGroup(child);
  for (const end = Date.now() + 5_000; Date.now() < end && groupAlive(child);) await new Promise((r) => setTimeout(r, 50));
  if (groupAlive(child)) killGroup(child, "SIGKILL");
  for (const end = Date.now() + 2_000; Date.now() < end && groupAlive(child);) await new Promise((r) => setTimeout(r, 50));
}

const START_MS = 120_000;

/** Starts the service and waits until its ready path answers below 500. The port was free before, so what answers is this child. */
async function start(spec: ServiceSpec, dir: string, env: NodeJS.ProcessEnv, log: (s: string) => void): Promise<ChildProcess> {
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

async function git(dir: string, ...args: string[]): Promise<string> {
  return new Promise((res, rej) => {
    const c = spawn("git", args, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    c.stdout.on("data", (d) => (out += d));
    c.stderr.on("data", (d) => (err += d));
    c.on("error", (e) => rej(new PlanError(`git ${args.join(" ")}: ${e.message}`)));
    c.on("exit", (code) => (code === 0 ? res(out.trim()) : rej(new PlanError(`git ${args.join(" ")}: ${err.trim() || `exit ${code}`}`))));
  });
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
const CACHE_ROOT = join(tmpdir(), "dorks-preview-env");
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

export type Call = (op: "preview_env", args: Record<string, unknown>) => Promise<any>;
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
  /** Extra requests from the tool (`paths`): strings or {path, method?, route?, weight?}. */
  paths?: LoadEntry[];
  log?: (s: string) => void;
  env?: NodeJS.ProcessEnv;
  reportWaitMs?: number;
};
export type AbResult = {
  runId: string;
  verdict: string;
  title: string;
  summary: string;
  checkUrl: string | null;
  checkNote: string | null;
  /** Head was the working tree with uncommitted changes: no check was posted. */
  dirty: boolean;
  notes: string[];
};

/** The run's steps as the chat's card shows them (`preview_run`): sent to the server as they change, in order, never failing the run. */
class Steps {
  private list: PreviewRunStep[];
  private sending: Promise<unknown> = Promise.resolve();
  constructor(
    labels: Record<StepKey, string>,
    private send: (steps: PreviewRunStep[]) => Promise<unknown>,
  ) {
    this.list = STEP_KEYS.map((k) => ({ label: labels[k], state: "pending" as const }));
  }
  set(key: StepKey, state: PreviewRunStep["state"], detail?: string) {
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
  o: { rounds: number; perRound: number; concurrency: number; writes: boolean; label: string; log: (s: string) => void },
) {
  const rounds: Record<string, RouteStats>[] = [];
  const origin = `http://127.0.0.1:${p.service.port}`;
  const t0 = Date.now();
  const child = await start(p.service, dir, env, o.log);
  o.log(`${o.label}: up in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  try {
    await runLoad(origin, scripts, { count: Math.min(20, o.perRound), concurrency: Math.min(2, o.concurrency), writes: o.writes }); // warm-up, not counted
    for (let r = 0; r < o.rounds; r++) {
      if (child.exitCode !== null || child.signalCode !== null) throw new PlanError(`the ${o.label} service exited during round ${r + 1}`);
      rounds.push(await runLoad(origin, scripts, { count: o.perRound, concurrency: o.concurrency, writes: o.writes }));
      o.log(`${o.label} round ${r + 1}/${o.rounds}: ${o.perRound} requests`);
    }
    await new Promise((res) => setTimeout(res, FLUSH_MS)); // the SDK sends its last spans before the service stops
  } finally {
    await stop(child);
  }
  return rounds;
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
async function runHalves(h: Halves, notes: string[]): Promise<{ base: Record<string, RouteStats>[]; head: Record<string, RouteStats>[] }> {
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
  steps.set("setup", basePlan.setup || plan.setup ? "passed" : "skipped", basePlan.setup || plan.setup ? undefined : "nothing to install");
  const load = `${common.rounds} × ${common.perRound} requests`;
  const half = async (which: "base" | "head", p: Plan, dir: string) => {
    steps.set(which, "running", load);
    const rounds = await runHalf(p, dir, halfEnv(which), scripts, { ...common, label: which });
    steps.set(which, "passed", load);
    return rounds;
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

/** Base's plan: its own file when it has one (its command may differ), else head's. Both must listen on the same port. */
function basePlanOf(baseDir: string, repo: string, plan: Plan, build: BuildContext | null): Plan {
  const raw = readRepoPlan(baseDir);
  // Resolved against the repository, not the checkout: a build service's directory is under ~/work, and its path relative to the
  // repository is where base runs it in its checkout too.
  const basePlan = raw ? resolvePlan({ repo: raw, build, repoRoot: repo }) : plan;
  if (basePlan.service.port !== plan.service.port) throw new PlanError(`base and head start on different ports (${basePlan.service.port}, ${plan.service.port}): the run needs the same`);
  return basePlan;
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
  const plan = resolvePlan({ repo: readRepoPlan(repo), build: o.build ?? null, repoRoot: repo });
  const rounds = o.rounds ?? plan.rounds;
  const started = (await o.call("preview_env", { action: "start", baseSha, headSha, ...draft })) as Started;
  const writes = started.writes === true;
  const steps = runSteps(o, started, baseSha, !!started.databases);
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
    const common = { rounds, perRound, concurrency: plan.concurrency, writes, log };
    const { base, head } = await runHalves({ plan, basePlan, repo, baseDir, scripts, started, env: o.env ?? process.env, common, steps }, notes);
    if (started.environments) steps.set("sentry", "running");
    const report = (final: boolean) =>
      o.call("preview_env", { action: "report", runId: started.runId, base: { sha: baseSha, rounds: base }, head: { sha: headSha, rounds: head }, final, ...draft, steps: steps.steps });
    const r = started.environments ? await reportUntilIngested(report, o.reportWaitMs ?? 180_000, log, notes) : await report(true);
    if (dirty) notes.push("Head was your working tree with uncommitted changes, so no check was posted. Commit and run again to post it on the PR.");
    return { runId: started.runId, verdict: r.verdict, title: r.title, summary: r.summary, checkUrl: r.checkUrl ?? null, checkNote: r.checkNote ?? null, dirty, notes };
  } catch (e) {
    await abortRun(o, started.runId, steps, e);
    throw e;
  } finally {
    if (restart && o.services) await restartService(o.services, restart, notes);
  }
}

/** The run failed on the box: the server's fresh branches go now rather than at the run's expiry, and the card shows which step failed and why. */
async function abortRun(o: AbOptions, runId: string, steps: Steps, e: unknown) {
  const why = e instanceof Error ? e.message : String(e);
  steps.fail(why);
  await steps.flushed();
  await o.call("preview_env", { action: "abort", runId, steps: steps.steps, error: why.slice(0, 1000) }).catch(() => {});
}

/** The run's card steps, with what the server already settled (fresh data) marked. The last two settle when the server reports. */
function runSteps(o: AbOptions, started: Started, baseSha: string, fresh: boolean): Steps {
  const steps = new Steps(
    {
      data: fresh ? "Fresh copy of production data for each half" : "Box's own database for both halves",
      checkout: `Check out base ${baseSha.slice(0, 7)}`,
      setup: "Set up",
      base: "Run base",
      head: "Run your change",
      sentry: "Read errors and queries from Sentry",
      compare: "Compare",
    },
    (list) => o.call("preview_env", { action: "progress", runId: started.runId, steps: list }),
  );
  steps.set("data", fresh ? "passed" : "skipped");
  if (!started.environments) steps.set("sentry", "skipped", "no traces on this server");
  return steps;
}

/** Starts again the build service the run stopped, and says so in the result. */
async function restartService(services: ServiceControl, name: string, notes: string[]) {
  await services.start(name).then(
    () => notes.push(`Your service ${name} held the run's port: it was stopped for the run and is running again.`),
    () => notes.push(`Your service ${name} held the run's port and was stopped for the run; it did not start again: start it with service_start.`),
  );
}

/** What the run needs from the bridge: the build's Preview environment and services (an older bridge has no `previewEnv`: no build context). */
export async function boxDeps(call: (method: string, params: unknown, timeoutMs?: number) => Promise<any>): Promise<{ build: BuildContext | null; services: ServiceControl }> {
  const build = ((await call("previewEnv", {}).catch(() => null)) as BuildContext | null) ?? null;
  const services: ServiceControl = {
    list: async () => ((await call("service", { action: "list" })) as { services: ServiceStatus[] }).services,
    stop: (name) => call("service", { action: "stop", name }, 30_000),
    start: (name) => call("service", { action: "start", name }, 150_000),
  };
  return { build, services };
}

export function describeAb(r: AbResult): string {
  return [
    `Preview environment A/B run ${r.runId}: ${r.verdict.toUpperCase()}, ${r.title}`,
    r.checkUrl ? `Posted as the "Dorks / Preview environment" check: ${r.checkUrl}` : r.dirty ? "" : `No check posted${r.checkNote ? `: ${r.checkNote}` : ""}`,
    ...r.notes.map((n) => `Note: ${n}`),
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
