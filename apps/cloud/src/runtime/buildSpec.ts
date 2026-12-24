// The pure part of builds (handlemotion/dorks docs/builds.md, apps/server services/builds.ts and buildRuns.ts): validation, the spec and
// its hash, redaction, the setup script a run executes. No Worker imports, so test/runtime/builds.test.ts runs it in Node.
import { z } from "zod";
import {
  buildRepo,
  buildService,
  draftVar,
  machineType as machineTypeSchema,
  MAX_BUILD_NAME_CHARS,
  MAX_BUILD_REPOS,
  MAX_BUILD_SERVICES,
  MAX_SCRIPT_CHARS,
  type BuildRepo,
  type BuildService,
  type BuildSpec,
  type DraftVar,
  type MachineType,
} from "@dorks/shared";

export const MAX_BUILDS = 50;
export const MAX_VARS = 100;
export const LOG_MAX = 256 * 1024;

/** A refusal written for a person (or an agent): the route answers it as `{error: {code, message}}` with `status`. */
export class BuildError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
/** apps/server's `fail(code, message)`, with its STATUS table (http/route.ts). */
const STATUS: Record<string, number> = { invalid: 400, not_found: 404, forbidden: 403, limit: 429, conflict: 409, not_configured: 412 };
export const refuse = (code: keyof typeof STATUS, message: string): never => {
  throw new BuildError(STATUS[code] ?? 400, code, message);
};

// ---------------------------------------------------------------- the spec and its hash
export function specOf(b: { machineType: MachineType; setupScript: string; repos: BuildRepo[]; services?: BuildService[] }, vars: { name: string; buildTime: boolean }[]): BuildSpec {
  return {
    machineType: b.machineType,
    setupScript: b.setupScript,
    repos: b.repos.map((r) => ({ repo: r.repo, ...(r.branch ? { branch: r.branch } : {}), ...(r.setupScript ? { setupScript: r.setupScript } : {}) })),
    buildTimeVars: vars
      .filter((v) => v.buildTime)
      .map((v) => v.name)
      .sort(),
    services: (b.services ?? []).map(canonicalService),
  };
}

const canonicalService = (s: BuildService): BuildService => ({
  name: s.name,
  command: s.command,
  ...(s.cwd ? { cwd: s.cwd } : {}),
  ...(s.port ? { port: s.port } : {}),
  ...(s.preview ? { preview: true } : {}),
});

export const servicesOf = (s: { services?: BuildService[] }): BuildService[] => s.services ?? [];

const hex = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

/** apps/server's hashSpec, byte for byte: the same spec hashes the same on both servers. */
export async function hashSpec(s: BuildSpec): Promise<string> {
  const canonical = JSON.stringify([
    s.machineType,
    s.setupScript,
    s.repos.map((r) => [r.repo.toLowerCase(), r.branch ?? null, r.setupScript ?? null]),
    s.buildTimeVars,
    ...(servicesOf(s).length ? [servicesOf(s).map((v) => [v.name, v.command, v.cwd ?? null, v.port ?? null, !!v.preview])] : []),
  ]);
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical)));
}

/** A keyed hash of the build-time values (they may be low-entropy secrets), to tell when an image went stale. */
export async function varsDigest(key: string, buildId: string, values: Record<string, string>): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const msg = `build-vars|${buildId}|` + JSON.stringify(Object.entries(values).sort(([a], [b]) => (a < b ? -1 : 1)));
  return hex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)));
}

/** The saved snapshot a build's image is kept under: per org and per build, lowercase, at most 63 characters. */
export async function imageName(orgId: string, buildId: string): Promise<string> {
  const org = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(orgId))).slice(0, 10);
  return `dorks-b-${org}-${buildId
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase()
    .slice(0, 12)}`;
}

// ---------------------------------------------------------------- input validation (apps/server's, unchanged)
export const specInput = z.object({
  machineType: machineTypeSchema.optional(),
  setupScript: z.string().max(MAX_SCRIPT_CHARS, "the setup script is longer than 64 KB").optional(),
  repos: z.array(buildRepo).max(MAX_BUILD_REPOS, `at most ${MAX_BUILD_REPOS} repositories`).optional(),
  services: z.array(buildService).max(MAX_BUILD_SERVICES, `at most ${MAX_BUILD_SERVICES} services`).optional(),
});

export const draftInput = z.object({
  name: z.string().optional(),
  machineType: machineTypeSchema.optional(),
  setupScript: z.string().max(MAX_SCRIPT_CHARS, "the setup script is longer than 64 KB").optional(),
  repos: z.array(buildRepo).max(MAX_BUILD_REPOS).optional(),
  services: z.array(buildService).max(MAX_BUILD_SERVICES).optional(),
  vars: z.array(draftVar).max(MAX_VARS).optional(),
});

