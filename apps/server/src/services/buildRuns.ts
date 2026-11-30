import { createHash } from "node:crypto";
import { Cause, Data, Effect, Exit, Fiber } from "effect";
import type { BuildSpec, ChatRun, DraftVar, RunKind, RunStatus, RunStep, RunView } from "@dorks/shared";
import { fail, touch, type App } from "../app";
import { snapshotOps, type SnapshotOps } from "@dorks/core/snapshot";
import { insert, update } from "../db";
import { boatBuildFailureMessage } from "@dorks/core/boatSnapshots";
import { instanceId } from "../lib/box";
import { append, hasTimer, setTimer } from "../lifecycle/dispatch";
import { getDork } from "../data";
import { baseKey, buildVarValues, dorkBuild, draftView, getBuild, hashSpec, imageName, isProposal, ownBuild, secretValues, servicesOf, specOf, varsDigest, varsOf, type BuildRow } from "./builds";
import { boatKey, githubToken, readSettings } from "./settings";

// A build run (docs/builds.md, "A run, step by step"): a sandbox from the base snapshot runs the build's setup; an `image` run then
// checks the disk for secrets and saves it as the build's snapshot, a `trial` run stops after the setup. Like the base-snapshot job
// (snapshot.ts): one `build:run:<id>` timer claimed at most once, every provider call idempotent, the sandbox deleted on every outcome,
// a crash re-queued as a new attempt. One run at a time across all builds (Boat's start limits are per account).
//
// An attempt is an Effect fiber. What it holds is scoped to it: the sandbox (`Effect.acquireRelease`), the setup's detached command
// (killed unless it exited) and a saved image whose build was deleted meanwhile (a finalizer), so they are cleaned up however the
// attempt ends. Cancelling a run interrupts its fiber, which stops it where it is and runs that cleanup.
//
// Secrets: an image run of the approved spec gets the build-time variables; a trial gets only the plain ones. The GitHub token is used
// by the clone step and deleted before the setup script starts. Output is redacted before it is stored or shown.

export const RUN_JOB = "build:run:";
export const FORGET_JOB = "build:forget:";
const LOG_MAX = 256 * 1024;
const SETUP_CAP_MS = 30 * 60_000;
const SAVE_POLL_MS = 3_000;
const SAVE_POLLS = 400;
const FLUSH_MS = 500;
const WORK = "/home/user/work";
const TMP = "/tmp/dorks-build";
/** How long a service may take to come up the first time, cold (a first compile, a docker pull). */
const SERVICE_LIMIT_S = 300;

