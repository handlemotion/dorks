import type { CodexAuth } from "./codex";
import type { AgentModelChoice, FromBridge, ToBridge } from "@dorks/shared";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { Config } from "./config";
import type { LoadedImage } from "./claude";
import { errTag, type Log, type Redactor } from "./redact";
import { asIdentity, type Identity } from "./runas";

// The contract between the bridge and an agent CLI (Claude Code, Codex, OpenCode, Antigravity). Each provider module exports an
// `AgentProvider`: what the agent can do and how to start it from configure. The bridge drives every agent through `AgentAdapter`.

export type Provider = NonNullable<Extract<ToBridge, { t: "configure" }>["provider"]>;
type Configure = Extract<ToBridge, { t: "configure" }>;

/** What an agent can do, which decides how the bridge treats it. */
export interface AgentCapabilities {
  /** Attached images reach the model as images; otherwise each becomes a note in the text. */
  images: boolean;
  /** A message sent mid-turn reaches the running turn; otherwise it waits for the turn to end. */
  steering: boolean;
  /**
   * The verify gate (docs/services.md, "Live verification") judges its turns with a small model beside it. Only for the providers run
   * for real (Claude, Codex): turning it on for another means picking its judge model.
   */
  verifyGate: boolean;
}

export interface ExitInfo {
  code: number | null;
  /** The signal that ended the process (`SIGKILL` from the kernel's OOM killer, say), or null when it exited by itself. */
  signal: string | null;
  stderrTail: string;
  /** Started on a saved session, died before it loaded, and the CLI said it has no such session. Nothing was forwarded for this run. */
  resumeMissing: boolean;
  /** Messages written to the agent that it never got to answer (for a resend on a fresh session). */
  pending: string[];
}

export type ControlFrame = Exclude<FromBridge, { t: "event" }>;

/** What the bridge gives an agent: where its transcript goes and the autonomy hooks it runs itself (docs/autonomy.md). */
export interface AgentHost {
  onRaw(raw: unknown): void;
  /** Not called when the exit was asked for with `stop`. */
  onExit(info: ExitInfo): void;
  /** The agent takes messages. */
  onReady(): void;
  /** The agent could not run a turn (sign-in, a provider key, a used-up plan): shown in the thread. */
  onIssue(message: string): void;
  /** What the agent reports about itself: its models and commands. */
  control(frame: ControlFrame): void;
  /** The done gate (hook.stop): a reason to keep going, sent as the next turn, or null. */
  turnFinished(sessionId: string, turn: { stop_hook_active: boolean; last_assistant_message: string }): Promise<string | null>;
  /** A finished shell command (hook.postToolUse and the push guard). */
  onShell(command: string, output: string, cwd?: string): void;
  /** The autonomy briefing (hook.sessionStart). */
  sessionContext(): Promise<string | null>;
}

/** Everything an agent starts from. */
export interface AgentContext {
  cwd: string;
  env: NodeJS.ProcessEnv;
  resumeSessionId: string | null;
  /** A discussion branch uses the provider’s history without the parent chat’s hooks or write tools. */
  sideChat?: { fork: boolean };
  runAs: Identity | null;
  redactor: Redactor;
  log: Log;
  host: AgentHost;
  /** The configure the agent runs with: its model fields (`model`, `effort`, `fast`, `codeMode`, `codexModel`, `codexAuth`). */
  configure: Configure;
  bridge: Pick<Config, "stateDir" | "local" | "skillsRoot" | "claudeBin" | "claudeExtraArgs" | "permissionMode">;
  /** [node, cli.mjs]: the `dorks` MCP server is this binary under its CLI role, finding the bridge at `sock`. */
  self: [string, string];
  sock: string;
  /** The owner's MCP servers in Claude Code's config form (hooks.ts `userMcpServers`): each other agent translates them. */
  userMcp: Record<string, unknown>;
  /** Where the owner's skills are synced (the Claude config dir's `skills`): every agent loads the same ones. */
  skillsDir: string;
  /** The standing instructions, one part each (guidance.ts `standingGuidance`). */
  guidance: string[];
  backend: { getImage(id: string): Promise<LoadedImage | null>; codexToken(): Promise<CodexAuth> };
}

