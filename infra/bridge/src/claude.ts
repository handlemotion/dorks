import { randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFile, spawn } from "node:child_process";
import {
  attachedImages,
  effortLevel,
  MAX_AGENT_COMMANDS,
  modelLabel,
  parseClaudeRateLimitEvent,
  type AgentCommand,
  type AgentModelChoice,
  type EffortLevel,
  type LoadedImage,
  type ProviderUsageSnapshot,
} from "@dorks/shared";
import { AgentBase, AgentProcess, type AgentContext, type AgentProvider } from "./agent";
import { usageSince, usageTotals, type UsageTotals } from "./events";
import { ClaudeTurnUsage, TurnUsageMeter } from "./usage";
import { CHILD_ENV_DENY } from "./config";
import { settingsPath, writeClaudeMcpConfig } from "./hooks";
import type { Log } from "./redact";
import { asIdentity, type Identity } from "./runas";

// An image the owner attached (`dorks-image:<id>` in the message text) and how the web names one: @dorks/shared attachments.ts.
export { ATTACHED, type LoadedImage } from "@dorks/shared";

/**
 * The CLI's user content for a message: plain text when nothing is attached, else the text (each image line becomes "[Image N: name]")
 * followed by the images as base64 blocks, so the model sees them. An image that cannot be loaded stays a text note.
 */
export async function userContent(text: string, load?: (id: string) => Promise<LoadedImage | null>): Promise<string | unknown[]> {
  const a = await attachedImages(text, load);
  if (!a) return text;
  return [{ type: "text", text: a.text }, ...a.images.map((img) => ({ type: "image", source: { type: "base64", media_type: img.mime, data: img.data } }))];
}

/** Where the CLI keeps transcripts: <config dir>/projects/<encoded cwd>/<session>.jsonl */
export function configDirOf(env: NodeJS.ProcessEnv) {
  return env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), ".claude");
}

export function findTranscripts(configDir: string, sessionId: string): string[] {
  const root = join(configDir, "projects");
  if (!existsSync(root)) return [];
  try {
    return readdirSync(root)
      .map((d) => join(root, d, `${sessionId}.jsonl`))
      .filter((f) => existsSync(f));
  } catch {
    return [];
  }
}

/**
 * argv for the headless streaming CLI (verified against the Claude Code docs + a live run of v2.1.293):
 *   -p                              print/headless mode (required by the stream-json flags)
 *   --input-format stream-json      user turns arrive as JSON lines on stdin; stdin stays open between turns
 *   --output-format stream-json     one JSON event per stdout line
 *   --verbose                       required by stream-json output
 *   --include-partial-messages      emit stream_event deltas so text streams token by token
 *   --permission-mode <mode>        see README: bypassPermissions, because nobody can answer a prompt in an unattended box
 *   --settings <file>               the autonomy hooks (hooks.ts); applied above user/project settings, whose hooks still run
 *   --mcp-config <file>             the `dorks` MCP server (mcp.ts): PR subscription tools. Added on top of the repo's own MCP servers, not instead
 *   --model / --effort              the model and effort chosen in the UI (omitted: the CLI's default)
 *   --append-system-prompt          the standing guidance (guidance.ts), its parts joined into one: given the flag more than once,
 *                                   Claude Code keeps only the last, which dropped the dork's identity and the coordinator guidance
 *   --resume <id>                   continue the stored session after a sleep/wake or restart
 * Not used on purpose: --bare (it never reads OAuth, and we authenticate with CLAUDE_CODE_OAUTH_TOKEN), --no-session-persistence
 * (the transcript on disk is what makes resume work).
 */