/**
 * `service-check <name> <dir> <port> <script>`: starts one service in its own process group, waits until its port listens (or, without
 * a port, until it has kept running for 5 s), requests its first page, stops the whole group, and says how long it took. Exit 1 with
 * the end of the service's output when it does not come up.
 */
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
[ "$ok" = 1 ] && [ -n "$port" ] && curl -s -o /dev/null --max-time 120 "http://localhost:$port/" || true
kill -TERM -- "-$pid" 2>/dev/null
for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
kill -KILL -- "-$pid" 2>/dev/null
if [ "$ok" = 1 ]; then echo "service $name: ready in \${ready}s\${port:+ on port $port}"; exit 0; fi
if [ "$ready" -lt ${SERVICE_LIMIT_S} ]; then echo "service $name: it exited after \${ready}s\${port:+, before anything listened on port $port}. Its last output:"
else echo "service $name: nothing listened on port $port within ${SERVICE_LIMIT_S}s. Its last output:"; fi
tail -n 30 "$log"
exit 1
`;
export const AGENT_TRIALS_PER_DAY = 10;
export const AGENT_IMAGES_PER_DAY = 5;
const DAY = 24 * 3600_000;

export interface RunRow {
  id: string;
  build_id: string;
  kind: RunKind;
  spec: string;
  spec_hash: string;
  started_by: string;
  status: RunStatus;
  step: RunStep | null;
  error: string | null;
  attempt: number;
  sandbox_id: string | null;
  process_id: number | null;
  command_id: string | null;
  exit_code: number | null;
  log: string;
  log_bytes: number;
  started_at: number | null;
  finished_at: number | null;
  created_at: number;
  dork_id: string | null;
}

export const runViewOf = (r: RunRow): RunView => ({
  id: r.id,
  buildId: r.build_id,
  kind: r.kind,
  status: r.status,
  step: r.step,
  startedBy: r.started_by,
  error: r.error,
  exitCode: r.exit_code,
  specHash: r.spec_hash,
  createdAt: r.created_at,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  logBytes: r.log_bytes,
});

const getRun = (app: App, id: string) => app.db.get<RunRow>("SELECT * FROM build_runs WHERE id = ?", id);

/** What each run's chat card last showed, so a step reported twice (the setup's process id) appends nothing. */
const announced = new WeakMap<App, Map<string, string>>();

/**
 * Shows the run's state in its session's chat (a `build_run` event; the card updates in place). Call after every change to a run, in
 * its transaction. Nothing for an owner's own run, or once the session is gone.
 */
export function announce(app: App, runId: string) {
  const r = getRun(app, runId);
  if (!r?.dork_id) return;
  const dork = getDork(app.db, r.dork_id);
  if (!dork || dork.deleting) return;
  const run: ChatRun = {
    id: r.id,
    buildId: r.build_id,
    buildName: getBuild(app, r.build_id)?.name ?? "",
    kind: r.kind,
    status: r.status,
    step: r.step,
    error: r.error,
    createdAt: r.created_at,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  };
  const seen = announced.get(app) ?? new Map<string, string>();
  announced.set(app, seen);
  const key = JSON.stringify(run);
  if (seen.get(runId) === key) return;
  seen.set(runId, key);
  if (r.status !== "queued" && r.status !== "running") app.db.afterCommit(() => seen.delete(runId));
  append(app, r.dork_id, { type: "build_run", run });
}

/** Failures whose message is already written for the person (or agent) reading it. */
class RunError extends Data.TaggedError("RunError")<{ readonly message: string }> {}
/** A newer attempt (or a cancel) took the run over: this attempt stops without writing anything. */
class Superseded extends Data.TaggedError("Superseded") {}
const runError = (message: string) => new RunError({ message });

/** The fibers of the attempts running now, by run id, so a cancel can interrupt one. */
const running = new WeakMap<App, Map<string, Fiber.Fiber<void>>>();

// ---------------------------------------------------------------- starting and stopping
export interface StartOpts {
  kind: RunKind;
  /** `owner`, or `dork:<id>` (an agent, through its machine_* tools). */
  by: string;
  /** Agent trials run the dork's draft when it has one. */
  draftOf?: string;
  /** The session whose chat shows the run; an agent's own runs default to its dork. */
  dorkId?: string;
}

/** Queues a run. Synchronous: one transaction. Throws `conflict` while this build has a run in progress. */
export function startRun(app: App, buildId: string, o: StartOpts): RunView {
  const s = readSettings(app);
  if (app.cfg.boxProvider === "boat" && !s.boatKeyEnc) fail("not_configured", "Add your Boat API key first.");
  if (!(s.baseSnapshotId ?? app.cfg.baseSnapshotId)) fail("not_configured", "Boat is still being prepared: wait for the base snapshot first.");
  const dorkId = o.dorkId ?? (o.by.startsWith("dork:") ? o.by.slice("dork:".length) : null);
  return app.db.tx(() => {
    const b = ownBuild(app, buildId);
    if (app.db.get("SELECT 1 FROM build_runs WHERE build_id = ? AND status IN ('queued', 'running')", buildId)) fail("conflict", "This build is already running. Wait for it, or cancel it.");
    const vars = varsOf(app, buildId);
    let spec: BuildSpec = specOf(b, vars);
    let draftVars: DraftVar[] | undefined;
    const agent = o.by.startsWith("dork:");
    if (agent) {
      const since = app.now() - DAY;
      if (o.kind === "trial") {
        const n = app.db.get<{ n: number }>("SELECT count(*) AS n FROM build_runs WHERE started_by = ? AND kind = 'trial' AND created_at > ?", o.by, since)?.n ?? 0;
        if (n >= AGENT_TRIALS_PER_DAY) fail("limit", `You used ${AGENT_TRIALS_PER_DAY} trial runs today. Ask the owner to run more.`);
        const draft = o.draftOf ? draftView(app, buildId, o.draftOf) : null;
        if (draft && draft.status === "editing") {
          spec = draft.spec;
          draftVars = draft.vars;
        }
      } else {
        // decision 7: an agent may only (re)build the spec the owner approved, never its draft.
        if (b.approvedHash !== b.specHash) fail("forbidden", "The build's current spec was not approved by the owner.");
        const n = app.db.get<{ n: number }>("SELECT count(*) AS n FROM build_runs WHERE build_id = ? AND kind = 'image' AND started_by LIKE 'dork:%' AND created_at > ?", buildId, since)?.n ?? 0;
        if (n >= AGENT_IMAGES_PER_DAY) fail("limit", `Agents started ${AGENT_IMAGES_PER_DAY} image builds of this machine today. Ask the owner.`);
      }
    }
    if (o.kind === "image") {
      if (isProposal(b)) fail("forbidden", "This build was proposed by an agent and is not approved yet: review its draft first.");
      const missing = vars.filter((v) => v.buildTime && !v.valueEnc).map((v) => v.name);
      if (missing.length) fail("not_configured", `Fill in ${missing.join(", ")} first: the setup script needs ${missing.length === 1 ? "it" : "them"}.`);
    }
    const id = app.uuid();
    // A trial of a draft also carries the draft's variable changes (plain values only: a draft never holds a secret's value).
    insert(app.db, "build_runs", {
      id,
      buildId,
      kind: o.kind,
      spec: draftVars ? { ...spec, draftVars } : spec,
      specHash: hashSpec(spec),
      startedBy: o.by,
      dorkId,
      status: "queued",
      attempt: 1,
      log: "",
      logBytes: 0,
      createdAt: app.now(),
    });
    setTimer(app, "", `${RUN_JOB}${id}`, 0, { attempt: 1 });
    announce(app, id);
    touch(app, { t: "build", buildId });
    touch(app, { t: "builds" });
    return runViewOf(getRun(app, id)!);
  });
}

/** Stops a queued or running run: a running attempt's fiber is interrupted, which deletes its sandbox. */
export function cancelRun(app: App, buildId: string, runId: string) {
  const cancelled = app.db.tx(() => {
    const r = getRun(app, runId);
    if (!r || r.build_id !== buildId) return fail("not_found", "This run no longer exists.");
    if (r.status !== "queued" && r.status !== "running") return false;
    update(app.db, "build_runs", { id: runId }, { status: "cancelled", finishedAt: app.now(), error: "Cancelled." });
    announce(app, runId);
    touch(app, { t: "build", buildId });
    touch(app, { t: "builds" });
    return true;
  });
  const fiber = cancelled ? running.get(app)?.get(runId) : undefined;
  if (fiber) Effect.runFork(Fiber.interrupt(fiber));
}

/** After a restart: queued or running runs without a timer run again, as a new attempt (the next attempt deletes the old sandbox). */
export function recoverBuildRuns(app: App) {
  for (const r of app.db.all<RunRow>("SELECT * FROM build_runs WHERE status IN ('queued', 'running')")) {
    if (hasTimer(app, "", `${RUN_JOB}${r.id}`)) continue;
    app.db.tx(() => {
      update(app.db, "build_runs", { id: r.id }, { attempt: r.attempt + 1, status: "queued" });
      announce(app, r.id);
      setTimer(app, "", `${RUN_JOB}${r.id}`, 0, { attempt: r.attempt + 1 });
    });
  }
}

/** The stored (redacted) log from a byte offset, for the UI and the agent's machine_logs. */
export function runLog(app: App, buildId: string, runId: string, after = 0): { text: string; next: number; done: boolean; run: RunView } {
  const r = getRun(app, runId);
  if (!r || r.build_id !== buildId) return fail("not_found", "This run no longer exists.");
  // `log` keeps the last LOG_MAX bytes of `log_bytes` written; an offset before that window starts at the window.
  const start = Math.max(0, r.log_bytes - Buffer.byteLength(r.log));
  const from = Math.max(after, start);
  const text = Buffer.from(r.log)
    .subarray(from - start)
    .toString("utf8");
  return { text, next: r.log_bytes, done: r.status !== "queued" && r.status !== "running", run: runViewOf(r) };
}

// ---------------------------------------------------------------- redaction
/** Replaces every known secret value, and its base64, with [redacted]. Values under 4 characters are not worth the false hits. */
export function redactor(values: string[]): (s: string) => string {
  const needles = [...new Set(values.filter((v) => v.length >= 4).flatMap((v) => [v, Buffer.from(v).toString("base64").replace(/=+$/, "")]))].sort((a, b) => b.length - a.length);
  if (!needles.length) return (s) => s;
  const re = new RegExp(needles.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
  return (s) => s.replace(re, "[redacted]");
}

// ---------------------------------------------------------------- the job
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const fromPromise = <A>(f: () => Promise<A>) => Effect.tryPromise({ try: f, catch: (e) => e });
const runLabel = (app: App, buildId: string) =>
  createHash("sha256")
    .update(`build-run\n${instanceId(app)}\n${buildId}`)
    .digest("hex");

/** Moves the run to `step`, or fails with `Superseded` when a newer attempt (or a cancel) took it over. */
const progress = (app: App, runId: string, attempt: number, step: RunStep, patch: Record<string, unknown> = {}) =>
  Effect.suspend(() => {
    const current = app.db.tx(() => {
      const r = getRun(app, runId);
      if (!r || r.status !== "running" || r.attempt !== attempt) return false;
      update(app.db, "build_runs", { id: runId }, { step, ...patch });
      announce(app, runId);
      touch(app, { t: "build", buildId: r.build_id });
      return true;
    });
    return current ? Effect.void : Effect.fail(new Superseded());
  });

const tail = (s: string, n = 6) => {
  const t = s.trim().split("\n").slice(-n).join("\n");
  return t.slice(-600);
};

/** One attempt of a run. What it holds (sandbox, command, saved image) is scoped to the attempt, not kept here. */
interface Run {
  app: App;
  runId: string;
  attempt: number;
  r0: RunRow;
  build: BuildRow;
}

/** What the run's steps need, worked out before any sandbox exists. */
interface RunInputs {
  base: string;
  baseAt: string;
  gh: string | undefined;
  env: Record<string, string>;
  varsAt: string;
  redact: (s: string) => string;
}

/** The `build:run:<id>` job (Promise edge for lifecycle/jobs.ts): runs the attempt as a fiber a cancel can interrupt. */
export async function runBuildRun(app: App, runId: string, attempt: number): Promise<void> {
  const fiber = Effect.runFork(buildRunJob(app, runId, attempt));
  const live = running.get(app) ?? new Map<string, Fiber.Fiber<void>>();
  running.set(app, live);
  live.set(runId, fiber);
  try {
    await Effect.runPromise(Effect.exit(Fiber.join(fiber)));
  } finally {
    if (live.get(runId) === fiber) live.delete(runId);
  }
}

/** One attempt. Never fails: a failure is recorded on the run; an interrupt (a cancel) only cleans up. */
export const buildRunJob = (app: App, runId: string, attempt: number): Effect.Effect<void> =>
  Effect.suspend(() => {
    const r0 = getRun(app, runId);
    if (!r0 || r0.attempt !== attempt || (r0.status !== "queued" && r0.status !== "running")) return Effect.void;
    // One run at a time across builds: wait for the other one.
    const other = app.db.get<{ id: string }>("SELECT id FROM build_runs WHERE status = 'running' AND id != ?", runId);
    if (other) return Effect.sync(() => app.db.tx(() => setTimer(app, "", `${RUN_JOB}${runId}`, 5_000, { attempt })));
    const build = getBuild(app, r0.build_id);
    if (!build) return Effect.void;
    app.db.tx(() => {
      update(app.db, "build_runs", { id: runId }, { status: "running", step: "prepare", startedAt: app.now(), error: null });
      announce(app, runId);
      touch(app, { t: "build", buildId: build.id });
      touch(app, { t: "builds" });
    });
    const run: Run = { app, runId, attempt, r0, build };
    // The failure is recorded before the scope closes (the sandbox is deleted after), as before.
    return runSteps(run).pipe(
      Effect.tap(() => Effect.sync(() => console.error(`build run ${r0.kind} succeeded`, build.id.slice(0, 8)))),
      Effect.catchCause((cause) => recordFailure(run, cause)),
      Effect.scoped,
    );
  });

const runSteps = Effect.fnUntraced(function* (run: Run) {
  const { app, runId, attempt, r0, build } = run;
  const driver = snapshotOps(yield* fromPromise(() => app.getSnapshotDriver()));
  const inputs = yield* fromPromise(() => runInputs(run));

  yield* progress(app, runId, attempt, "prepare");
  const leftovers = new Set<string>(r0.sandbox_id ? [r0.sandbox_id] : []);
  for (const b of yield* driver.listBuildSandboxes(runLabel(app, build.id), "dorks-run")) leftovers.add(b.id);
  for (const id of leftovers) yield* removeSandbox(app, driver, id);

  yield* progress(app, runId, attempt, "create");
  const spec = JSON.parse(r0.spec) as BuildSpec;
  const sandboxId = yield* runSandbox(run, driver, spec, inputs.base);
  yield* progress(app, runId, attempt, "start", { sandboxId });
  yield* driver.waitReady(sandboxId);

  if (spec.repos.length) yield* cloneRepos(run, driver, sandboxId, spec, inputs);
  yield* runSetup(run, driver, sandboxId, spec, inputs);
  if (r0.kind === "image") yield* saveImage(run, driver, sandboxId, inputs);
  else yield* finishRun(run, () => update(app.db, "build_runs", { id: runId }, { status: "succeeded", step: null, finishedAt: app.now() }));
});

/** The run's sandbox, from the base snapshot at the build's size; deleted when the attempt's scope closes. */
const runSandbox = ({ app, runId, attempt, build }: Run, driver: SnapshotOps, spec: BuildSpec, base: string) =>
  Effect.acquireRelease(
    driver
      .createBuildSandbox({
        name: `dorks-build-${build.name}`.slice(0, 120),
        label: runLabel(app, build.id),
        labelKey: "dorks-run",
        key: `dorks-run-${runId}-${attempt}`,
        from: base,
        type: spec.machineType,
      })
      .pipe(Effect.map(({ id }) => id)),
    (id) => removeSandbox(app, driver, id),
  );

async function runInputs({ app, r0, build }: Run): Promise<RunInputs> {
  const spec = JSON.parse(r0.spec) as BuildSpec & { draftVars?: DraftVar[] };
  const base = readSettings(app).baseSnapshotId ?? app.cfg.baseSnapshotId;
  if (!base) throw runError("Boat is still being prepared: wait for the base snapshot, then retry.");
  const baseAt = baseKey(app);
  const gh = spec.repos.length ? ((await githubToken(app)) ?? (app.cfg.boxProvider === "sim" ? "sim-github-token" : undefined)) : undefined;
  if (spec.repos.length && !gh) throw runError("Connect GitHub in Settings (sign in with the GitHub CLI): the build clones repositories.");
  // An image run of the approved spec gets the build-time variables; anything else gets the plain ones only.
  const approved = r0.kind === "image" && build.approvedHash === r0.spec_hash;
  const allBuildTime = await buildVarValues(app, build.id, true);
  const secrets = new Set(
    varsOf(app, build.id)
      .filter((v) => v.secret)
      .map((v) => v.name),
  );
  const values = { ...allBuildTime };
  for (const v of spec.draftVars ?? []) {
    if (v.remove || v.secret) delete values[v.name];
    else if (v.value !== undefined) values[v.name] = v.value;
    if (v.secret) secrets.add(v.name);
  }
  const env = Object.fromEntries(Object.entries(values).filter(([k]) => spec.buildTimeVars.includes(k) && (approved || !secrets.has(k))));
  const varsAt = varsDigest(app, build.id, allBuildTime);
  const redact = redactor(await scannedValues(app, build.id, gh));
  return { base, baseAt, gh, env, varsAt, redact };
}

/** The values that must never show in a log or on the saved disk: the build's secrets, and the GitHub token on a real provider. */
async function scannedValues(app: App, buildId: string, gh: string | undefined): Promise<string[]> {
  return [...(await secretValues(app, buildId)), ...(gh && app.cfg.boxProvider !== "sim" ? [gh] : [])];
}

const cloneRepos = Effect.fnUntraced(function* ({ app, runId, attempt }: Run, driver: SnapshotOps, sandboxId: string, spec: BuildSpec, { gh, redact }: RunInputs) {
  yield* progress(app, runId, attempt, "clone");
  // The token lives in a 0600 file read by a one-shot credential helper, and both are gone before the setup script runs.
  yield* driver.writeFile(sandboxId, `${TMP}/gh`, gh!, "utf8");
  yield* driver.writeFile(sandboxId, `${TMP}/cred`, `#!/bin/sh\n[ "$1" = get ] || exit 0\necho username=x-access-token\necho "password=$(cat ${TMP}/gh)"\n`, "utf8");
  yield* Effect.forEach(spec.repos, (repo) => cloneRepo(app, driver, sandboxId, repo, redact), { discard: true }).pipe(
    Effect.ensuring(driver.run(sandboxId, `rm -rf ${TMP}/gh ${TMP}/cred`, 60).pipe(Effect.ignore)),
  );
});