export interface AgentProvider {
  capabilities: AgentCapabilities;
  create(ctx: AgentContext): AgentAdapter;
  /** Reads the CLI from a new box's lazily restored disk while the repository is fetched, so its start does not wait. Never throws. */
  preload?: (env: NodeJS.ProcessEnv, runAs: Identity | null) => void;
  /** The session's transcript files where the CLI keeps them on this box: resumed only when there, fsynced before a pause. */
  transcripts?: (env: NodeJS.ProcessEnv, sessionId: string) => string[];
}

export interface AgentAdapter {
  readonly alive: boolean;
  /** Between turns: false from the moment a message is written until its turn (and any turn the done gate adds) ends. */
  readonly idle: boolean;
  /** Takes messages (some agents open their session after the process starts). */
  readonly ready: boolean;
  readonly sessionId: string | null;
  /**
   * Resolves once the agent has the message. `fromUser`: the user typed it, so it steers a running turn at once (Claude reads it
   * in that turn now); anything else (a PR notification, a gate's reason) a running turn reads at its next step.
   */
  sendUserMessage(text: string, opts?: { fromUser?: boolean }): Promise<void>;
  /**
   * Stops the running turn. Messages the agent has not read yet would start a turn of their own right after it: they are dropped
   * instead and their texts returned, for the bridge to send with the next message.
   */
  interrupt(): Promise<string[]>;
  /** Resolves when the agent is between turns, or after `ms`. Returns whether it is idle. */
  waitIdle(ms: number): Promise<boolean>;
  /** Ends the agent; does not report an exit. */
  stop(graceMs?: number): Promise<void>;
  /** One answer from a small model beside the agent, never in its session (the title, the verify judge). Null when none came in time. */
  oneShot(prompt: string, timeoutMs?: number): Promise<string | null>;
}

/** The models an agent lists, as `agent_models` (no efforts: the agent has no effort ladder). */
export const plainModels = (models: { model: string; name: string }[]): ControlFrame => ({ t: "agent_models", models: models.map((m): AgentModelChoice => ({ ...m, efforts: [] })), effort: null });

const STDERR_TAIL = 2048;

/**
 * One agent CLI process: spawned as the agent's user, its stdout read line by line (or raw), a tail of its stderr kept for the exit
 * report (scrubbed then, never logged: it can echo env or tokens), JSON lines written to its stdin.
 */
export class AgentProcess {
  readonly child: ChildProcessWithoutNullStreams;
  private stderr = "";
  private buf = "";
  private closed = false;
  /** The signal the process ended on, once it has. */
  exitSignal: string | null = null;

  constructor(
    private o: {
      name: string;
      bin: string;
      args: string[];
      cwd: string;
      env: NodeJS.ProcessEnv;
      runAs: Identity | null;
      log: Log;
      onLine?: (line: string) => void;
      onStdout?: (chunk: string) => void;
      onClose: (code: number | null) => void;
    },
  ) {
    const [bin, args] = asIdentity(o.runAs, o.bin, o.args);
    this.child = spawn(bin, args, { cwd: o.cwd, env: o.env, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (d: string) => this.read(d));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (d: string) => {
      this.stderr = (this.stderr + d).slice(-STDERR_TAIL);
    });
    this.child.stdin.on("error", () => {}); // EPIPE after death is reported through 'close'
    this.child.on("error", (e) => {
      this.stderr = `spawn failed (${errTag(e)})`;
      this.close(null);
    });
    this.child.on("close", (code, signal) => {
      this.exitSignal = signal;
      this.close(code);
    });
  }

  get stderrTail() {
    return this.stderr;
  }