export function claudeArgs(o: {
  permissionMode: string;
  resumeSessionId: string | null;
  guidance?: string[];
  extraArgs?: string[];
  settingsFile?: string;
  mcpConfigFile?: string;
  model?: string;
  effort?: string;
}): string[] {
  return [
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-mode",
    o.permissionMode,
    ...(o.model ? ["--model", o.model] : []),
    ...(o.effort ? ["--effort", o.effort] : []),
    ...(o.guidance?.length ? ["--append-system-prompt", o.guidance.join("\n\n")] : []),
    ...(o.settingsFile ? ["--settings", o.settingsFile] : []),
    ...(o.mcpConfigFile ? ["--mcp-config", o.mcpConfigFile] : []),
    ...(o.resumeSessionId ? ["--resume", o.resumeSessionId] : []),
    ...(o.extraArgs ?? []),
  ];
}

/**
 * Goes on each message the user types (Agent SDK `SDKUserMessage.priority`, Claude Code 2.1.286+). Without it a message sent mid-turn
 * is read only once the tool calls running finish, however long they take, and one sent while Claude writes its answer waits for that
 * turn and its Stop hook to end (a blocking hook folds it into its continuation, beside the hook's reason). With it, running commands
 * move to the background and Claude reads the message at once; an answer being written is cut short and the message is read next.
 */
const STEER_NOW = { priority: "now", origin: { kind: "human" } } as const;

/** How long a Stop waits for the CLI's receipt (which messages it cancelled) before it counts none. */
const INTERRUPT_RECEIPT_MS = 5_000;

/**
 * How the CLI connects to MCP servers at start-up; the bridge's env or the owner's CLI env can override either. Measured with the
 * owner's servers from Customize, a session's first turn started about 30 s after the CLI did, the time it waited on one server:
 * - the CLI probes each http server with the newer protocol revision (`server/discover`, `subscriptions/listen`) and, when a server
 *   leaves that unanswered, falls back to `initialize` only after a timeout of about 25 s. `legacy` goes straight to `initialize`.
 * - with `--mcp-config` the first turn waits for every server to connect. A cap lets a slow server join the session once it is up
 *   instead of holding the first answer; the `dorks` server (stdio, local) connects in well under it.
 * With both, the first API call went out about 2.5 s after the CLI started.
 */
/** BASH_MAX_OUTPUT_LENGTH for agents the bridge starts (childEnv). */
export const BASH_OUTPUT_CHARS = 12_000;

export const MCP_STARTUP_ENV = { MCP_PROTOCOL_NEGOTIATION: "legacy", CLAUDE_CODE_MCP_STARTUP_WAIT_MS: "5000" };

/** Builds the child's env: the bridge's own env minus its identity, plus the user's CLI secrets and the token. */
/**
 * The model subagents run on when the main one is Opus or Fable: Sonnet, about half the price per token. A subagent searches, reads and
 * summarises (the general-purpose agent follows this variable; Explore and Plan are pinned by subagentArgs, since they ignore it). Null for any other main model: Sonnet would cost more than a Haiku main model, and a named Sonnet one
 * already is it.
 */
export function subagentModel(model: string | undefined): string | null {
  return /^(claude-)?(opus|fable)\b/i.test(model ?? "") ? "sonnet" : null;
}

/**
 * Custom subagents (`--agents`) that pin the models of the two built-ins, which ignore CLAUDE_CODE_SUBAGENT_MODEL: Explore, the
 * read-only search agent, on Haiku (it reads and reports, and costs a fifth of Opus per token); Plan on Sonnet. Anything that edits
 * (the general-purpose agent) follows the env's Sonnet. Not for a Haiku main model. A definition's model beats the env's, and Claude
 * can still pass a model for one call.
 */