const cloneRepo = Effect.fnUntraced(function* (app: App, driver: SnapshotOps, sandboxId: string, repo: BuildSpec["repos"][number], redact: (s: string) => string) {
  const dir = `${WORK}/${repo.repo}`;
  const cmd =
    `chmod 600 ${TMP}/gh && chmod 700 ${TMP}/cred && mkdir -p ${q(dir.slice(0, dir.lastIndexOf("/")))} && rm -rf ${q(dir)} && ` +
    `git -c credential.helper= -c credential.helper=${q(`${TMP}/cred`)} clone --quiet ${repo.branch ? `--branch ${q(repo.branch)} ` : ""}${q(`https://github.com/${repo.repo}.git`)} ${q(dir)}`;
  const res = yield* execLong(driver, sandboxId, cmd, 20 * 60_000, app.now);
  if (res.exitCode !== 0) return yield* runError(`Could not clone ${repo.repo}${res.timedOut ? " (it took more than 20 minutes)" : ""}. ${redact(tail(res.stderr || res.stdout, 3))}`.trim());
});

/** Writes the setup's files and the script that runs them in order; returns that script's path. */
const writeSetup = Effect.fnUntraced(function* (driver: SnapshotOps, sandboxId: string, spec: BuildSpec, env: Record<string, string>) {
  const parts = ["set -e", "cd /home/user"];
  if (Object.keys(env).length) {
    yield* driver.writeFile(
      sandboxId,
      `${TMP}/env`,
      Object.entries(env)
        .map(([k, v]) => `${k}=${q(v)}`)
        .join("\n") + "\n",
      "utf8",
    );
    parts.push(`chmod 600 ${TMP}/env`, `set -a; . ${TMP}/env; set +a`, `rm -f ${TMP}/env`);
  }
  if (spec.setupScript.trim()) {
    yield* driver.writeFile(sandboxId, `${TMP}/setup.sh`, spec.setupScript, "utf8");
    parts.push(`echo "== setup script"`, `bash -e ${TMP}/setup.sh`);
  }
  spec.repos.forEach((repo, i) => {
    if (!repo.setupScript?.trim()) return;
    parts.push(`echo ${q(`== ${repo.repo}`)}`, `(cd ${q(`${WORK}/${repo.repo}`)} && bash -e ${TMP}/repo-${i}.sh)`);
  });
  for (const [i, repo] of spec.repos.entries()) if (repo.setupScript?.trim()) yield* driver.writeFile(sandboxId, `${TMP}/repo-${i}.sh`, repo.setupScript, "utf8");
  // Services (docs/services.md): each is started as the session would start it, waited on until it listens, asked for its first page
  // (which is when Vite, Next.js and the like compile and fill their caches), then stopped. The image keeps those caches, so the
  // agent's first start is fast, and a service that cannot start fails the build here instead of in a session.
  const services = servicesOf(spec);
  if (services.length) {
    yield* driver.writeFile(sandboxId, `${TMP}/service-check`, SERVICE_CHECK, "utf8");
    parts.push(`echo "== services"`);
    for (const s of services) {
      yield* driver.writeFile(sandboxId, `${TMP}/svc-${s.name}.sh`, s.command + "\n", "utf8");
      parts.push(`bash ${TMP}/service-check ${q(s.name)} ${q(s.cwd ? `${WORK}/${s.cwd}` : WORK)} ${q(String(s.port ?? ""))} ${TMP}/svc-${s.name}.sh`);
    }
  }
  parts.push(`echo "== done"`);
  yield* driver.writeFile(sandboxId, `${TMP}/run`, parts.join("\n") + "\n", "utf8");
  return `${TMP}/run`;
});