export function parse<T>(schema: z.ZodType<T>, v: unknown): T {
  const r = schema.safeParse(v);
  if (!r.success) {
    const issue = r.error.issues[0];
    return refuse("invalid", `${issue?.path.length ? `${issue.path.join(".")}: ` : ""}${issue?.message ?? "invalid input"}`);
  }
  return r.data;
}

export function cleanName(v: unknown): string {
  const name = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (!name) refuse("invalid", "Give the build a name.");
  if (name.length > MAX_BUILD_NAME_CHARS) refuse("invalid", `Build names are at most ${MAX_BUILD_NAME_CHARS} characters.`);
  return name;
}

export function uniqueRepos(repos: BuildRepo[]) {
  const seen = new Set<string>();
  for (const r of repos) {
    const k = r.repo.toLowerCase();
    if (seen.has(k)) refuse("invalid", `${r.repo} is listed twice.`);
    seen.add(k);
  }
}

export function uniqueServices(services: BuildService[]) {
  const names = new Set<string>();
  const ports = new Set<number>();
  for (const s of services) {
    if (names.has(s.name)) refuse("invalid", `The service ${s.name} is listed twice.`);
    if (s.port && ports.has(s.port)) refuse("invalid", `Two services use port ${s.port}.`);
    if (s.preview && !s.port) refuse("invalid", `${s.name} is shown as a preview, so it needs a port.`);
    names.add(s.name);
    if (s.port) ports.add(s.port);
  }
}

/** Applies a variable change list on top of the build's variables: what the draft's spec would see. */
export function mergeVars(current: { name: string; buildTime: boolean }[], changes: DraftVar[]) {
  const byName = new Map(current.map((v) => [v.name, { name: v.name, buildTime: v.buildTime }]));
  for (const c of changes) {
    if (c.remove) byName.delete(c.name);
    else byName.set(c.name, { name: c.name, buildTime: c.buildTime });
  }
  return [...byName.values()];
}

/** Later changes to the same variable replace earlier ones. */
export function mergeChanges(prev: DraftVar[], next: DraftVar[]): DraftVar[] {
  const m = new Map(prev.map((v) => [v.name, v]));
  for (const v of next) m.set(v.name, v);
  return [...m.values()];
}

// ---------------------------------------------------------------- redaction and logs
const b64 = (s: string) => {
  let bin = "";
  for (const byte of new TextEncoder().encode(s)) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/=+$/, "");
};