export function subagentArgs(model: string | undefined): string[] {
  if (/^(claude-)?haiku\b/i.test(model ?? "")) return [];
  const agents = {
    Explore: {
      description:
        "Fast read-only agent for searching and reading a codebase: finding files and code, and answering questions about how it works. Give it a thoroughness: quick, medium or very thorough. It never edits.",
      prompt:
        "You search and read. Find files with Glob, code with Grep, and read what matters with Read; use Bash only for read-only commands (git log, git diff, ls, cat-like reads). Never create, edit, move or delete anything, and never install or run builds. Report what you found in a short answer: file paths with line numbers, and the facts asked for, nothing else.",
      tools: ["Read", "Grep", "Glob", "Bash"],
      model: "haiku",
    },
    Plan: {
      description: "Software architect agent for designing an implementation plan: returns steps, the critical files and the trade-offs. Read-only.",
      prompt:
        "You plan, read-only. Read the code you need (Read, Grep, Glob, read-only Bash), then return a step-by-step plan: the files to change, in what order, the risks and how to check each step. Never edit anything.",
      tools: ["Read", "Grep", "Glob", "Bash"],
      model: "sonnet",
    },
  };
  return ["--agents", JSON.stringify(agents)];
}

export function childEnv(base: NodeJS.ProcessEnv, cfgEnv: Record<string, string>, log?: Log, id?: Identity | null, model?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...MCP_STARTUP_ENV };
  for (const [k, v] of Object.entries(base)) if (!CHILD_ENV_DENY.some((re) => re.test(k))) env[k] = v;
  for (const [k, v] of Object.entries(cfgEnv)) {
    if (CHILD_ENV_DENY.some((re) => re.test(k))) log?.("ignoring configured env var with a reserved name:", k);
    else env[k] = v;
  }
  if (id) Object.assign(env, { HOME: id.home, USER: id.user, LOGNAME: id.user });
  env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS = "1"; // without it the stream never says the turn is over (session_state_changed idle)
  env.GIT_TERMINAL_PROMPT = "0"; // a credential prompt would hang an unattended box
  env.COREPACK_ENABLE_DOWNLOAD_PROMPT ??= "0"; // Corepack's interactive [Y/n] download prompt hangs unattended shells until the tool timeout
  env.pnpm_config_verify_deps_before_run ??= "false"; // pnpm 12 defaults to running a full install before scripts when lockfile/node_modules drift, which stalls on lazy filesystems
  // The to-do tools (TaskCreate, TaskUpdate, ...): the CLI leaves them out for newer models unless asked; the thread shows them as cards.
  env.CLAUDE_CODE_ENABLE_TODO_TOOLS = "1";
  // A command's output over this many characters is saved to a file and the agent sees its first 2 KB and the path (Claude Code's default
  // is 30000). Every call re-reads what stays in context, so a 24 KB log kept whole costs ~6k tokens on each later call: on the usage
  // bench (20 reads of 24 KB) the task cost 64-74% less (docs/research/usage-limits.md). An owner's own setting wins.
  env.BASH_MAX_OUTPUT_LENGTH ??= String(BASH_OUTPUT_CHARS);
  // Subagents on Sonnet under an Opus or Fable main model. An owner's own setting wins.
  const sub = subagentModel(model);
  if (sub && !env.CLAUDE_CODE_SUBAGENT_MODEL) {
    env.CLAUDE_CODE_SUBAGENT_MODEL = sub;
  }
  return env;
}

/**
 * Whether Claude Code has a login under this env (`claude auth status`, JSON with `loggedIn`): the owner's own login on a local dork
 * (Keychain or the config dir) or a token in the env. Null when the CLI cannot say (too old for `auth status`, or it did not answer).
 */
export function claudeLoggedIn(bin: string, env: NodeJS.ProcessEnv, timeoutMs = 15_000): Promise<boolean | null> {
  return new Promise((resolve) => {
    // It exits non-zero when signed out, with the same JSON on stdout.
    execFile(bin, ["auth", "status"], { env, timeout: timeoutMs, maxBuffer: 64 * 1024 }, (_err, stdout) => {
      try {
        const loggedIn = (JSON.parse(String(stdout)) as { loggedIn?: unknown }).loggedIn;
        resolve(typeof loggedIn === "boolean" ? loggedIn : null);
      } catch {
        resolve(null);
      }
    });
  });
}