const runSetup = Effect.fnUntraced(function* ({ app, runId, attempt }: Run, driver: SnapshotOps, sandboxId: string, spec: BuildSpec, { env, redact }: RunInputs) {
  yield* progress(app, runId, attempt, "setup");
  const script = yield* writeSetup(driver, sandboxId, spec, env);
  // The detached setup is killed unless it exited by itself (a failure, a cap, a cancel), before its sandbox is deleted.
  const exitCode = yield* Effect.acquireUseRelease(
    driver.runDetached(sandboxId, `bash ${script}`),
    (started) =>
      progress(app, runId, attempt, "setup", { processId: started.processId, commandId: started.commandId ?? null }).pipe(
        Effect.andThen(follow(app, driver, runId, attempt, sandboxId, started.processId, redact)),
      ),
    (started, exit) => (Exit.isSuccess(exit) ? Effect.void : driver.killCommand(sandboxId, started.processId).pipe(Effect.ignore)),
  );
  app.db.tx(() => update(app.db, "build_runs", { id: runId }, { exitCode }));
  if (exitCode !== 0) {
    const log = getRun(app, runId)?.log ?? "";
    return yield* runError(`The setup failed (exit ${exitCode ?? "unknown"}).\n${tail(log)}`.trim());
  }
});

/** Fails the run unless a secret value is on the machine's disk. */
const scanForSecrets = Effect.fnUntraced(function* ({ app, build }: Run, driver: SnapshotOps, sandboxId: string, gh: string | undefined) {
  const values = (yield* fromPromise(() => scannedValues(app, build.id, gh))).filter((v) => v.length >= 4 && !v.includes("\n"));
  if (!values.length) return;
  yield* driver.writeFile(sandboxId, "/tmp/dorks-scan", values.join("\n") + "\n", "utf8");
  const scan = yield* execLong(
    driver,
    sandboxId,
    `chmod 600 /tmp/dorks-scan; hits=$(sudo grep -rlsIF -f /tmp/dorks-scan /home /root /etc /usr/local /opt /var/lib 2>/dev/null | head -5); rm -f /tmp/dorks-scan; printf '%s' "$hits"`,
    20 * 60_000,
    app.now,
  );
  if (scan.timedOut) return yield* runError("The secret check took more than 20 minutes, so the image was not saved. Retry the build.");
  const hits = scan.stdout.trim();
  if (hits)
    return yield* runError(
      `A secret value was found on the machine, so it was not saved: ${hits.split("\n").join(", ")}. Make the setup keep secrets out of files (pass them in the environment), then build again.`,
    );
  if (scan.exitCode !== 0 && !scan.stdout) return yield* runError("The secret check could not run. Retry the build.");
});

