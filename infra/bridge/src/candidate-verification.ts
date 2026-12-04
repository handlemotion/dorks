import { candidateVerificationStages, verificationObservations, verificationChecklist, type VerificationObservation, type VerificationRun, type VerificationStep } from "@dorks/shared";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BoxGit } from "./box-git";
import { startRecorder, type Recorder } from "./record-proxy";
import { PlanError, runVerificationCommand, startVerificationService, stopVerificationService } from "./verification-service";
import { candidatePlan, type BuildContext } from "./verification";
import { workingTree } from "./verify";

type Call = (args: Record<string, unknown>) => Promise<unknown>;
type Started = {
  runId: string;
  database: { envVar: string; url: string } | null;
  telemetry: { dsn: string; environment: string; sampleRate: number } | null;
  expiresAt: number;
};

const COMMAND_TIMEOUT = 4 * 60_000;
/** What the agent adds to a run's startup recipe: variables for the candidate's process and a command run in its checkout before the build. */
export type CandidateExtras = { env?: Record<string, string>; setup?: string };
const SYSTEM_ENV = ["PATH", "LANG", "LC_ALL", "TERM", "TZ", "USER", "LOGNAME"];

export class CandidateVerification {
  private run: ActiveRun | undefined;
  private busy = false;

  async start(dir: string, build: BuildContext | null, service: string | undefined, call: Call, requireMaskedData = false, extras: CandidateExtras = {}) {
    if (this.busy || this.run) throw new PlanError("Finish or cancel the current verification before starting another.");
    this.busy = true;
    try {
      return await this.boot(dir, build, service, call, requireMaskedData, extras);
    } finally {
      this.busy = false;
    }
  }

  private async boot(dir: string, build: BuildContext | null, service: string | undefined, call: Call, requireMaskedData: boolean, extras: CandidateExtras) {
    const git = new BoxGit(process.env);
    const repo = (await git.read(["rev-parse", "--show-toplevel"], dir))?.trim();
    if (!repo) throw new PlanError("Start verification from a Git checkout.");
    const sha = (await git.read(["rev-parse", "HEAD"], repo))?.trim();
    const tree = await workingTree({ env: process.env, workDir: repo, runAs: null }, repo);
    if (!tree || !sha) throw new PlanError("Could not identify the candidate source.");
    const draft = tree !== (await git.read(["rev-parse", `${sha}^{tree}`], repo))?.trim();
    const origin = await git.origin(repo);
    const branch = (await git.read(["symbolic-ref", "--quiet", "--short", "HEAD"], repo))?.trim();
    const started = (await call({ action: "start", sha, draft, repo: origin, branch, requireMaskedData })) as Started;
    const run = new ActiveRun(repo, tree, started, call, extras);
    this.run = run;
    try {
      const result = await run.boot(git, sha, draft, build, service, origin);
      run.expire(() => {
        if (this.run === run) this.run = undefined;
      });
      return result;
    } catch (e) {
      this.run = undefined;
      await run.abort("The candidate could not start.").catch(() => {});
      throw e;
    }
  }

  async finish(runId: string, value: unknown) {
    const run = this.active(runId);
    const observations = verificationObservations.parse(value);
    this.busy = true;
    try {
      const result = await run.finish(observations);
      this.run = undefined;
      return result;
    } finally {
      this.busy = false;
    }
  }

  async cancel(runId: string) {
    const run = this.active(runId);
    this.busy = true;
    try {
      await run.abort("The agent cancelled the verification.");
      this.run = undefined;
    } finally {
      this.busy = false;
    }
  }

  async update(runId: string, detail?: string, checklist?: unknown) {
    await this.active(runId).update(detail, checklist);
  }

  async shutdown() {
    await this.run?.abort("The agent session ended.", true).catch(() => {});
    this.run = undefined;
  }

  private active(runId: string) {
    if (this.busy || this.run?.id !== runId) throw new PlanError("No matching active verification in this agent session.");
    return this.run;
  }
}

class ActiveRun {
  readonly id: string;
  private root: string | undefined;
  private child: ChildProcess | undefined;
  private source: string | undefined;
  private recorder: Recorder | undefined;
  private timer: NodeJS.Timeout | undefined;
  private stopping: Promise<void> | undefined;
  private requests = 0;
  private report: Record<string, unknown> | undefined;
  private steps: VerificationStep[] = candidateVerificationStages.map((label, i) => ({ label, state: i ? "pending" : "running" }));

  constructor(
    private repo: string,
    private tree: string,
    private started: Started,
    private call: Call,
    private extras: CandidateExtras = {},
  ) {
    this.id = started.runId;
  }