/** The task ids of a `background_tasks_changed` line. */
function taskIds(msg: unknown): string[] {
  const tasks = (msg as { tasks?: unknown }).tasks;
  return Array.isArray(tasks) ? tasks.map((t) => (t as { task_id?: unknown })?.task_id).filter((id): id is string => typeof id === "string") : [];
}

/**
 * Claude Code, headless and streaming (`claudeArgs`). It runs the autonomy hooks itself from the bridge's settings file (hooks.ts),
 * reads the user's message sent mid-turn at once (a notification at its next tool call), and writes the transcript the other adapters build (transcript.ts).
 */
export class ClaudeAgent extends AgentBase {
  private sawInit = false;
  private holding: boolean;
  private held: unknown[] = []; // a resumed CLI's output until it proves the session loaded (system/init)
  /** Messages written since the last idle, by the uuid they were written with: resent to a fresh session, or dropped by a Stop. */
  private pending = new Map<string, string>();
  /**
   * The CLI's live background tasks (shell commands, Monitors, agents), by task id: `system/background_tasks_changed` lists them all
   * each time the set changes, so each one replaces it.
   */
  private tasks: string[] = [];
  /** Our control requests that wait for their answer (the interrupt's receipt), by request id. */
  private replies = new Map<string, (response: unknown) => void>();
  private initRequest = randomUUID();
  /** The CLI's running usage totals at the last turn's end (`usageTotals`): each result carries the turn's share as `turn_usage`. */
  private usageMark: UsageTotals | null = null;
  /** The running turn's tokens so far, from the usage on the CLI's stream (usage.ts): sent as it grows, until the result says what it spent. */
  private turnUsage = new ClaudeTurnUsage();
  private meter = new TurnUsageMeter((raw) => {
    if (!this.holding) this.ctx.host.onRaw(raw);
  });
  /** Latest passive subscription usage reported by the unmodified Claude Code CLI (`rate_limit_event`). */
  private providerUsage: ProviderUsageSnapshot | undefined;
  private lastUsageSentAt = 0;
  private lastUsageKey = "";

  constructor(ctx: AgentContext, args: string[]) {
    super(ctx);
    this.sessionId = ctx.resumeSessionId;
    this.holding = !!ctx.resumeSessionId;
    this.proc = new AgentProcess({
      name: "Claude Code",
      bin: ctx.bridge.claudeBin,
      args,
      cwd: ctx.cwd,
      env: ctx.env,
      runAs: ctx.runAs,
      log: ctx.log,
      onLine: (l) => this.line(l),
      onClose: (code) => this.finish(code),
    });
    // The SDK's handshake: the answer lists the models (and efforts) this account can use, which is what the UI offers.
    void this.proc.write({ type: "control_request", request_id: this.initRequest, request: { subtype: "initialize" } }).catch(() => {});
    this.markReady(); // it reads stdin from the start
  }

  private finish(code: number | null) {
    this.meter.end();
    // `claude --resume <unknown id>` prints "No conversation found..." (as an error result and/or on stderr) and exits 1.
    const resumeMissing = !!this.ctx.resumeSessionId && !this.sawInit && /No conversation found/i.test((this.proc?.stderrTail ?? "") + JSON.stringify(this.held));
    if (resumeMissing) this.held = [];
    else this.releaseHeld();
    for (const reply of this.replies.values()) reply(null);
    this.exit({ code, resumeMissing, pending: [...this.pending.values()] });
  }