const saveImage = Effect.fnUntraced(function* (run: Run, driver: SnapshotOps, sandboxId: string, { gh, baseAt, varsAt }: RunInputs) {
  const { app, runId, attempt, r0, build } = run;
  yield* progress(app, runId, attempt, "scan");
  yield* scanForSecrets(run, driver, sandboxId, gh);
  // Boat keeps every command's output in ~/.ascii/processes (and in its command history, 90 days): the build's own commands (the
  // clone, the setup, the scan) are not part of the machine, so they do not go into the image.
  yield* driver.run(sandboxId, `rm -rf ${TMP}; rm -f ~/.ascii/processes/*`, 60).pipe(Effect.ignore);

  yield* progress(app, runId, attempt, "save");
  const name = imageName(app, build.id);
  // From here an image may exist: if the build is deleted meanwhile, it must not be left behind (runs before the sandbox's delete).
  yield* Effect.addFinalizer(() => forgetIfOrphaned(app, driver, build.id, name));
  yield* driver.saveSnapshot(sandboxId, name);
  yield* waitSaved(app, driver, name, sandboxId);

  yield* progress(app, runId, attempt, "finish");
  yield* finishRun(run, () => {
    const now = app.now();
    update(app.db, "builds", { id: build.id }, { image: name, imageHash: r0.spec_hash, imageBase: baseAt, imageVars: varsAt, imageAt: now });
    update(app.db, "build_runs", { id: runId }, { status: "succeeded", step: null, finishedAt: now });
  });
});

