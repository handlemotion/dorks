import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { stopGroup } from "./process-group";
import { listening } from "./services";

export type ServiceSpec = { command: string; port: number; ready?: string; cwd?: string };
export class PlanError extends Error {}

export function runVerificationCommand(command: string, cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, log: (s: string) => void): Promise<void> {
  return new Promise((res, rej) => {
    const child = spawn("sh", ["-c", command], { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let tail = "";
    const keep = (d: Buffer) => (tail = (tail + d.toString()).slice(-4000));
    child.stdout!.on("data", keep);
    child.stderr!.on("data", keep);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      void stopVerificationService(child).finally(() => rej(new PlanError(`The verification command timed out after ${timeoutMs / 1000}s.\n${tail.trim()}`)));
    }, timeoutMs);
    child.on("error", (e) => (clearTimeout(timer), rej(new PlanError(`\`${command}\` in ${cwd} could not start: ${e.message}`))));
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      if (timedOut) return;
      if (code === 0) return res();
      log(tail);
      const why = signal ? `stopped by ${signal}` : `exit ${code}`;
      rej(new PlanError(`\`${command}\` in ${cwd} failed (${why}):\n${tail.trim().split("\n").slice(-15).join("\n")}`));
    });
  });
}

/** Stops the child's whole process group (process-group.ts), including subprocesses started by the service. */
export async function stopVerificationService(child: ChildProcess) {
  if (child.pid) await stopGroup(child.pid);
}

const START_MS = 120_000;

/** Start a foreground service and wait for a successful readiness response. */
export async function startVerificationService(spec: ServiceSpec, dir: string, env: NodeJS.ProcessEnv, log: (s: string) => void): Promise<ChildProcess> {
  if (await listening(spec.port)) throw new PlanError(`Port ${spec.port} is in use. Stop the existing listener before starting verification.`);
  const child = spawn("sh", ["-c", spec.command], { cwd: resolve(dir, spec.cwd ?? "."), env: { ...env, PORT: String(spec.port) }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let tail = "";
  const keep = (d: Buffer) => (tail = (tail + d.toString()).slice(-4000));
  child.stdout!.on("data", keep);
  child.stderr!.on("data", keep);
  let spawnError: Error | undefined;
  child.on("error", (e) => {
    spawnError = e;
  });
  const url = `http://127.0.0.1:${spec.port}${spec.ready ?? "/"}`;
  let last = "no answer";
  for (const end = Date.now() + START_MS; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
    if (spawnError || child.exitCode !== null || child.signalCode !== null) {
      await stopVerificationService(child);
      throw new PlanError(`The service exited (${spawnError?.message ?? child.exitCode ?? child.signalCode}) before it was ready.\n${tail.trim()}`);
    }
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2_000), redirect: "manual" });
      await res.body?.cancel();
      if (res.status >= 200 && res.status < 400) return child;
      last = `HTTP ${res.status}`;
    } catch {}
  }
  log(tail);
  await stopVerificationService(child);
  throw new PlanError(`the service did not answer ${url} with 2xx or 3xx within ${START_MS / 1000} s (last: ${last}):\n${tail.trim().split("\n").slice(-15).join("\n")}`);
}