  private line(l: string) {
    let msg: unknown;
    try {
      msg = JSON.parse(l);
    } catch {
      return; // not ours to log: a non-JSON stdout line is arbitrary CLI output
    }
    const m = msg as { type?: string; subtype?: string; state?: string; session_id?: string; request_id?: string; request?: { subtype?: string } };
    if (typeof m.session_id === "string" && m.type !== "control_response") this.sessionId = m.session_id;
    if (m.type === "system" && m.subtype === "session_state_changed") {
      this.idle = m.state === "idle";
      if (this.idle) {
        if (this.sawInit) this.pending.clear();
        this.wakeIdle();
      }
    }
    if (m.type === "system" && m.subtype === "background_tasks_changed") this.tasks = taskIds(msg);
    if (m.type === "result") {
      this.meter.end();
      this.turnUsage.reset();
      const now = usageTotals((msg as { modelUsage?: unknown }).modelUsage);
      if (now) {
        (msg as { turn_usage?: UsageTotals }).turn_usage = usageSince(now, this.usageMark);
        this.usageMark = now;
      }
    }
    if (m.type === "control_request") return this.answerControlRequest(m);
    if (m.type === "control_response") return this.onControlResponse(msg); // receipts for our own requests
    if (m.type === "rate_limit_event") this.noteRateLimit(msg);
    if (m.type === "system" && m.subtype === "init") {
      this.sawInit = true;
      this.releaseHeld();
    } else if (this.holding && this.held.length < 200) {
      this.held.push(msg);
      return;
    } else this.releaseHeld(); // far more output than a failed start would produce: stop holding, keep order
    this.ctx.host.onRaw(msg);
    if (this.turnUsage.note(msg)) this.meter.set(this.turnUsage.total());
  }

  private onControlResponse(msg: unknown) {
    const r = (msg as { response?: { request_id?: string; subtype?: string; response?: { models?: unknown; commands?: unknown } } }).response;
    const reply = r?.request_id ? this.replies.get(r.request_id) : undefined;
    if (reply) return reply(r?.subtype === "success" ? r.response : null);
    if (r?.request_id !== this.initRequest || r.subtype !== "success") return;
    const effort = effortLevel.safeParse(this.ctx.configure.effort);
    this.ctx.host.control({ t: "agent_models", models: modelChoices(r.response?.models), effort: effort.success ? effort.data : null });
    this.ctx.host.control({ t: "agent_commands", commands: agentCommands(r.response?.commands) });
  }

  /** Passively captures Claude Code's native `rate_limit_event` stream lines and reports live quota to the backend. */
  private noteRateLimit(msg: unknown) {
    const next = parseClaudeRateLimitEvent(msg, this.providerUsage);
    if (!next) return;
    this.providerUsage = next;
    const key = JSON.stringify([next.session, next.weekly, next.extra]);
    const now = Date.now();
    if (key === this.lastUsageKey && now - this.lastUsageSentAt < 60_000) return;
    if (now - this.lastUsageSentAt < 10_000 && key === this.lastUsageKey) return;
    this.lastUsageKey = key;
    this.lastUsageSentAt = now;
    this.ctx.host.control({ t: "provider_usage", provider: "claude", snapshot: next });
  }

  private releaseHeld() {
    this.holding = false;
    for (const h of this.held.splice(0)) this.ctx.host.onRaw(h);
  }

  /**
   * The CLI asks its host (us) to decide permission prompts, hooks, MCP and elicitation. Nobody is here to answer: deny, so the turn
   * continues instead of hanging forever. Under bypassPermissions only the few always-prompt safety checks reach this path.
   */
  private answerControlRequest(m: { request_id?: string; request?: { subtype?: string } }) {
    const id = m.request_id;
    if (!id) return;
    const reply =
      m.request?.subtype === "can_use_tool"
        ? { subtype: "success", request_id: id, response: { behavior: "deny", message: "This is an unattended sandbox: nobody can approve this action. Choose a different approach." } }
        : { subtype: "error", request_id: id, error: "not supported by the unattended bridge" };
    void this.proc!.write({ type: "control_response", response: reply }).catch(() => {});
  }