const forgetIfOrphaned = (app: App, driver: SnapshotOps, buildId: string, name: string) =>
  Effect.suspend(() =>
    getBuild(app, buildId)
      ? Effect.void
      : driver.deleteSnapshot(name).pipe(Effect.catch(() => Effect.sync(() => app.db.tx(() => setTimer(app, "", `${FORGET_JOB}${name}`, 30_000, { image: name, attempt: 1 }))))),
  );

/** Applies the run's success in one transaction, unless a newer attempt (or a cancel) took the run over. */
const finishRun = ({ app, runId, attempt, build }: Run, apply: () => void) =>
  Effect.suspend(() => {
    const current = app.db.tx(() => {
      const r = getRun(app, runId);
      if (!r || r.status !== "running" || r.attempt !== attempt) return false;
      apply();
      announce(app, runId);
      touch(app, { t: "build", buildId: build.id });
      touch(app, { t: "builds" });
      return true;
    });
    return current ? Effect.void : Effect.fail(new Superseded());
  });

/** Marks the attempt failed with a message for its reader, unless it was superseded or interrupted (a cancel). */
function recordFailure({ app, runId, attempt, r0 }: Run, cause: Cause.Cause<unknown>): Effect.Effect<void> {
  if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause as Cause.Cause<never>);
  const e = Cause.squash(cause);
  if (e instanceof Superseded) return Effect.void;
  return Effect.sync(() => {
    console.error(`build run ${r0.kind} failed`, e instanceof Error ? e.message.split("\n")[0].slice(0, 200) : "unknown");
    const message = e instanceof RunError ? e.message : boatBuildFailureMessage(e);
    app.db.tx(() => {
      const r = getRun(app, runId);
      if (!r || r.attempt !== attempt || r.status !== "running") return;
      update(app.db, "build_runs", { id: runId }, { status: "failed", error: message, finishedAt: app.now() });
      announce(app, runId);
      touch(app, { t: "build", buildId: r.build_id });
      touch(app, { t: "builds" });
    });
  });
}