/** Replaces every known secret value, and its base64, with [redacted]. Values under 4 characters are not worth the false hits. */
export function redactor(values: string[]): (s: string) => string {
  const needles = [...new Set(values.filter((v) => v.length >= 4).flatMap((v) => [v, b64(v)]))].sort((a, b) => b.length - a.length);
  if (!needles.length) return (s) => s;
  const re = new RegExp(needles.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
  return (s) => s.replace(re, "[redacted]");
}

const bytes = (s: string) => new TextEncoder().encode(s).length;
export const byteLength = bytes;

/** The stored tail from a byte offset: `log` keeps the last LOG_MAX bytes of `logBytes` written; an earlier offset starts at the window. */
export function logFrom(log: string, logBytes: number, after: number): string {
  const all = new TextEncoder().encode(log);
  const start = Math.max(0, logBytes - all.length);
  const from = Math.max(after, start);
  return new TextDecoder().decode(all.subarray(Math.min(all.length, from - start)));
}

/** The log with `chunk` appended, cut to its last LOG_MAX bytes (on a character boundary). */
export function appendLog(log: string, chunk: string): string {
  let out = log + chunk;
  if (bytes(out) > LOG_MAX) {
    const all = new TextEncoder().encode(out);
    let cut = all.length - LOG_MAX;
    while (cut < all.length && (all[cut] & 0xc0) === 0x80) cut++;
    out = new TextDecoder().decode(all.subarray(cut));
  }
  return out;
}

export const tail = (s: string, n = 6) => s.trim().split("\n").slice(-n).join("\n").slice(-600);

// ---------------------------------------------------------------- what runs in the sandbox (buildRuns.ts writeSetup, unchanged)
export const WORK = "/home/user/work";
export const TMP = "/tmp/dorks-build";
const SERVICE_LIMIT_S = 300;
export const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** `service-check <name> <dir> <port> <script>`: starts a service, waits until it listens, requests its first page, stops it. */
const SERVICE_CHECK = `name="$1"; dir="$2"; port="$3"; script="$4"; log="${TMP}/service-$name.log"
cd "$dir" 2>/dev/null || { echo "service $name: the directory $dir does not exist"; exit 1; }
if [ -n "$port" ]; then export PORT="\${PORT:-$port}"; fi # most servers read it; a session's service_start sets it the same way
setsid bash "$script" >"$log" 2>&1 </dev/null &
pid=$!
start=$SECONDS
ok=0
listening() { ss -Hltn "sport = :$port" 2>/dev/null | grep -q .; }
while [ $((SECONDS - start)) -lt ${SERVICE_LIMIT_S} ]; do
  if [ -n "$port" ]; then listening && { ok=1; break; }
  elif [ $((SECONDS - start)) -ge 5 ]; then kill -0 "$pid" 2>/dev/null && ok=1; break; fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
done
ready=$((SECONDS - start))
[ "$ok" = 1 ] && [ -n "$port" ] && {
  html="${TMP}/page-$name.html"
  curl -s -o "$html" --max-time 120 "http://localhost:$port/" || true
  # Trigger dev-server module transforms and dependency pre-bundling (Vite / Vite+), then wait for any in-flight .vite/deps_temp_* to finish before stopping.
  for src in $(grep -oE '<script[^>]+src="(/[^"]+)"' "$html" 2>/dev/null | sed -E 's/.*src="([^"]+)".*/\\1/' | head -n 4); do
    curl -s -o /dev/null --max-time 120 "http://localhost:$port$src" || true
  done
  rm -f "$html"
  warm_end=$((SECONDS + 60))
  while [ "$SECONDS" -lt "$warm_end" ] && [ -n "$(find "$dir" -maxdepth 4 -type d -name 'deps_temp_*' -path '*/.vite/*' 2>/dev/null | head -n 1)" ]; do
    sleep 1
  done
} || true
kill -TERM -- "-$pid" 2>/dev/null
for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
kill -KILL -- "-$pid" 2>/dev/null
if [ "$ok" = 1 ]; then echo "service $name: ready in \${ready}s\${port:+ on port $port}"; exit 0; fi
if [ "$ready" -lt ${SERVICE_LIMIT_S} ]; then echo "service $name: it exited after \${ready}s\${port:+, before anything listened on port $port}. Its last output:"
else echo "service $name: nothing listened on port $port within ${SERVICE_LIMIT_S}s. Its last output:"; fi
tail -n 30 "$log"
exit 1
`;

/** The files a run's setup step writes, and the path of the script that runs them in order. */
export function setupFiles(spec: BuildSpec, env: Record<string, string>): { files: [path: string, content: string][]; script: string } {
  const files: [string, string][] = [];
  const parts = ["set -e", 'export COREPACK_ENABLE_DOWNLOAD_PROMPT="${COREPACK_ENABLE_DOWNLOAD_PROMPT:-0}"', "cd /home/user"];
  if (Object.keys(env).length) {
    files.push([
      `${TMP}/env`,
      Object.entries(env)
        .map(([k, v]) => `${k}=${q(v)}`)
        .join("\n") + "\n",
    ]);
    parts.push(`chmod 600 ${TMP}/env`, `set -a; . ${TMP}/env; set +a`, `rm -f ${TMP}/env`);
  }
  if (spec.setupScript.trim()) {
    files.push([`${TMP}/setup.sh`, spec.setupScript]);
    parts.push(`echo "== setup script"`, `bash -e ${TMP}/setup.sh`);
  }
  spec.repos.forEach((repo, i) => {
    if (!repo.setupScript?.trim()) return;
    files.push([`${TMP}/repo-${i}.sh`, repo.setupScript]);
    parts.push(`echo ${q(`== ${repo.repo}`)}`, `(cd ${q(`${WORK}/${repo.repo}`)} && bash -e ${TMP}/repo-${i}.sh)`);
  });
  const services = servicesOf(spec);
  if (services.length) {
    files.push([`${TMP}/service-check`, SERVICE_CHECK]);
    parts.push(`echo "== services"`);
    for (const s of services) {
      files.push([`${TMP}/svc-${s.name}.sh`, s.command + "\n"]);
      parts.push(`bash ${TMP}/service-check ${q(s.name)} ${q(s.cwd ? `${WORK}/${s.cwd}` : WORK)} ${q(String(s.port ?? ""))} ${TMP}/svc-${s.name}.sh`);
    }
  }
  parts.push(`echo "== done"`);
  files.push([`${TMP}/run`, parts.join("\n") + "\n"]);
  return { files, script: `${TMP}/run` };
}

/** The clone of one repo with a one-shot credential helper reading the token file (both deleted before the setup runs). */
export const cloneCommand = (repo: BuildRepo) => {
  const dir = `${WORK}/${repo.repo}`;
  return (
    `chmod 600 ${TMP}/gh && chmod 700 ${TMP}/cred && mkdir -p ${q(dir.slice(0, dir.lastIndexOf("/")))} && rm -rf ${q(dir)} && ` +
    `git -c credential.helper= -c credential.helper=${q(`${TMP}/cred`)} clone --quiet ${repo.branch ? `--branch ${q(repo.branch)} ` : ""}${q(`https://github.com/${repo.repo}.git`)} ${q(dir)}`
  );
};
export const CRED_HELPER = `#!/bin/sh\n[ "$1" = get ] || exit 0\necho username=x-access-token\necho "password=$(cat ${TMP}/gh)"\n`;
