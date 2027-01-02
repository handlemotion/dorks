import { agentCommand, MAX_AGENT_COMMANDS, parseAgyUsageJson } from "@dorks/shared";
import { execFile, execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { accessSync, chmodSync, chownSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { AcpConnection, AcpError } from "./acp";
import { plainModels, type AgentCapabilities, type AgentContext, type AgentProvider } from "./agent";
import { userContent } from "./claude";
import { shellQuote } from "./credentials";
import { HOOK_EVENTS, hookCommand } from "./hook-cli";
import { obj, parseLine, str as text, type Json } from "./json";
import { errTag, type Log } from "./redact";
import { asIdentity, type Identity } from "./runas";
import { repoSkillDirs } from "./skills";
import { tool, type Tool, type ToolCall } from "./transcript";
import { systemReminder, TurnRunner } from "./turn-runner";
import { acpUsage, addUsage, type TurnTotals } from "./usage";

/** A model slug as `agy models` lists it (`gemini-4-neon-high`, `gemini-3.8-flash-medium`). */
const SLUG = /^[a-zA-Z0-9._:-]{1,64}$/;
/** The secrets that sign agy in (docs/env.md): the person's own Google sign-in (agy's token file), or a Gemini API key. */
export const ANTIGRAVITY_TOKEN_VAR = "ANTIGRAVITY_OAUTH_TOKEN";
const AUTH_FAILURE = /authentication required|not (signed|logged) in|sign[- ]in|unauthenticated|\b401\b|login/i;

/** `${NAME}` references (Claude Code's config form) resolved from the agent's env: agy's mcp_config.json has no interpolation. */
const resolveRefs = (v: string, env: NodeJS.ProcessEnv) => v.replace(/\$\{([A-Z0-9_]+)\}/g, (_m, name: string) => env[name] ?? "");
const mapValues = (v: unknown, env: NodeJS.ProcessEnv) => Object.fromEntries(Object.entries(obj(v)).map(([k, x]) => [k, resolveRefs(text(x), env)]));

/** agy's `mcp_config.json` servers: the dorks server plus the owner's (remote servers use `serverUrl`, stdio ones `command`/`args`/`env`). */
export function antigravityMcpServers(o: { self: [string, string]; sock: string; userMcp: Record<string, unknown> }, env: NodeJS.ProcessEnv): Json {
  const servers: Json = {};
  for (const [name, raw] of Object.entries(o.userMcp)) {
    const s = obj(raw);
    if (s.type === "http") servers[name] = { serverUrl: resolveRefs(text(s.url), env), headers: mapValues(s.headers, env) };
    else if (s.type === "stdio") servers[name] = { command: text(s.command), args: Array.isArray(s.args) ? s.args.map(text) : [], env: mapValues(s.env, env) };
  }
  servers.dorks = { command: o.self[0], args: [o.self[1], "dorks", "mcp"], env: { DORKS_SOCK: o.sock } };
  return servers;
}

/** The bridge's entry in agy's `hooks.json` (antigravity.google/docs/cli/hooks): `dorks hook guard` before each shell command. */
export function antigravityHooks(o: { self: [string, string]; sock: string; stateDir?: string }): Json {
  const command = `DORKS_SOCK=${shellQuote(o.sock)} ${hookCommand(o.self, "guard", o.stateDir, "antigravity")}`;
  return { PreToolUse: [{ matcher: "run_command", hooks: [{ type: "command", command, timeout: HOOK_EVENTS.guard.timeoutS }] }] };
}

/** Merges repo-local skill folders into agy's `skills.json` without dropping entries the owner already configured. */
export function antigravitySkillsJson(existing: Json, paths: readonly string[]): Json {
  const current = Array.isArray(existing.entries) ? existing.entries : [];
  const seen = new Set(current.map((e) => text(obj(e).path)).filter(Boolean));
  const added = paths.filter((p) => p && !seen.has(p)).map((path) => ({ path }));
  return { ...existing, entries: [...current, ...added] };
}

/**
 * argv for agy's Agent Client Protocol server (`agy acp`, antigravity.google/docs/cli/acp): the unmodified CLI behind JSON-RPC on
 * stdio, the way an editor runs it. Nobody can answer a permission prompt in an unattended box (the Claude equivalent is
 * bypassPermissions), so tools run without one, as agy's own flag allows.
 */
export const ANTIGRAVITY_ACP_ARGS = ["acp", "--dangerously-skip-permissions"];

/**
 * The slug for side turns (the title, the condensed answer): the lightest Gemini on offer at its lowest thinking level, so they do
 * not spend the dork's own model's quota (docs/research/usage-limits.md). agy names the light model Hydrogen (older lists: Flash).
 * Null when the list has none: the side turn then runs on the dork's own model.
 */
export function lightAgyModel(slugs: readonly string[]): string | null {
  const light = slugs.filter((s) => /hydrogen/i.test(s));
  const pool = light.length ? light : slugs.filter((s) => /(?:^|[-.])(?:flash|lite|mini|nano)(?:[-.]|$)/i.test(s)); // not the "mini" in "gemini";
  const rank = (s: string) => {
    const level = /-(minimal|low|medium|high|extra|xhigh|max)$/i.exec(s)?.[1]?.toLowerCase();
    return level ? ["minimal", "low", "medium", "high", "extra", "xhigh", "max"].indexOf(level) : 2; // no suffix: agy's default (medium)
  };
  return [...pool].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** `agy models`: `<slug>\t<label>` per line when piped (1.5.14), `<slug>   <label>` in a terminal. */
export function parseModels(out: string): { model: string; name: string }[] {
  const models: { model: string; name: string }[] = [];
  for (const line of out.split("\n")) {
    const m = /^\s*(\S+)(?:\t+|\s{2,})(\S.*?)\s*$/.exec(line);
    if (m && SLUG.test(m[1]!) && !models.some((x) => x.model === m[1])) models.push({ model: m[1]!, name: m[2]!.slice(0, 80) });
  }
  return models.slice(0, 100);
}

/** agy's parameters that say what a call is about, most telling first (a command, a file, a search). */
const SUMMARY_KEYS = [
  "CommandLine",
  "TargetFile",
  "AbsolutePath",
  "Path",
  "File",
  "DirectoryPath",
  "SearchPath",
  "SearchDirectory",
  "Query",
  "query",
  "Pattern",
  "Url",
  "Uri",
  "Prompt",
  "Description",
  "Message",
];

/** A short line for a tool call in the transcript, from agy's tool parameters: a known field, else its first short one-line string. */
function toolSummary(params: Json): string {
  for (const k of SUMMARY_KEYS) {
    const v = params[k];
    if (typeof v === "string" && v.trim()) return v;
  }
  for (const v of Object.values(params)) if (typeof v === "string" && v.trim() && v.length <= 300 && !v.includes("\n")) return v;
  return "";
}

/** agy's tools (as `agy` names them and their parameters) in Claude Code's vocabulary. */
const TOOLS: Record<string, (p: Json) => Tool | null> = {
  run_command: (p) => tool.shell(text(p.CommandLine)),
  view_file: (p) => tool.read(text(p.AbsolutePath)),
  write_to_file: (p) => (typeof p.CodeContent === "string" ? tool.write(text(p.TargetFile), p.CodeContent) : null),
  grep_search: (p) => tool.grep(text(p.Query), text(p.SearchPath) || undefined),
  find_by_name: (p) => tool.glob(text(p.Pattern), text(p.SearchDirectory) || undefined),
  search_web: (p) => tool.webSearch(text(p.query) || text(p.Query)),
  read_url_content: (p) => tool.webFetch(text(p.Url)),
  invoke_subagent: (p) => tool.agent(toolSummary(p)),
};

/** An agy tool call in Claude Code's vocabulary; a tool with no counterpart keeps its name and a summary of its parameters. */
export function antigravityToolCall(id: string, name: string, params: Json): ToolCall {
  const mapped = Object.hasOwn(TOOLS, name) ? TOOLS[name]!(params) : null;
  return { id, ...(mapped ?? tool.other(name, toolSummary(params))) };
}

const CAPABILITIES: AgentCapabilities = { images: true, steering: true, verifyGate: false };
const EFFORT_SUFFIX = /^(.+)-(minimal|low|medium|high|xhigh|max)$/;
/** agy reports a failed model call (a bad key, a used-up plan) as answer text and still ends the turn with `end_turn`. */
const EXECUTOR_ERROR = /⚠ agent executor error:\s*(.*)/;
const BAD_KEY = /API key not valid|API_KEY_INVALID|UNAUTHENTICATED|PERMISSION_DENIED/i;
const array = (value: unknown) => (Array.isArray(value) ? value.map(obj) : []);
const textBlock = (t: string) => ({ type: "text", text: t });
/** agy ends a cancelled turn with a `cancelled` reply; one that never comes still frees the session after this. */
const CANCEL_SETTLE_MS = 15_000;
/** agy's first answer on a new box waits until its binary is downloaded (40 s and more), which must not read as a failed start. */
const COLD_START_MS = 120_000;

/** A config option's values, flattened from ACP's groups (`{group, options: [...]}`). */
const optionValues = (option: Json | undefined) =>
  array(option?.options)
    .flatMap((o) => (Array.isArray(o.options) ? array(o.options) : [o]))
    .map((o) => ({ value: text(o.value), name: text(o.name) }));

/**
 * The Antigravity CLI (`agy`, Google's Gemini agent) over its Agent Client Protocol server (`agy acp`): one session per dork, which
 * agy keeps on disk (`~/.gemini/antigravity-cli`), so a restart resumes it. Turns are `session/prompt`, a message sent mid-turn
 * steers the running turn (a second prompt, as agy documents), an interrupt is `session/cancel`.
 */
export class AntigravityAgent extends TurnRunner {
  private connection?: AcpConnection;
  private home: string;
  /** The agy binary in use: `agy` from PATH, or the one installed into this box (ensureAgy). */
  private bin = "agy";
  /** The account's model slugs (with their effort, `gemini-4-neon-high`), for naming the pair the session options report. */
  private slugs: string[] = [];
  private sent = false;
  private prompts = 0;
  private turnNumber = 0;
  private interrupted = false;
  private result: { reason: string; error?: unknown } | null = null;
  /** What the turn's prompts that have ended spent (each reply's `usage`, when agy sends one). */
  private promptUsage: TurnTotals | null = null;
  /** Whether the turn ran any tool/plan, reacted via message_react, emitted text after the last tool, or already nudged an empty stop. */
  private sawTool = false;
  private reacted = false;
  private hasFinalText = false;
  private emptyNudged = false;
  /** Streamed answer text until a tool call or the turn's end shows it as one assistant message. */
  private message: { id: string; text: string } | null = null;
  private tools = new Map<string, Json>();
  /** Throttles `agy usage --json` probes (zero-token official CLI command) to keep subscription usage near-live. */
  private lastUsageProbeAt = 0;
  private usageProbeInFlight = false;

  constructor(ctx: AgentContext) {
    super(ctx, "Antigravity", CAPABILITIES);
    this.sessionId = ctx.resumeSessionId;
    this.briefed = !!ctx.resumeSessionId; // a resumed conversation had its briefing on its first turn
    this.home = ctx.env.HOME || homedir();
    try {
      this.prepareHome();
    } catch (e) {
      ctx.log("antigravity: could not prepare its config:", errTag(e));
    }
    void this.open().catch((e: unknown) => {
      if (!this.alive) return;
      ctx.log("antigravity: could not open its ACP session:", errTag(e));
      if (e instanceof Error && AUTH_FAILURE.test(e.message)) this.authIssue();
      this.exit({ code: null, pending: this.pending() });
      void this.connection?.process.stop(1_000);
    });
  }

  private get local() {
    return this.ctx.bridge.local;
  }

  /** A cloud session signed in with a Gemini API key rather than a person's Google sign-in. */
  private get usesApiKey() {
    return !this.local && !this.ctx.env[ANTIGRAVITY_TOKEN_VAR]?.trim() && !!this.ctx.env.GEMINI_API_KEY;
  }

  /** agy (installed first when the image lacks it), its ACP server, the session (resumed when it can be), then the model list. */
  private async open() {
    try {
      this.bin = await ensureAgy(this.ctx.env, this.ctx.log);
    } catch (e) {
      this.ctx.log("antigravity: could not install the Antigravity CLI:", errTag(e));
      this.ctx.host.onIssue(
        this.local
          ? "Antigravity CLI (`agy`) is not installed on this computer and could not be downloaded. Install it (`curl -fsSL https://antigravity.google/cli/install.sh | bash`), then send a message to retry."
          : "This sandbox has no Antigravity CLI and it could not be installed. Rebuild this machine's build (Builds), or start the worker on the base machine.",
      );
      return this.exit({ code: null, stderrTail: `agy is not installed (${errTag(e)})`, pending: this.pending() });
    }
    if (!this.alive) return;
    const connection = new AcpConnection(
      this.ctx,
      this.bin,
      ANTIGRAVITY_ACP_ARGS,
      this.childEnv(),
      (params) => this.update(params),
      (code) => this.closed(connection, code),
      { name: "Antigravity", permissions: "allow" },
    );
    this.connection = connection;
    this.proc = connection.process;
    const init = await connection.initialize(COLD_START_MS);
    if (init.protocolVersion !== 1) throw new Error("Antigravity did not negotiate ACP v1");
    const caps = obj(init.agentCapabilities);
    const session = await this.withSignIn(() => this.openSession(connection, obj(caps.sessionCapabilities), caps.loadSession === true));
    if (!this.alive) return;
    // The account's models, as the session lists them (`agy models`' slugs), else from `agy models` beside it. Best effort.
    const listed = array(obj(session.models).availableModels).map((m) => ({ model: text(m.modelId), name: text(m.name).slice(0, 80) || text(m.modelId) }));
    if (listed.length) this.showModels(listed);
    else void this.listModels();
    const model = await this.chooseModel(connection, session).catch((e: unknown) => {
      this.ctx.log("antigravity: could not choose the model:", errTag(e));
      return undefined;
    });
    this.out.init(this.sessionId, model);
    this.markReady();
    void this.refreshUsage(true);
    void this.pump();
  }

  /**
   * A request that needs agy signed in. Without the subscription's token file but with a Gemini API key, agy is asked to use the key
   * (its `gemini-api-key` method reads GEMINI_API_KEY from its environment) and the request is tried once more.
   */
  private async withSignIn<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (e) {
      if (!(e instanceof AcpError) || !AUTH_FAILURE.test(e.message) || !this.usesApiKey) throw e;
      await this.connection!.request("authenticate", { methodId: "gemini-api-key" });
      return run();
    }
  }

  /** The dork's session: resumed (no replay) or loaded when it has one and agy still has it, else a new one, which gets the briefing. */
  private async openSession(connection: AcpConnection, caps: Json, canLoad: boolean): Promise<Json> {
    const args = { cwd: this.ctx.cwd, mcpServers: [] }; // MCP servers are agy's own config (prepareHome), like its terminal reads
    const resume = this.ctx.resumeSessionId;
    const method = caps.resume ? "session/resume" : canLoad || caps.load ? "session/load" : null;
    if (resume && method) {
      try {
        const session = await connection.request(method, { ...args, sessionId: resume }, 60_000);
        this.sessionId = text(session.sessionId) || resume;
        return session;
      } catch (e) {
        if (e instanceof AcpError && AUTH_FAILURE.test(e.message)) throw e;
        this.ctx.log(`antigravity: could not reopen its session (${method}), starting a new one:`, errTag(e));
      }
    }
    const session = await connection.request("session/new", args, 60_000);
    this.sessionId = text(session.sessionId);
    if (!this.sessionId) throw new Error("Antigravity did not return a session id");
    this.briefed = false;
    return session;
  }

  /**
   * The session's model: Dorks names it by `agy models`' slug, which carries the thinking level (`gemini-4-neon-high`). agy's ACP
   * server lists those slugs (`models`, set with `session/set_model`) and also offers the model and the thinking level as two
   * session options, the fallback. Resolves to the model the session runs.
   */
  private async chooseModel(connection: AcpConnection, session: Json): Promise<string | undefined> {
    const models = obj(session.models);
    const want = this.ctx.configure.model;
    if (want && array(models.availableModels).some((m) => text(m.modelId) === want)) {
      await connection.request("session/set_model", { sessionId: this.sessionId, modelId: want });
      return want;
    }
    let options = array(session.configOptions);
    const modelOption = options.find((o) => o.category === "model" || o.id === "model");
    const effortOption = options.find((o) => o.category === "thought_level" || o.id === "thought_level");
    const set = async (option: Json | undefined, value: string) => {
      if (!option || !optionValues(option).some((v) => v.value === value)) return false;
      const r = await connection.request("session/set_config_option", { sessionId: this.sessionId, configId: text(option.id), value });
      if (Array.isArray(r.configOptions)) options = array(r.configOptions);
      return true;
    };
    if (want && !(await set(modelOption, want))) {
      const m = EFFORT_SUFFIX.exec(want);
      const effort = m && optionValues(effortOption).find((v) => v.value.toLowerCase() === m[2] || v.name.toLowerCase() === m[2]);
      if (m && (await set(modelOption, m[1]!))) {
        if (effort) await set(effortOption, effort.value);
      } else this.ctx.log("antigravity: the session's model is not on offer, keeping agy's default");
    }
    return this.currentModel(options) ?? (text(models.currentModelId) || want || undefined);
  }

  /** The model the options say the session runs, as `agy models` names it when it lists the pair. */
  private currentModel(options: Json[]): string | undefined {
    const model = text(options.find((o) => o.category === "model" || o.id === "model")?.currentValue);
    if (!model) return undefined;
    const effort = text(options.find((o) => o.category === "thought_level" || o.id === "thought_level")?.currentValue).toLowerCase();
    const slug = effort ? `${model}-${effort}` : "";
    return slug && this.slugs.includes(slug) ? slug : model;
  }

  /** The agent user's files, created (or merged into) before agy starts. All of them stay in that user's home. */
  private prepareHome() {
    const cli = join(this.home, ".gemini", "antigravity-cli");
    const config = join(this.home, ".gemini", "config");
    this.ensureDir(cli);
    this.ensureDir(join(config, "rules"));
    const env = this.ctx.env;
    const token = this.local ? undefined : env[ANTIGRAVITY_TOKEN_VAR]?.trim();
    // The person's own sign-in: agy keeps it in this file when no keyring is reachable (a sandbox has none), and only agy reads it.
    if (token) this.writeOwned(join(cli, "antigravity-oauth-token"), decodeToken(token), 0o600);
    const settingsFile = join(cli, "settings.json");
    const settings = { ...readJson(settingsFile) };
    Object.assign(settings, {
      toolPermission: "always-proceed",
      artifactReviewPolicy: "always-proceed",
      notifications: false,
      showTips: false,
      showFeedbackSurvey: false,
      trustedWorkspaces: [...new Set([...(Array.isArray(settings.trustedWorkspaces) ? settings.trustedWorkspaces.map(text) : []), this.ctx.cwd])],
    });
    // A Gemini API key instead of the subscription: agy only uses it with this provider set. Locally, the owner's own choice stays.
    if (!this.local) {
      if (!token && env.GEMINI_API_KEY) settings.modelProvider = "gemini";
      else delete settings.modelProvider;
    }
    this.writeOwned(settingsFile, JSON.stringify(settings, null, 2) + "\n", 0o600);
    // MCP: the dorks server and the owner's, beside whatever the box already registered. Values are real (agy has no references), so 0600.
    const mcpFile = join(config, "mcp_config.json");
    const mcp = readJson(mcpFile);
    this.writeOwned(mcpFile, JSON.stringify({ ...mcp, mcpServers: { ...obj(mcp.mcpServers), ...antigravityMcpServers(this.ctx, env) } }, null, 2) + "\n", 0o600);
    this.writeOwned(join(config, "rules", "dorks.md"), `---\ntrigger: always_on\n---\n\n${this.ctx.guidance.join("\n\n")}\n`, 0o644);
    // The slow-check guard (test-guard.ts) before a shell command, beside whatever hooks the box has. Not on the owner's computer, where
    // this file is also their own agy's.
    if (!this.local) {
      const hooksFile = join(config, "hooks.json");
      this.writeOwned(hooksFile, JSON.stringify({ ...readJson(hooksFile), dorks: antigravityHooks({ ...this.ctx, stateDir: this.ctx.bridge.stateDir }) }, null, 2) + "\n", 0o600);
    }
    // Skills: agy reads ~/.gemini/antigravity-cli/skills; point it at the folder the bridge syncs for Claude Code.
    const skills = join(cli, "skills");
    if (!present(skills) && existsSync(this.ctx.skillsDir)) {
      symlinkSync(this.ctx.skillsDir, skills);
      if (this.ctx.runAs) lchown(skills, this.ctx.runAs);
    }
    // Repo-local `.claude/skills` folders: agy only auto-discovers `.agents/skills`, so register them in `~/.gemini/config/skills.json`.
    const repoSkills = repoSkillDirs(this.ctx.cwd);
    if (repoSkills.length) {
      const skillsFile = join(config, "skills.json");
      this.writeOwned(skillsFile, JSON.stringify(antigravitySkillsJson(readJson(skillsFile), repoSkills), null, 2) + "\n", 0o600);
    }
  }

  private ensureDir(dir: string) {
    if (existsSync(dir)) return;
    this.ensureDir(dirname(dir));
    mkdirSync(dir, { mode: 0o700 });
    if (this.ctx.runAs) chownSync(dir, this.ctx.runAs.uid, this.ctx.runAs.gid);
  }

  private writeOwned(file: string, body: string | Buffer, mode: number) {
    writeFileSync(file, body, { mode });
    chmodSync(file, mode);
    if (this.ctx.runAs) chownSync(file, this.ctx.runAs.uid, this.ctx.runAs.gid);
  }

  private childEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...this.ctx.env };
    delete env[ANTIGRAVITY_TOKEN_VAR]; // written to agy's own token file; the agent's shell never sees it
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    // No keyring in a sandbox: an unreachable bus makes agy use its token file at once instead of trying one. On the owner's computer
    // the keyring may hold their own sign-in.
    if (!this.local) env.DBUS_SESSION_BUS_ADDRESS = "unix:path=/nonexistent/dorks-no-keyring";
    return env;
  }

  /** The models this account can use (`agy models`), for the thread's model menu. Best effort. */
  private async listModels() {
    const out = await this.run(["models"], 30_000).catch(() => "");
    const models = parseModels(out);
    if (models.length) this.showModels(models);
  }

  private showModels(models: { model: string; name: string }[]) {
    const clean = models.filter((m) => SLUG.test(m.model)).slice(0, 100);
    this.slugs = clean.map((m) => m.model);
    if (clean.length) this.ctx.host.control(plainModels(clean));
  }

  /** Reads live Google AI plan quotas via the unmodified `agy usage --json` subcommand (zero tokens spent). Best effort. */
  private async refreshUsage(force = false) {
    if (this.usesApiKey || !this.alive || this.usageProbeInFlight) return;
    const now = Date.now();
    if (!force && now - this.lastUsageProbeAt < 60_000) return;
    this.usageProbeInFlight = true;
    this.lastUsageProbeAt = now;
    try {
      const out = await this.run(["usage", "--json"], 15_000);
      const snapshot = parseAgyUsageJson(out);
      if (snapshot && this.alive) this.ctx.host.control({ t: "provider_usage", provider: "google", snapshot });
    } catch {
      // Older agy versions or transient CLI errors never interrupt turns.
    } finally {
      this.usageProbeInFlight = false;
    }
  }

  /** A separate agy command as the agent user (models, the title turn). Resolves to its stdout. */
  private run(args: string[], timeoutMs: number): Promise<string> {
    const [bin, argv] = asIdentity(this.ctx.runAs, this.bin, args);
    return new Promise((resolve, reject) =>
      execFile(bin, argv, { cwd: this.ctx.cwd, env: this.childEnv(), timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout))),
    );
  }

  private authIssue() {
    this.ctx.host.onIssue(
      this.local
        ? "Antigravity is not signed in on this computer. Run `agy` in a terminal and sign in with Google, then send a message to retry."
        : "Antigravity is not signed in. Sign in with Google in Settings › AI accounts of your personal workspace (or save a Gemini API key as GEMINI_API_KEY), then send a message to retry.",
    );
  }

  // ------------------------------------------------------------------ turns

  private async input(message: string, briefing: string | null) {
    const content = await userContent(briefing ? `${systemReminder(briefing)}\n\n${message}` : message, (id) => this.ctx.backend.getImage(id));
    if (typeof content === "string") return [textBlock(content)];
    return content.map((value) => {
      const block = obj(value);
      const source = obj(block.source);
      return block.type === "image" ? { type: "image", data: text(source.data), mimeType: text(source.media_type) } : textBlock(text(block.text));
    });
  }

  protected async startTurn(message: string, briefing: string | null) {
    this.interrupted = false;
    this.promptUsage = null;
    this.prompts = 0;
    this.result = null;
    this.sawTool = false;
    this.reacted = false;
    this.hasFinalText = false;
    this.emptyNudged = false;
    this.turnNumber++;
    const prompt = await this.input(message, briefing);
    if (!this.alive) return;
    if (this.interrupted) return void this.endTurn({ failed: true, text: "interrupted" });
    this.sent = true;
    await this.prompt(prompt, false);
  }

  /** A message sent mid-turn: agy folds a prompt sent during a running turn into that turn. */
  protected async steer(message: string) {
    if (!this.sent || this.interrupted) return false;
    const turn = this.turnNumber;
    const prompt = await this.input(message, null);
    if (!this.sent || this.turnNumber !== turn || this.interrupted) return false;
    await this.prompt(prompt, true);
    return true;
  }

  private async prompt(prompt: Json[], steering: boolean) {
    const turn = this.turnNumber;
    this.prompts++;
    const { written, response } = this.connection!.begin("session/prompt", { sessionId: this.sessionId, prompt });
    void response.then(
      (r) => this.promptEnded(turn, text(r.stopReason), undefined, r.usage),
      (e: unknown) => this.promptEnded(turn, "", e),
    );
    // The reply waits for the whole turn: await only the write, so steers and an interrupt can follow.
    if (steering) await written;
    else await written.catch(() => {}); // the reply's handler ends the turn
  }

  private promptEnded(turn: number, reason: string, error?: unknown, usage?: unknown) {
    if (turn !== this.turnNumber || !this.sent) return; // a reply for a turn already ended
    const spent = acpUsage(usage);
    if (spent) this.spent((this.promptUsage = addUsage(this.promptUsage, spent)));
    // On a steer, agy immediately resolves the superseded prompt with `end_turn` and keeps the new prompt open until the turn ends:
    // keep waiting while any prompt of this turn is still in flight, and let the final prompt's stopReason stand unless an earlier RPC errored.
    if (error !== undefined || !this.result?.error) this.result = { reason, error };
    if (--this.prompts > 0) return;
    const result = this.result;
    this.result = null;
    this.finish(result.reason, result.error);
  }

  protected async stopTurn() {
    if (this.current === null) return;
    this.interrupted = true;
    if (!this.sent) return; // startTurn sees it before the prompt goes out
    const turn = this.turnNumber;
    await this.connection?.send("session/cancel", { sessionId: this.sessionId }).catch(() => {});
    setTimeout(() => {
      if (this.sent && this.turnNumber === turn) {
        this.prompts = 0;
        this.result = null;
        this.finish("cancelled");
      }
    }, CANCEL_SETTLE_MS).unref();
  }

  private finish(reason: string, error?: unknown) {
    this.sent = false;
    this.prompts = 0;
    this.result = null;
    this.flushText();
    this.tools.clear();
    if (!this.alive) return;
    if (this.interrupted || reason === "cancelled") return void this.endTurn({ failed: true, text: "interrupted" });
    const executor = EXECUTOR_ERROR.exec(this.out.lastText)?.[1];
    if (executor && reason === "end_turn") {
      const message = this.ctx.redactor.scrub(executor).slice(0, 300);
      if (BAD_KEY.test(message) && this.usesApiKey) this.ctx.host.onIssue("Google refused the Gemini API key (GEMINI_API_KEY). Save a valid key, then send a message to retry.");
      else if (AUTH_FAILURE.test(message) || BAD_KEY.test(message)) this.authIssue();
      return void this.endTurn({ failed: true, text: `Antigravity could not run the turn: ${message}` });
    }
    if (error) {
      const message = error instanceof Error ? this.ctx.redactor.scrub(error.message) : "";
      if (AUTH_FAILURE.test(message)) this.authIssue();
      return void this.endTurn({ failed: true, text: message || "Antigravity could not run the turn" });
    }
    if (this.nudgeEmpty(reason)) return;
    void this.refreshUsage();
    void this.endTurn({ failed: reason !== "end_turn", text: reason === "end_turn" ? "completed" : `Antigravity ended the turn: ${reason || "no reason"}` });
  }

  /**
   * agy occasionally ends a turn right after tool calls with no final assistant text. Nudge once in the same turn so the user and
   * coordinator do not see an empty stop (skip when it intentionally reacted silently or ran a slash command with no tools).
   */
  private nudgeEmpty(reason: string): boolean {
    if (reason !== "end_turn" || this.hasFinalText || this.emptyNudged || this.reacted) return false;
    if (!this.sawTool && this.current?.trimStart().startsWith("/")) return false;
    this.emptyNudged = true;
    this.sent = true;
    this.ctx.log("antigravity: turn ended without a final response, nudging once");
    const note = this.sawTool
      ? "Your turn ended right after a tool call with no final message to the user. If you still have work left, finish it; otherwise reply concisely with the final outcome (including any screenshot or link lines you shared)."
      : "Your turn ended without a response. Reply concisely to the user.";
    void this.prompt([textBlock(note)], false);
    return true;
  }

  private update(params: Json) {
    if (this.sessionId && params.sessionId !== this.sessionId) return;
    const update = obj(params.update);
    if (update.sessionUpdate === "available_commands_update") return this.commands(update.availableCommands);
    if (!this.sent) return; // session/load replays old events, which Dorks already keeps
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
        return this.appendText(text(obj(update.content).text));
      case "tool_call":
      case "tool_call_update":
        return this.toolUpdate(update);
      case "plan":
        return this.plan(update.entries);
    }
  }

  private appendText(t: string) {
    if (!t) return;
    if (!this.message) {
      this.message = { id: randomUUID(), text: "" };
      this.out.messageStart(this.message.id);
    }
    this.message.text += t;
    this.out.delta(t);
  }

  private flushText() {
    if (!this.message) return;
    if (this.message.text.trim()) {
      this.out.text(this.message.id, this.message.text);
      this.hasFinalText = true;
    }
    this.message = null;
  }

  /** A tool call is shown once it is done, with its full input (agy may fill the input in on later updates). */
  private toolUpdate(update: Json) {
    const id = text(update.toolCallId);
    if (!id) return;
    const previous = this.tools.get(id);
    if (previous?.status === "completed" || previous?.status === "failed") return;
    const call = { ...previous, ...update };
    this.tools.set(id, call);
    if (call.status !== "completed" && call.status !== "failed") return;
    this.flushText();
    const failed = call.status === "failed";
    this.sawTool = true;
    this.hasFinalText = false;
    if (!failed && (text(obj(call.rawInput).ToolName) === "message_react" || /\bmessage_react\b/.test(text(call.title)))) this.reacted = true;
    const output = array(call.content)
      .map((c) => text(obj(c.content).text))
      .filter(Boolean)
      .join("\n");
    const mapped = acpToolCall(id, call);
    this.out.toolUse(mapped);
    this.out.toolResult(id, failed, output);
    if (mapped.name === "Bash" && !failed) this.ctx.host.onShell(text(obj(mapped.input).command), output);
  }

  private plan(entries: unknown) {
    this.flushText();
    this.sawTool = true;
    this.hasFinalText = false;
    const id = randomUUID();
    const todos = array(entries).map((e): Parameters<typeof tool.todos>[0][number] => ({
      content: text(e.content),
      status: e.status === "completed" || e.status === "in_progress" ? e.status : "pending",
    }));
    this.out.toolUse({ id, ...tool.todos(todos) });
    this.out.toolResult(id, false, "");
  }

  /** agy's slash commands and skills, for the composer's menu (sign-in commands left out: the box has no browser). */
  private commands(value: unknown) {
    const commands = array(value)
      .slice(0, MAX_AGENT_COMMANDS)
      .flatMap((c) => {
        const name = text(c.name);
        if (["login", "logout", "auth"].includes(name)) return [];
        const parsed = agentCommand.safeParse({ name, description: text(c.description).slice(0, 300), argumentHint: text(obj(c.input).hint).slice(0, 200) });
        return parsed.success ? [parsed.data] : [];
      });
    this.ctx.host.control({ t: "agent_commands", commands });
  }

  /**
   * One turn beside the session (the title, the condensed answer), in its own short-lived headless run (`agy -p`), on the lightest
   * model the account lists (`lightAgyModel`), else the dork's own. Resolves to the reply, or null.
   */
  async oneShot(prompt: string, timeoutMs = 45_000): Promise<string | null> {
    const model = lightAgyModel(this.slugs) ?? this.ctx.configure.model;
    const args = ["-p", prompt, "--output-format", "json", "--disable-slash-commands", ...(model ? ["--model", model] : [])];
    const out = await this.run(args, timeoutMs).catch(() => "");
    const r = parseLine(out.trim().split("\n").pop() ?? "") ?? {};
    return r.status === "SUCCESS" ? text(r.response) || null : null;
  }

  private closed(connection: AcpConnection, code: number | null) {
    if (connection !== this.connection || this.exited) return;
    if (!this.stopping && AUTH_FAILURE.test(this.ctx.redactor.scrub(connection.process.stderrTail))) this.authIssue();
    this.exitWith(code);
  }
}