/** Appends output to the run's log; only whole lines unless forced, so a secret split across chunks is redacted in one piece. */
function logWriter(app: App, runId: string, attempt: number, redact: (s: string) => string) {
  let pending = "";
  let flushedAt = 0;
  const flush = (force = false) => {
    if (!pending || (!force && app.now() - flushedAt < FLUSH_MS)) return;
    const cut = force || pending.length > 64 * 1024 ? pending.length : pending.lastIndexOf("\n") + 1;
    if (!cut) return;
    const chunk = redact(pending.slice(0, cut));
    pending = pending.slice(cut);
    flushedAt = app.now();
    app.db.tx(() => {
      const r = getRun(app, runId);
      if (!r || r.status !== "running" || r.attempt !== attempt) throw new Superseded();
      let log = r.log + chunk;
      if (log.length > LOG_MAX) log = log.slice(log.length - LOG_MAX);
      update(app.db, "build_runs", { id: runId }, { log, logBytes: r.log_bytes + Buffer.byteLength(chunk) });
      touch(app, { t: "build", buildId: r.build_id });
    });
  };
  return {
    write: (data: string) => {
      pending += data;
      flush();
    },
    flush,
    /** A reconnect is not the end of the output: keep an incomplete last line, so a secret split across two streams is redacted whole. */
    reconnected: () => {
      flushedAt = 0;
      flush();
    },
  };
}

