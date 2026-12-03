import { buildVerification, type BuildVerification } from "@dorks/shared";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { PlanError, type ServiceSpec } from "./verification-service";
import type { ServiceStatus } from "./services";

const PLAN_FILE = ".dorks/verification.json";
type RawPlan = Record<string, unknown>;
export type BuildContext = {
  verification: BuildVerification | null;
  setup?: { repo: string; command: string } | null;
  services: Pick<ServiceStatus, "name" | "command" | "cwd" | "port" | "state">[];
  workDir: string;
};

/** The repository's plan and its filename, or null when there is none. */
function readRepoPlan(dir: string): { name: string; raw: RawPlan } | null {
  const name = PLAN_FILE;
  if (!existsSync(join(dir, name))) return null;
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
  // Real paths on both sides: git names the repository by its real path (/private/tmp on macOS, a symlinked home), the build by its own.
  const rel = s.cwd ? relative(realPath(repoRoot), realPath(resolve(build!.workDir, s.cwd))) : "";
  const inside = !rel.startsWith("..") && !isAbsolute(rel);
  if (!inside) throw new PlanError(`The service "${name}" is outside the candidate repository`);
  return { command: s.command, port: s.port, cwd: rel || undefined };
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
      ? `Which service should the run start? The build has ${withPort.map((x) => x.name).join(", ")}: name one as "service" in ${PLAN_FILE} or the build's Verification.`
      : `Nothing says which server to start: no ${PLAN_FILE}, and the build has no service with a port.`,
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

function planCommands(repo: RawPlan | null, verification: BuildVerification | null): { setup?: string; seed?: string; migrate?: string } {
  return {
    setup: command(repo, "setup"),
    seed: command(repo, "seed") ?? verification?.seed,
    migrate: command(repo, "migrate") ?? command(repo, "migrations") ?? verification?.migrations, // `migrations`: the build's name for it
  };
}

export async function verificationBuild(call: (method: string, params: unknown, timeoutMs?: number) => Promise<unknown>) {
  return (await call("verification", {}, 5_000)) as BuildContext | null;
}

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

export function candidatePlan(dir: string, repo: string, build: BuildContext | null, selected?: string, origin?: string | null) {
  const raw = readRepoPlan(dir)?.raw ?? null;
  const verification = verificationOf(build);
  const service = selected ? buildServiceSpec(selected, build, repo, "verification_start") : planService(raw, verification, build, repo);
  const relativeCwd = relative(realPath(dir), realPath(resolve(dir, service.cwd ?? ".")));
  if (relativeCwd === ".." || relativeCwd.startsWith("../") || isAbsolute(relativeCwd)) throw new PlanError("The verification service must start inside the candidate checkout.");
  const ready = service.ready ?? planReady(raw, verification);
  if (ready && !/^\/(?!\/)[^\s]*$/.test(ready)) throw new PlanError("The readiness path must be a local path beginning with /.");
  const commands = planCommands(raw, verification);
  const setup = commands.setup ?? (origin && build?.setup?.repo.toLowerCase() === origin.toLowerCase() ? build.setup.command : undefined);
  return { service: { ...service, cwd: relativeCwd, ready }, ...commands, setup };
}