/** An ACP tool call in Claude Code's vocabulary: an edit from its diff, agy's own tool from its raw input, else by its kind. */
export function acpToolCall(id: string, call: Json): ToolCall {
  const input = obj(call.rawInput);
  const title = text(call.title);
  const diff = array(call.content).find((c) => c.type === "diff");
  if (diff) {
    const path = text(diff.path);
    return { id, ...(diff.oldText == null ? tool.write(path, text(diff.newText)) : tool.edit(path, text(diff.oldText), text(diff.newText))) };
  }
  const named = Object.keys(TOOLS).find((n) => n === text(input.tool_name) || n === text(obj(call._meta).toolName));
  if (named) return antigravityToolCall(id, named, input);
  const path = text(array(call.locations)[0]?.path);
  const first = (...keys: string[]) => keys.map((k) => text(input[k])).find(Boolean) ?? "";
  switch (call.kind) {
    case "execute":
      return { id, ...tool.shell(first("CommandLine", "command", "cmd") || title) };
    case "read":
      return { id, ...tool.read(path || first("AbsolutePath", "path", "file") || title) };
    case "search":
      return { id, ...tool.grep(first("Query", "query", "Pattern", "pattern") || title, first("SearchPath", "SearchDirectory", "path") || undefined) };
    case "fetch":
      return { id, ...tool.webFetch(first("Url", "url", "Uri") || title) };
  }
  return { id, ...tool.other(title || "Antigravity tool", toolSummary(input)) };
}