/** Streams the setup's output into the run's log until it exits; enforces the time cap and notices a newer attempt. */
const follow = Effect.fnUntraced(function* (app: App, driver: SnapshotOps, runId: string, attempt: number, sandboxId: string, processId: number, redact: (s: string) => string) {
  const log = logWriter(app, runId, attempt, redact);
  const deadline = app.now() + SETUP_CAP_MS;
  let offsets = { stdout: 0, stderr: 0 };
  for (;;) {
    if (app.now() > deadline) return yield* runError(`The setup did not finish in ${SETUP_CAP_MS / 60_000} minutes, so it was stopped.`);
    const res = yield* driver.attach(sandboxId, processId, offsets, (_s, data) => log.write(data));
    offsets = res.offsets;
    if (res.t === "exit") {
      log.flush(true);
      return res.exitCode;
    }
    log.reconnected();
    const r = getRun(app, runId);
    if (!r || r.status !== "running" || r.attempt !== attempt) return yield* new Superseded();
  }
});

interface LongResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/**
 * Runs a command that can take minutes (a clone, the secret scan) detached, and collects its output over the attach stream: a long
 * synchronous command call is cut by proxies and is capped at 10 minutes by Boat. Output is kept to the last 64 KB per stream. The
 * command is stopped unless it exited by itself (it hit the cap, the stream failed, or the run was cancelled).
 */
const execLong = (driver: SnapshotOps, sandboxId: string, command: string, capMs: number, now: () => number): Effect.Effect<LongResult, unknown> =>
  Effect.acquireUseRelease(
    driver.runDetached(sandboxId, command),
    ({ processId }) => collect(driver, sandboxId, processId, now() + capMs, now),
    ({ processId }, exit) => (Exit.isSuccess(exit) && !exit.value.timedOut ? Effect.void : driver.killCommand(sandboxId, processId).pipe(Effect.ignore)),
  );

const collect = Effect.fnUntraced(function* (driver: SnapshotOps, sandboxId: string, processId: number, deadline: number, now: () => number) {
  const out = { stdout: "", stderr: "" };
  let offsets = { stdout: 0, stderr: 0 };
  for (;;) {
    if (now() > deadline) return { exitCode: null, ...out, timedOut: true } satisfies LongResult;
    const res = yield* driver.attach(sandboxId, processId, offsets, (stream, data) => {
      out[stream] = (out[stream] + data).slice(-64 * 1024);
    });
    offsets = res.offsets;
    if (res.t === "exit") return { exitCode: res.exitCode, ...out, timedOut: false } satisfies LongResult;
  }
});

const waitSaved = Effect.fnUntraced(function* (app: App, driver: SnapshotOps, name: string, sandboxId: string) {
  for (let i = 0; i < SAVE_POLLS; i++) {
    const info = yield* driver.getSnapshot(name);
    if (info?.sourceSandboxId === sandboxId) {
      if (info.status === "ready") return;
      if (info.status === "failed") return yield* runError(`Boat could not save the image: ${(info.error ?? "no reason given").slice(0, 200)}`);
    }
    yield* Effect.promise(() => app.sleep(SAVE_POLL_MS));
  }
  return yield* runError("Boat took too long to save the image. Check Boat, then build again.");
});

const removeSandbox = (app: App, driver: SnapshotOps, id: string) =>
  driver.deleteSandbox(id).pipe(
    Effect.catch((e) =>
      Effect.sync(() => {
        console.error("could not delete a build sandbox; retrying", e instanceof Error ? e.message.slice(0, 200) : "unknown");
        app.db.tx(() => setTimer(app, "", `orphan:${id}`, 15_000, { boxId: id, attempt: 1 }));
      }),
    ),
  );

/** `build:forget:<image>`: a deleted build's saved snapshot. Retried with backoff; Boat answers a missing one as done. */
export async function forgetImage(app: App, image: string, attempt: number) {
  try {
    if (app.cfg.boxProvider === "boat" && !(await boatKey(app))) return;
    await (await app.getSnapshotDriver()).deleteSnapshot(image);
  } catch (e) {
    console.error("could not delete a build image; retrying", e instanceof Error ? e.message.slice(0, 200) : "unknown");
    if (attempt < 6) app.db.tx(() => setTimer(app, "", `${FORGET_JOB}${image}`, 30_000 * 2 ** attempt, { image, attempt: attempt + 1 }));
  }
}

/** The agent's way in (machine_run): its own dork's build only. */
export function startRunForDork(app: App, dorkId: string, kind: RunKind): RunView {
  const b = dorkBuild(app, dorkId);
  if (!b) return fail("not_configured", "This session runs on the base machine, not on a build. Propose one with machine_draft first.");
  return startRun(app, b.id, { kind, by: `dork:${dorkId}`, draftOf: dorkId });
}
