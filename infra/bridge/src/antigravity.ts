import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, chmodSync, chownSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { AgentProcess, plainModels, type AgentCapabilities, type AgentContext, type AgentProvider } from "./agent";
import { obj, parseLine, str as text, type Json } from "./json";
import { errTag, type Log } from "./redact";
import { asIdentity, type Identity } from "./runas";
import { tool, type Tool, type ToolCall } from "./transcript";
import { systemReminder, TurnRunner } from "./turn-runner";

/** A model slug as `agy models` lists it (`gemini-4-neon-high`, `gemini-3.8-flash-medium`). */
const SLUG = /^[a-zA-Z0-9._:-]{1,64}$/;
/** The secrets that sign agy in (docs/env.md): the subscription's token file, or a Gemini API key. */
export const ANTIGRAVITY_TOKEN_VAR = "ANTIGRAVITY_OAUTH_TOKEN";
const AUTH_FAILURE = /authentication required|not (signed|logged) in|sign[- ]in|unauthenticated|401|login/i;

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

/** argv for agy's streaming headless mode: prompts as JSON lines on stdin, events as JSON lines on stdout, one process for the session. */
export function antigravityArgs(o: { model?: string; resumeSessionId: string | null }): string[] {
  return [
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    // Nobody can answer a permission prompt in an unattended box (the Claude equivalent is bypassPermissions).
    "--dangerously-skip-permissions",
    "--print-timeout",
    "0s",
    ...(o.model ? ["--model", o.model] : []),
    ...(o.resumeSessionId ? ["--conversation", o.resumeSessionId] : []),
  ];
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

const CAPABILITIES: AgentCapabilities = { images: false, steering: false, verifyGate: false };

/**
 * The Antigravity CLI (`agy`, Google's Gemini agent), in its streaming headless mode. agy keeps its conversations on disk
 * (`~/.gemini/antigravity-cli`), so a restart resumes with `--conversation`.
 */
export class AntigravityAgent extends TurnRunner {
  private respawning = false;
  /** agy announces the conversation (`init`) before it reads a prompt: the first turn waits for it, to know whether it resumed. */
  private initSeen = false;
  private turnsDone = 0;
  /** Streamed answer text by step, until the step is DONE and the whole text is sent as one assistant message. */
  private texts = new Map<string, string>();
  private shown = new Set<string>();
  private home: string;
  /** The agy binary in use: `agy` from PATH, or the one installed into this box (ensureAgy). */
  private bin = "agy";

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
    void this.start();
  }

  private get local() {
    return this.ctx.bridge.local;
  }

  /** agy, installed first when the image lacks it (a build made before Antigravity), then the session and the model list. */
  private async start() {
    try {
      this.bin = await ensureAgy(this.ctx.env, this.ctx.log);
    } catch (e) {
      this.ctx.log("antigravity: could not install the Antigravity CLI:", errTag(e));
      this.ctx.host.onIssue("This sandbox has no Antigravity CLI and it could not be installed. Rebuild this machine's build (Builds), or start the session on the base machine.");
      return this.exit({ code: null, stderrTail: `agy is not installed (${errTag(e)})`, pending: this.pending() });
    }
    if (this.stopping) return;
    this.spawn();
    void this.listModels();
  }

  /** The agent user's files, created (or merged into) before agy starts. All of them stay in that user's home. */
  private prepareHome() {
    const cli = join(this.home, ".gemini", "antigravity-cli");
    const config = join(this.home, ".gemini", "config");
    this.ensureDir(cli);
    this.ensureDir(join(config, "rules"));
    const env = this.ctx.env;
    const token = this.local ? undefined : env[ANTIGRAVITY_TOKEN_VAR]?.trim();
    // The subscription: agy keeps its sign-in in this file when no keyring is reachable (a sandbox has none).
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
    // Skills: agy reads ~/.gemini/antigravity-cli/skills; point it at the folder the bridge syncs for Claude Code.
    const skills = join(cli, "skills");
    if (!present(skills) && existsSync(this.ctx.skillsDir)) {
      symlinkSync(this.ctx.skillsDir, skills);
      if (this.ctx.runAs) lchown(skills, this.ctx.runAs);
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
    delete env[ANTIGRAVITY_TOKEN_VAR]; // written to the token file; the agent's shell has no use for it
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    // No keyring in a sandbox: an unreachable bus makes agy use its token file at once instead of trying one. On the owner's computer
    // the keyring may hold their own sign-in.
    if (!this.local) env.DBUS_SESSION_BUS_ADDRESS = "unix:path=/nonexistent/dorks-no-keyring";
    return env;
  }

  private spawn() {
    const proc: AgentProcess = new AgentProcess({
      name: "Antigravity",
      bin: this.bin,
      args: antigravityArgs({ model: this.ctx.configure.model, resumeSessionId: this.sessionId }),
      cwd: this.ctx.cwd,
      env: this.childEnv(),
      runAs: this.ctx.runAs,
      log: this.ctx.log,
      onLine: (l) => {
        const e = parseLine(l.trim());
        if (e) this.event(e); // anything else is arbitrary CLI output
      },
      onClose: (code) => this.closed(proc, code),
    });
    this.proc = proc;
    this.initSeen = false;
    // Never wait on it forever: an agy that says nothing still gets the turn (its exit is reported as usual).
    setTimeout(() => {
      if (this.proc === proc && !this.initSeen) {
        this.initSeen = true;
        void this.pump();
      }
    }, 20_000).unref();
    // agy reads prompts as soon as it starts: the bridge can send at once, as with Claude Code.
    if (!this.ready) this.markReady();
    void this.pump();
  }

  /** The models this account can use (`agy models`), for the thread's model menu. Best effort. */
  private async listModels() {
    const out = await this.run(["models"], 30_000).catch(() => "");
    const models = parseModels(out);
    if (models.length) this.ctx.host.control(plainModels(models));
  }

  /** A separate agy command as the agent user (models, the title turn). Resolves to its stdout. */
  private run(args: string[], timeoutMs: number): Promise<string> {
    const [bin, argv] = asIdentity(this.ctx.runAs, this.bin, args);
    return new Promise((resolve, reject) =>
      execFile(bin, argv, { cwd: this.ctx.cwd, env: this.childEnv(), timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(stdout))),
    );
  }

  private event(e: Json) {
    switch (e.event) {
      case "init": {
        const id = text(e.conversation_id);
        // agy starts a new conversation, without an error, when the one to resume is gone (a box recreated without its disk): brief it.
        if (id && this.ctx.resumeSessionId && id !== this.ctx.resumeSessionId && this.turnsDone === 0) this.briefed = false;
        if (id) this.sessionId = id;
        this.out.init(this.sessionId, text(obj(e.init).model) || undefined);
        this.initSeen = true;
        void this.pump();
        return;
      }
      case "step_update":
        return this.step(obj(e.step_update));
      case "result":
        return this.result(obj(e.result));
    }
  }

  private step(s: Json) {
    const conversation = text(s.conversation_id);
    if (conversation && !this.sessionId) this.sessionId = conversation;
    const id = `${conversation || this.sessionId}:${String(s.step_index)}`;
    const done = s.state === "DONE";
    if (s.step_type === "agent_response") {
      const delta = text(s.text_delta);
      if (delta) {
        if (!this.texts.has(id)) this.out.messageStart(id);
        this.texts.set(id, (this.texts.get(id) ?? "") + delta);
        this.out.delta(delta);
      }
      if (done) this.showText(id);
      return;
    }
    if (s.step_type === "tool" || s.tool_info || s.subagent_info) this.tool(id, s, done);
  }

  private showText(id: string) {
    const body = this.texts.get(id);
    this.texts.delete(id);
    if (!body?.trim() || this.shown.has(id)) return;
    this.shown.add(id);
    this.out.text(id, body);
  }

  private tool(id: string, s: Json, done: boolean) {
    const info = obj(s.tool_info);
    const name = text(info.name) || text(s.tool_name) || (s.subagent_info ? "invoke_subagent" : "tool");
    const params = obj(info.parameters);
    // agy announces a call before its parameters are in (the model is still writing it): the call waits until they say what it does,
    // or until the step ends, so it is never shown (and kept) with an empty input.
    if (!this.shown.has(id) && !done && !toolSummary(params)) return;
    if (!this.shown.has(id)) {
      this.shown.add(id);
      this.out.toolUse(antigravityToolCall(id, name, params));
    }
    if (!done || this.shown.has(`${id}:done`)) return;
    this.shown.add(`${id}:done`);
    const error = obj(info.error);
    const failed = !!(text(error.message) || text(error.type));
    this.out.toolResult(id, failed, text(info.output) || text(error.message) || (s.subagent_info ? "subagents started" : ""));
    if (name === "run_command" && !failed) this.ctx.host.onShell(text(params.CommandLine), text(info.output));
  }

  /** A turn's `result`: shows any text the stream left open, then ends the turn. */
  private result(r: Json) {
    for (const id of [...this.texts.keys()]) this.showText(id);
    const id = text(r.conversation_id);
    if (id) this.sessionId = id;
    const status = text(r.status);
    const failed = status !== "SUCCESS";
    const error = text(r.error) || (status === "INTERRUPTED" || status === "CANCELED" ? "interrupted" : status ? `Antigravity ended the turn: ${status}` : "");
    if (failed && AUTH_FAILURE.test(error)) this.authIssue();
    if (!failed) this.turnsDone++;
    void this.endTurn({ failed, text: failed ? error : "completed" });
  }

  private authIssue() {
    this.ctx.host.onIssue(
      this.local
        ? "Antigravity is not signed in on this computer. Run `agy` in a terminal and sign in with Google, then send a message to retry."
        : `Antigravity is not signed in. Save your Antigravity sign-in as the shared secret ${ANTIGRAVITY_TOKEN_VAR} (or a Gemini API key as GEMINI_API_KEY), then send a message to retry.`,
    );
  }

  protected canStart() {
    return this.ready && this.initSeen && !this.respawning;
  }

  protected async startTurn(message: string, briefing: string | null) {
    try {
      await this.proc!.write({ event: "user", message: { content: briefing ? `${systemReminder(briefing)}\n\n${message}` : message } });
    } catch (e) {
      this.ctx.log("antigravity: could not send the turn:", errTag(e));
    }
  }

  /** One turn beside the session (the title), in its own short-lived `agy -p` run. Resolves to the reply, or null. */
  async oneShot(prompt: string, timeoutMs = 45_000): Promise<string | null> {
    const model = this.ctx.configure.model;
    const args = ["-p", prompt, "--output-format", "json", "--disable-slash-commands", ...(model ? ["--model", model] : [])];
    const out = await this.run(args, timeoutMs).catch(() => "");
    const r = parseLine(out.trim().split("\n").pop() ?? "") ?? {};
    return r.status === "SUCCESS" ? text(r.response) || null : null;
  }

  /**
   * agy's stream input has no interrupt message (a control request ends the session), so the turn is stopped the way its terminal
   * does it, with SIGINT. If the CLI exits on it, it is started again on the same conversation; what is sent meanwhile waits for it.
   */
  protected async stopTurn() {
    const proc = this.proc;
    if (this.current === null || !this.alive || !proc) return;
    this.respawning = true;
    proc.kill("SIGINT");
    // Still running and the turn ended: SIGINT only cancelled the turn. agy may take a while to end it (a tool still finishing), so
    // keep checking until it does or the process exits (then `closed` restarts it); otherwise the queue would wait forever.
    const check = () => {
      if (!this.respawning || this.proc !== proc || !proc.running || this.stopping) return;
      if (this.current !== null) return void setTimeout(check, 1000).unref();
      this.respawning = false;
      void this.pump();
    };
    setTimeout(check, 3000).unref();
  }

  private closed(proc: AgentProcess, code: number | null) {
    if (proc !== this.proc || this.exited) return;
    if (this.respawning && !this.stopping) {
      // An interrupt: the turn is over (said so here if agy did not), and the conversation goes on in a new process.
      this.respawning = false;
      this.abortTurn();
      this.spawn();
      return;
    }
    if (!this.stopping && AUTH_FAILURE.test(this.ctx.redactor.scrub(proc.stderrTail))) this.authIssue();
    // A missing conversation is never an exit: agy starts a new one (see the init handler).
    this.exitWith(code);
  }
}

export const antigravity: AgentProvider = { capabilities: CAPABILITIES, create: (ctx) => new AntigravityAgent(ctx) };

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

/**
 * The agy to run. A box whose image predates Antigravity (a build made on an older base snapshot) has none: the bridge, which runs
 * as root in a sandbox, installs Google's current build into /usr/local/bin, checksum-verified against Google's manifest, the
 * same file infra/snapshot/boat-install.sh installs. Once per box; it takes about a minute.
 */
export async function ensureAgy(env: NodeJS.ProcessEnv, log: Log): Promise<string> {
  for (const d of [...(env.PATH ?? "").split(delimiter).filter(Boolean), "/usr/local/bin"]) if (executable(join(d, "agy"))) return join(d, "agy");
  if (process.platform !== "linux" || typeof process.getuid !== "function" || process.getuid() !== 0) throw new Error("agy not found");
  const arch = process.arch === "arm64" ? "arm64" : process.arch === "x64" ? "amd64" : null;
  if (!arch) throw new Error(`no agy for ${process.arch}`);
  log("antigravity: agy is not in this image, installing it");
  const manifest = await (await fetch(`${MANIFESTS}/linux_${arch}.json`)).text();
  const field = (k: string) => new RegExp(`"${k}"\\s*:\\s*"([^"]*)"`).exec(manifest)?.[1];
  const url = field("url");
  const sha512 = field("sha512");
  if (!url?.startsWith("https://") || !sha512) throw new Error("bad agy manifest");
  const res = await fetch(url);
  if (!res.ok) throw new Error(`agy download ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  if (createHash("sha512").update(body).digest("hex") !== sha512) throw new Error("agy checksum mismatch");
  const work = mkdtempSync(join(tmpdir(), "agy-install-"));
  try {
    if (url.includes(".tar.gz")) {
      writeFileSync(join(work, "pkg.tar.gz"), body);
      await new Promise<void>((resolve, reject) => execFile("tar", ["-xzf", join(work, "pkg.tar.gz"), "-C", work, "antigravity"], (e) => (e ? reject(e) : resolve())));
      renameSync(join(work, "antigravity"), join(work, "agy"));
    } else writeFileSync(join(work, "agy"), body);
    chmodSync(join(work, "agy"), 0o755);
    // `install` (coreutils), so the binary lands whole even across file systems.
    execFileSync("install", ["-m", "0755", join(work, "agy"), "/usr/local/bin/agy"], { stdio: "ignore" });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  log("antigravity: installed agy");
  return "/usr/local/bin/agy";
}