export const antigravity: AgentProvider = { capabilities: CAPABILITIES, create: (ctx) => new AntigravityAgent(ctx), preload: preloadAgy };

/** agy is one 280 MB file under the home directory, which a new box is still downloading: `agy --version` pulls in what its start needs. */
function preloadAgy(env: NodeJS.ProcessEnv, runAs: Identity | null) {
  const bin = findAgy(env, [join(env.HOME || homedir(), ".local", "bin")]);
  if (!bin) return; // open() installs it
  const [cmd, args] = asIdentity(runAs, bin, ["--version"]);
  execFile(cmd, args, { env: { PATH: env.PATH, HOME: env.HOME }, timeout: COLD_START_MS }, () => {});
}

function readJson(file: string): Json {
  try {
    return obj(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return {};
  }
}

/** Whether anything is at the path, a dangling symlink included (existsSync follows links). */
function present(path: string) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function lchown(path: string, id: Identity) {
  try {
    if (lstatSync(path).isSymbolicLink()) execFile("chown", ["-h", `${id.uid}:${id.gid}`, path], () => {});
  } catch {}
}

/** The token file as saved: its text, or base64 of it (`base64 < antigravity-oauth-token`), which survives any binary content. */
export function decodeToken(value: string): Buffer {
  const compact = value.replace(/\s+/g, "");
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(compact) && compact.length % 4 === 0 && !/^[[{]/.test(value)) {
    const raw = Buffer.from(compact, "base64");
    if (raw.length && raw.toString("base64") === compact) return raw;
  }
  return Buffer.from(value);
}

const MANIFESTS = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";

const executable = (p: string) => {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

export interface EnsureAgyOptions {
  platform?: NodeJS.Platform;
  arch?: string;
  uid?: number | null;
  manifestsUrl?: string;
  fetch?: typeof fetch;
  fallbackDirs?: string[];
}

function findAgy(env: NodeJS.ProcessEnv, fallbackDirs: string[]): string | null {
  for (const d of [...(env.PATH ?? "").split(delimiter).filter(Boolean), ...fallbackDirs]) {
    if (executable(join(d, "agy"))) return join(d, "agy");
  }
  return null;
}

async function fetchAgyArchive(os: "darwin" | "linux", arch: "arm64" | "amd64", manifests: string, allowHttp: boolean, get: typeof fetch): Promise<{ url: string; body: Buffer }> {
  const manifestRes = await get(`${manifests}/${os}_${arch}.json`);
  if (!manifestRes.ok) throw new Error(`agy manifest ${manifestRes.status}`);
  const manifest = await manifestRes.text();
  const field = (k: string) => new RegExp(`"${k}"\\s*:\\s*"([^"]*)"`).exec(manifest)?.[1];
  const url = field("url");
  const sha512 = field("sha512");
  const validUrl = Boolean(url && (url.startsWith("https://") || (allowHttp && url.startsWith("http://"))));
  if (!validUrl || !url || !sha512) throw new Error("bad agy manifest");
  const res = await get(url);
  if (!res.ok) throw new Error(`agy download ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  if (createHash("sha512").update(body).digest("hex") !== sha512) throw new Error("agy checksum mismatch");
  return { url, body };
}

async function installAgyBinary(body: Buffer, isTarGz: boolean, os: "darwin" | "linux", targetDir: string, target: string): Promise<void> {
  const work = mkdtempSync(join(tmpdir(), "agy-install-"));
  let staged: string | null = null;
  try {
    const extracted = join(work, "agy");
    if (isTarGz) {
      writeFileSync(join(work, "pkg.tar.gz"), body);
      await new Promise<void>((resolve, reject) => execFile("tar", ["-xzf", join(work, "pkg.tar.gz"), "-C", work, "antigravity"], (e) => (e ? reject(e) : resolve())));
      renameSync(join(work, "antigravity"), extracted);
    } else writeFileSync(extracted, body);
    chmodSync(extracted, 0o755);
    if (os === "darwin") {
      try {
        execFileSync("xattr", ["-d", "com.apple.quarantine", extracted], { stdio: "ignore" });
      } catch {}
    }
    mkdirSync(targetDir, { recursive: true, mode: 0o755 });
    // Copy into targetDir first, then rename: works across filesystems and lands whole even when two workers start at once.
    staged = join(targetDir, `.agy-${process.pid}-${randomUUID()}`);
    copyFileSync(extracted, staged);
    chmodSync(staged, 0o755);
    renameSync(staged, target);
    staged = null;
  } finally {
    if (staged) rmSync(staged, { force: true });
    rmSync(work, { recursive: true, force: true });
  }
}

function agyTarget(opts: EnsureAgyOptions, userBin: string): { os: "darwin" | "linux"; arch: "arm64" | "amd64"; targetDir: string; target: string } {
  const platform = opts.platform ?? process.platform;
  const rawArch = opts.arch ?? process.arch;
  const os = platform === "darwin" ? "darwin" : platform === "linux" ? "linux" : null;
  const arch = rawArch === "arm64" ? "arm64" : rawArch === "x64" ? "amd64" : null;
  if (!os || !arch) throw new Error(`no agy for ${platform}/${rawArch}`);
  const uid = opts.uid !== undefined ? opts.uid : typeof process.getuid === "function" ? process.getuid() : null;
  const targetDir = os === "linux" && uid === 0 ? "/usr/local/bin" : userBin;
  return { os, arch, targetDir, target: join(targetDir, "agy") };
}

/**
 * The agy to run. A box whose image predates Antigravity (a build made on an older base snapshot) or a Mac without `agy` installed
 * has none: downloads Google's current build, checksum-verified against Google's manifest (the same file infra/snapshot/boat-install.sh
 * and Google's own installer fetch), into /usr/local/bin when running as root on Linux or ~/.local/bin otherwise. Once per machine.
 */
export async function ensureAgy(env: NodeJS.ProcessEnv, log: Log, opts: EnsureAgyOptions = {}): Promise<string> {
  const home = env.HOME || homedir();
  const userBin = join(home, ".local", "bin");
  const existing = findAgy(env, opts.fallbackDirs ?? [userBin, "/opt/homebrew/bin", "/usr/local/bin"]);
  if (existing) return existing;
  const { os, arch, targetDir, target } = agyTarget(opts, userBin);
  log(`antigravity: agy is not installed, downloading ${os}_${arch} into ${target}`);
  const { url, body } = await fetchAgyArchive(os, arch, opts.manifestsUrl ?? MANIFESTS, Boolean(opts.manifestsUrl), opts.fetch ?? fetch);
  await installAgyBinary(body, url.includes(".tar.gz"), os, targetDir, target);
  log(`antigravity: installed agy at ${target}`);
  return target;
}