  /** Resolves once the line is flushed to the CLI's stdin. */
  async sendUserMessage(text: string, opts?: { fromUser?: boolean }) {
    const content = await userContent(text, (id) => this.ctx.backend.getImage(id));
    // A uuid lets the interrupt's receipt name a message the CLI still holds (a notification sent while a tool ran is read only after it).
    const uuid = randomUUID();
    await this.proc!.write({ type: "user", uuid, message: { role: "user", content }, parent_tool_use_id: null, ...(opts?.fromUser ? STEER_NOW : {}) });
    this.idle = false;
    this.pending.set(uuid, text);
  }

  /**
   * The documented way to stop the current turn in streaming-input mode: a control_request, not a signal (SIGTERM would end the session).
   * Without `cancel_queued` the CLI answers a message it had not read yet with a new turn right after the Stop; with it, the receipt
   * lists those messages under `cancelled` and they are returned unread.
   * The interrupt ends the turn but not what runs in the background: a command started with `run_in_background`, or one the user's
   * steer moved there (STEER_NOW). When one finished, the CLI started a turn of its own to report it, minutes after the Stop. So
   * the Stop ends each of them too (`stop_task`); the CLI reports a stopped task to the next turn and starts none for it.
   */
  async interrupt(): Promise<string[]> {
    const id = randomUUID();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const receipt = new Promise<unknown>((resolve) => {
      this.replies.set(id, resolve);
      timer = setTimeout(() => resolve(null), INTERRUPT_RECEIPT_MS);
    });
    try {
      await this.proc!.write({ type: "control_request", request_id: id, request: { subtype: "interrupt", cancel_queued: true } });
      for (const task_id of this.tasks) void this.proc!.write({ type: "control_request", request_id: randomUUID(), request: { subtype: "stop_task", task_id } }).catch(() => {});
      const cancelled = (await receipt) as { cancelled?: unknown } | null;
      const unread: string[] = [];
      for (const uuid of Array.isArray(cancelled?.cancelled) ? cancelled.cancelled : []) {
        const text = typeof uuid === "string" ? this.pending.get(uuid) : undefined;
        if (text === undefined) continue;
        this.pending.delete(uuid as string);
        unread.push(text);
      }
      return unread;
    } finally {
      clearTimeout(timer);
      this.replies.delete(id);
    }
  }

  oneShot(prompt: string, timeoutMs?: number): Promise<string | null> {
    const { env, runAs, bridge } = this.ctx;
    return claudeOneShot({ bin: bridge.claudeBin, env, cwd: runAs?.home ?? env.HOME ?? bridge.stateDir, runAs, prompt, timeoutMs });
  }
}

/**
 * One headless Claude turn on Haiku: no tools, no settings, MCP servers or hooks from the box (only the env's OAuth token), and
 * no transcript on disk. Resolves to the raw reply, or rejects on a non-zero exit or the timeout.
 */
export function claudeOneShot(o: { bin: string; env: NodeJS.ProcessEnv; cwd: string; runAs: Identity | null; prompt: string; timeoutMs?: number }): Promise<string> {
  const args = ["-p", "--model", "haiku", "--tools", "", "--setting-sources", "", "--strict-mcp-config", "--no-session-persistence", "--output-format", "text"];
  const [bin, argv] = asIdentity(o.runAs, o.bin, args);
  return new Promise((resolve, reject) => {
    const child = spawn(bin, argv, { cwd: o.cwd, env: o.env, stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), o.timeoutMs ?? 45_000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      out = (out + d).slice(0, 4096);
    });
    child.stdin.on("error", () => {});
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`claude exited ${code}`));
    });
    child.stdin.end(o.prompt);
  });
}