  async boot(git: BoxGit, sha: string, draft: boolean, build: BuildContext | null, service: string | undefined, origin: string | null) {
    const root = mkdtempSync(join(tmpdir(), "dorks-verification-"));
    this.root = root;
    const source = join(root, "candidate");
    this.source = source;
    await git.run(["worktree", "add", "--detach", source, sha], this.repo).then((r) => {
      if (r.code !== 0) throw new PlanError("Could not check out the candidate.");
    });
    if (draft && (await git.run(["read-tree", "--reset", "-u", this.tree], source)).code !== 0) throw new PlanError("Could not snapshot the uncommitted candidate.");

    const plan = candidatePlan(source, this.repo, build, service, origin);
    const env = this.environment();
    const data = this.started.database ? "Fresh masked data" : "No masked data source";
    await this.stage(0, "passed", data);
    await this.stage(1, "running");
    if (plan.setup) await runVerificationCommand(plan.setup, source, env, COMMAND_TIMEOUT, () => {});
    if (this.extras.setup) await runVerificationCommand(this.extras.setup, source, env, COMMAND_TIMEOUT, () => {});
    await this.stage(1, "passed", plan.setup || this.extras.setup ? undefined : "Candidate source");
    await this.stage(2, "running");
    for (const command of [plan.migrate, plan.seed]) {
      if (command) await runVerificationCommand(command, source, env, COMMAND_TIMEOUT, () => {});
    }
    await this.stage(2, plan.migrate || plan.seed ? "passed" : "skipped");
    await this.stage(3, "running");
    this.child = await startVerificationService(plan.service, source, env, () => {});
    this.recorder = await startRecorder({
      port: 0,
      target: plan.service.port,
      onRequest: ({ path }) => {
        if (!/^\/(health(?:z|check)?|readyz?|livez?|ping)(?:[/?]|$)/i.test(path)) this.requests++;
      },
    });
    const url = `http://localhost:${this.recorder.port}`;
    await this.stage(3, "passed");
    await this.stage(4, "running", "Agent checks");
    return { runId: this.id, url, data, draft, expiresAt: this.started.expiresAt, traces: this.started.telemetry?.environment, source };
  }

  private environment(): NodeJS.ProcessEnv {
    const env = Object.fromEntries(SYSTEM_ENV.map((key) => [key, process.env[key]]));
    const { database, telemetry } = this.started;
    return {
      ...env,
      ...this.extras.env,
      HOME: this.root,
      TMPDIR: this.root,
      ...(database ? { [database.envVar]: database.url } : {}),
      ...(telemetry ? { SENTRY_DSN: telemetry.dsn, SENTRY_ENVIRONMENT: telemetry.environment, SENTRY_TRACES_SAMPLE_RATE: String(telemetry.sampleRate) } : {}),
    };
  }

  private async stage(index: number, state: VerificationStep["state"], detail?: string) {
    this.steps[index] = { label: candidateVerificationStages[index]!, state, detail };
    await this.call({ action: "progress", runId: this.id, steps: this.steps });
  }

  async update(detail?: string, value?: unknown) {
    if (this.report) throw new PlanError("This verification has already stopped. Retry submitting its result.");
    const checklist = value === undefined ? this.steps[4]?.checklist : verificationChecklist.safeParse(value);
    if (checklist && "success" in checklist && !checklist.success) throw new PlanError(checklist.error.issues[0]?.message ?? "Invalid verification checklist.");
    this.steps[4] = { label: candidateVerificationStages[4], state: "running", detail: detail?.slice(0, 200), checklist: checklist && "success" in checklist ? checklist.data : checklist };
    await this.call({ action: "progress", runId: this.id, steps: this.steps });
  }

  async finish(observations: VerificationObservation[]) {
    if (!this.report) {
      const checklist = this.steps[4]?.checklist;
      if (checklist?.some((check) => !observations.some((observation) => observation.expected === check.expected)))
        throw new PlanError("Report an outcome for each checklist item, or revise the checklist before finishing.");
      const passed = observations.every((o) => o.outcome === "passed");
      if (passed && (!this.requests || this.child?.exitCode !== null || this.child.signalCode !== null))
        throw new PlanError("Exercise the running candidate through its verification URL before marking it passed.");
      if (passed && this.source && (await workingTree({ env: process.env, workDir: this.source, runAs: null }, this.source)) !== this.tree)
        throw new PlanError("The candidate source changed while it was running. Cancel it and verify a fresh snapshot.");
      const reported = observations.map((o, index) => (index === 0 && this.requests ? { ...o, evidence: `${o.evidence} · Recorded ${this.requests} HTTP requests`.slice(0, 500) } : o));
      // A blocked check is not a failure of the change: the step is left undecided, and only a failed check marks it failed.
      const state = passed ? "passed" : observations.some((o) => o.outcome === "failed") ? "failed" : "skipped";
      this.steps[4] = { label: candidateVerificationStages[4], state, detail: `${observations.length} ${observations.length === 1 ? "check" : "checks"}` };
      this.report = { action: "finish", runId: this.id, steps: this.steps, requests: this.requests, observations: reported, repoDir: this.repo, tree: this.tree };
    }
    await this.stop();
    return (await this.call(this.report)) as VerificationRun;
  }

  expire(onExpire: () => void) {
    this.timer = setTimeout(
      () => {
        void this.abort("The verification environment expired.")
          .catch(() => {})
          .finally(onExpire);
      },
      Math.max(0, this.started.expiresAt - Date.now()),
    );
    this.timer.unref();
  }

  async abort(error: string, sessionEnded = false) {
    const active = this.steps.find((step) => step.state === "running");
    if (active) active.state = "failed";
    await this.stop();
    await this.call({ action: "abort", runId: this.id, error, steps: this.steps, repoDir: this.repo, ...(sessionEnded ? { sessionEnded } : {}) });
  }

  private stop() {
    this.stopping ??= this.cleanup();
    return this.stopping;
  }

  private async cleanup() {
    clearTimeout(this.timer);
    this.recorder?.close();
    if (this.child) await stopVerificationService(this.child);
    if (!this.root) return;
    const result = await new BoxGit(process.env).run(["worktree", "remove", "--force", join(this.root, "candidate")], this.repo);
    if (result.code !== 0 && this.child) return;
    rmSync(this.root, { recursive: true, force: true });
  }
}