  get running() {
    return !this.closed;
  }

  write(value: unknown): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.closed || !this.child.stdin.writable) return reject(new Error(`${this.o.name} is not running`));
      this.child.stdin.write(`${JSON.stringify(value)}\n`, (e) => (e ? reject(e) : resolve()));
    });
  }

  kill(signal?: NodeJS.Signals) {
    this.child.kill(signal);
  }

  /**
   * Ends the process: by closing its stdin (the CLI finishes and exits), then SIGTERM after `graceMs` and SIGKILL after twice that;
   * or, for a server that does not read stdin, SIGTERM at once and SIGKILL after `graceMs`.
   */
  async stop(graceMs: number, endsWithStdin = true) {
    if (this.closed) return;
    const done = new Promise<void>((r) => this.child.once("close", () => r()));
    const timers = endsWithStdin
      ? (this.child.stdin.end(), [setTimeout(() => this.kill("SIGTERM"), graceMs), setTimeout(() => this.kill("SIGKILL"), graceMs * 2)])
      : (this.kill("SIGTERM"), [setTimeout(() => this.kill("SIGKILL"), graceMs)]);
    await done;
    timers.forEach(clearTimeout);
  }

  private read(chunk: string) {
    if (this.o.onStdout) return this.o.onStdout(chunk);
    this.buf += chunk;
    let nl: number;
    while ((nl = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + 1);
      this.line(line);
    }
  }

  private line(line: string) {
    if (!line.trim()) return;
    try {
      this.o.onLine?.(line);
    } catch (e) {
      this.o.log(`${this.o.name}: could not handle a line of its output:`, errTag(e));
    }
  }

  private close(code: number | null) {
    if (this.closed) return;
    this.closed = true;
    this.line(this.buf);
    this.buf = "";
    this.o.onClose(code);
  }
}

/** What every adapter shares: its process, the idle state and its waiters, readiness and the exit report. */
export abstract class AgentBase implements AgentAdapter {
  sessionId: string | null = null;
  idle = true;
  ready = false;
  protected proc: AgentProcess | undefined;
  protected exited = false;
  protected stopping = false;
  /** False for a server that does not read stdin: `stop` signals it at once. */
  protected endsWithStdin = true;
  private idleWaiters: (() => void)[] = [];

  constructor(protected ctx: AgentContext) {}

  get alive() {
    return !this.exited && !this.stopping;
  }

  abstract sendUserMessage(text: string, opts?: { fromUser?: boolean }): Promise<void>;
  abstract interrupt(): Promise<string[]>;
  abstract oneShot(prompt: string, timeoutMs?: number): Promise<string | null>;

  waitIdle(ms: number): Promise<boolean> {
    if (this.idle || this.exited) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(this.idle), ms);
      this.idleWaiters.push(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  async stop(graceMs = 5000) {
    if (this.exited) return;
    this.stopping = true;
    await this.proc?.stop(graceMs, this.endsWithStdin);
    this.exited = true;
  }

  /** The agent is between turns. */
  protected settle() {
    this.idle = true;
    this.wakeIdle();
  }

  protected wakeIdle() {
    for (const wake of this.idleWaiters.splice(0)) wake();
  }

  /** Takes messages from now on; the bridge hears it once this constructor's caller has the agent. */
  protected markReady() {
    this.ready = true;
    queueMicrotask(() => this.alive && this.ctx.host.onReady());
  }

  /** The process ended: reported unless it was asked to. */
  protected exit(info: Omit<ExitInfo, "stderrTail" | "resumeMissing" | "signal"> & Partial<ExitInfo>) {
    if (this.exited) return;
    this.exited = true;
    this.wakeIdle();
    if (!this.stopping) this.ctx.host.onExit({ resumeMissing: false, signal: this.proc?.exitSignal ?? null, stderrTail: this.ctx.redactor.scrub(this.proc?.stderrTail ?? ""), ...info });
  }
}