export const claude: AgentProvider = {
  capabilities: { images: true, steering: true, verifyGate: true },
  create(ctx) {
    const { bridge, configure: cfg } = ctx;
    if (ctx.sideChat) {
      const settings = { disableAllHooks: true, ...(cfg.codeMode ? { env: { CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: "1" } } : {}) };
      return new ClaudeAgent(
        ctx,
        claudeArgs({
          permissionMode: "default",
          resumeSessionId: ctx.resumeSessionId,
          guidance: ctx.guidance,
          model: cfg.model,
          effort: cfg.effort,
          extraArgs: ["--tools", "", "--setting-sources", "", "--strict-mcp-config", "--settings", JSON.stringify(settings), ...(ctx.sideChat.fork ? ["--fork-session"] : [])],
        }),
      );
    }
    return new ClaudeAgent(
      ctx,
      claudeArgs({
        permissionMode: bridge.permissionMode,
        resumeSessionId: ctx.resumeSessionId,
        guidance: ctx.guidance,
        model: cfg.model,
        effort: cfg.effort,
        settingsFile: settingsPath(bridge.stateDir, { fast: cfg.fast, codeMode: cfg.codeMode }),
        mcpConfigFile: writeClaudeMcpConfig(bridge.stateDir, ctx.self, ctx.sock, ctx.userMcp),
        // A local dork's skills folder: Claude loads an added directory's `.claude/skills` (config.ts, `skillsRoot`).
        extraArgs: [...(bridge.skillsRoot ? ["--add-dir", bridge.skillsRoot] : []), ...subagentArgs(cfg.model), ...bridge.claudeExtraArgs],
      }),
    );
  },
  transcripts: (env, sessionId) => findTranscripts(configDirOf(env), sessionId),
};

const MODEL_VALUE = /^[a-zA-Z0-9._:[\]-]{1,64}$/;

/** The CLI's `initialize` model list (`{value, displayName, description, resolvedModel, supportedEffortLevels, supportsFastMode}`) in the wire shape. */
export function modelChoices(raw: unknown): AgentModelChoice[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentModelChoice[] = [];
  for (const m of raw.slice(0, 100)) {
    const o = (m && typeof m === "object" ? m : {}) as Record<string, unknown>;
    if (typeof o.value !== "string" || !MODEL_VALUE.test(o.value)) continue;
    const resolved = typeof o.resolvedModel === "string" && MODEL_VALUE.test(o.resolvedModel) ? o.resolvedModel : undefined;
    const shown = typeof o.displayName === "string" && o.displayName ? o.displayName.slice(0, 80) : o.value;
    const name = modelLabel({ model: o.value, name: shown, resolved });
    const efforts = Array.isArray(o.supportedEffortLevels) ? o.supportedEffortLevels.filter((e): e is EffortLevel => effortLevel.safeParse(e).success) : [];
    out.push({
      model: o.value,
      name,
      ...(typeof o.description === "string" && o.description ? { description: o.description.slice(0, 200) } : {}),
      ...(resolved ? { resolved } : {}),
      efforts,
      ...(o.supportsFastMode === true ? { fast: true } : {}),
    });
  }
  return out;
}

const COMMAND_NAME = /^[\w.:-]{1,80}$/;

/** The CLI's `initialize` command list (`{name, description, argumentHint}`, skills included) in the wire shape; internal ones (`__…`) left out. */
export function agentCommands(raw: unknown): AgentCommand[] {
  if (!Array.isArray(raw)) return [];
  const out: AgentCommand[] = [];
  const seen = new Set<string>();
  for (const c of raw) {
    const o = (c && typeof c === "object" ? c : {}) as Record<string, unknown>;
    if (typeof o.name !== "string" || !COMMAND_NAME.test(o.name) || o.name.startsWith("__") || seen.has(o.name)) continue;
    seen.add(o.name);
    out.push({
      name: o.name,
      ...(typeof o.description === "string" && o.description.trim() ? { description: o.description.trim().slice(0, 300) } : {}),
      ...(typeof o.argumentHint === "string" && o.argumentHint.trim() ? { argumentHint: o.argumentHint.trim().slice(0, 200) } : {}),
    });
    if (out.length >= MAX_AGENT_COMMANDS) break;
  }
  return out;
}
