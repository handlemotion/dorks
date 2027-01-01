import { chmodSync, chownSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { effortLevel, MAX_AGENT_COMMANDS, type AgentCommand, type AgentModelChoice, type EffortLevel } from "@dorks/shared";
import { AgentProcess, type AgentCapabilities, type AgentContext, type AgentProvider } from "./agent";
import { userContent } from "./claude";
import { obj, parseLine, str as text, type Json } from "./json";
import { HOOK_EVENTS, hookCommand } from "./hook-cli";
import { errTag } from "./redact";
import { repoSkillDirs } from "./skills";
import { clip, tool, type ToolCall } from "./transcript";
import { systemReminder, TurnRunner } from "./turn-runner";
import { CodexTurnUsage } from "./usage";

const MODEL_ID = /^[a-zA-Z0-9._-]{1,64}$/;
const DEFAULT_MODEL = { model: "gpt-6-sol", effort: "high" };
const isEffort = (e: unknown): e is EffortLevel => effortLevel.safeParse(e).success;
const effortsOf = (model: Json): EffortLevel[] => (Array.isArray(model.supportedReasoningEfforts) ? model.supportedReasoningEfforts.map((e: unknown) => obj(e).reasoningEffort).filter(isEffort) : []);
/** `/name rest`: a skill the owner picked from the composer's `/` menu. */
const SLASH = /^\/([\w.:-]{1,80})(?:\s+([\s\S]*))?$/;
/** `/name` later in a message ("use the /writing skill"), also picked from the `/` menu. */
const INLINE_SLASH = /(?:^|\s)\/([\w.:-]{1,80})(?=[\s.,;:!?)]|$)/g;
/** The owner's next step: Dorks' own ChatGPT sign-in for a sandbox (docs/boat.md), the CLI's own login on this computer for a local dork. */
const signInHelp = (local?: boolean) =>
  local ? "Run `codex login` on this computer and sign in with ChatGPT, then send a message to retry." : "Sign in with ChatGPT in Settings (Codex), then send a message to retry.";

/** An access token from Dorks' own ChatGPT sign-in, never its refresh token. */
export interface CodexAuth {
  accessToken: string;
  accountId: string;
  planType: string | null;
}

const authParams = (a: CodexAuth) => ({ accessToken: a.accessToken, chatgptAccountId: a.accountId, chatgptPlanType: a.planType });

/** The lightest model for a side turn (the title, the verify judge), from what the account lists: a "luna" model, then a mini or nano one, else none. */
export function lightCodexModel(models: Map<string, string[]>): { model: string; effort: string } | null {
  const ids = [...models.keys()];
  const pick = ids.find((m) => /luna/i.test(m)) ?? ids.find((m) => /mini|nano|lite|flash/i.test(m));
  if (!pick) return null;
  return { model: pick, effort: lowestEffort(models.get(pick) ?? []) };
}

export function lowestEffort(efforts: string[]): string {
  return ["none", "minimal", "low", "medium", "high", "xhigh", "max"].find((e) => efforts.includes(e)) ?? "low";
}

/** `${NAME}` references (Claude Code's config form) resolved from the agent's env, for values Codex has no reference syntax for. */
const resolveRefs = (v: string, env: NodeJS.ProcessEnv) => v.replace(/\$\{([A-Z0-9_]+)\}/g, (_m, name: string) => env[name] ?? "");
const ONE_REF = /^\$\{([A-Z0-9_]+)\}$/;

/**
 * The owner's MCP servers as Codex config overrides for `thread/start`. Dotted keys, so they merge with the `dorks` server given on the
 * command line and Boat's `computer` server (which Boat writes into ~/.codex/config.toml) instead of replacing the table. They reach
 * Codex over its stdin, never argv or a file. A header that is one `${DORKS_MCP_…}` reference stays a reference (`env_http_headers`
 * names the variable, which is in the agent's env); anything else is resolved.
 */
export function codexMcpConfig(user: Record<string, unknown>, env: NodeJS.ProcessEnv): Json {
  const out: Json = {};
  for (const [name, raw] of Object.entries(user)) {
    if (name === "dorks" || !/^[a-zA-Z0-9_-]{1,64}$/.test(name)) continue;
    const s = obj(raw);
    if (s.type === "http" || (!s.type && text(s.url))) {
      const fixed: Record<string, string> = {};
      const fromEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(obj(s.headers))) {
        const ref = ONE_REF.exec(text(v));
        if (ref) fromEnv[k] = ref[1]!;
        else fixed[k] = resolveRefs(text(v), env);
      }
      out[`mcp_servers.${name}`] = {
        url: resolveRefs(text(s.url), env),
        ...(Object.keys(fixed).length ? { http_headers: fixed } : {}),
        ...(Object.keys(fromEnv).length ? { env_http_headers: fromEnv } : {}),
      };
    } else if (text(s.command)) {
      const vars = Object.fromEntries(Object.entries(obj(s.env)).map(([k, v]) => [k, resolveRefs(text(v), env)]));
      out[`mcp_servers.${name}`] = { command: text(s.command), args: Array.isArray(s.args) ? s.args.map(text) : [], ...(Object.keys(vars).length ? { env: vars } : {}) };
    }
  }
  return out;
}

/** The two sides of a unified diff (context in both), so an edit shows as a diff in the thread. */
export function diffSides(diff: string): { old_string: string; new_string: string } {
  const before: string[] = [];
  const after: string[] = [];
  for (const line of diff.split("\n")) {
    if (line.startsWith("@@") || line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("\\ No newline")) continue;
    if (line.startsWith("+")) after.push(line.slice(1));
    else if (line.startsWith("-")) before.push(line.slice(1));
    else {
      const l = line.startsWith(" ") ? line.slice(1) : line;
      before.push(l);
      after.push(l);
    }
  }
  return { old_string: before.join("\n"), new_string: after.join("\n") };
}

/** Codex's items as tool calls in Claude Code's vocabulary (transcript.ts). A file change is one call per file. */
export function codexToolCalls(item: Json): ToolCall[] {
  const id = text(item.id);
  if (!id) return [];
  switch (item.type) {
    case "commandExecution":
      return [{ id, ...tool.shell(text(item.command)) }];
    case "fileChange":
      return (Array.isArray(item.changes) ? item.changes : []).map((raw, i) => {
        const c = obj(raw);
        const kind = text(obj(c.kind).type);
        const path = text(c.path);
        const diff = text(c.diff);
        const sides = kind === "delete" ? { old_string: diff, new_string: "" } : diffSides(diff);
        return { id: `${id}:${i}`, ...(kind === "add" ? tool.write(path, diff) : tool.edit(path, sides.old_string, sides.new_string)) };
      });
    case "mcpToolCall":
      return [{ id, ...tool.mcp(text(item.server), text(item.tool), obj(item.arguments)) }];
    case "dynamicToolCall":
      return [{ id, name: text(item.tool) || "tool", input: obj(item.arguments) }];
    case "webSearch":
      return [{ id, ...tool.webSearch(text(item.query)) }];
    case "imageView":
      return [{ id, ...tool.read(text(item.path)) }];
    case "collabAgentToolCall":
      return [{ id, ...tool.agent(text(item.prompt) || text(item.tool)) }];
    default:
      return [];
  }
}

/** A finished item's result for each of its calls: the output and whether it failed. */
function toolResult(item: Json): { output: string; failed: boolean } {
  const status = text(item.status);
  const failed = status === "failed" || status === "declined" || (typeof item.exitCode === "number" && item.exitCode !== 0) || item.success === false;
  if (item.type === "mcpToolCall") {
    const blocks = Array.isArray(obj(item.result).content) ? (obj(item.result).content as unknown[]) : [];
    const out = blocks
      .map((b) => text(obj(b).text))
      .filter(Boolean)
      .join("\n");
    return { output: out || text(obj(item.error).message), failed: failed || !!text(obj(item.error).message) };
  }
  if (item.type === "dynamicToolCall") {
    const blocks = Array.isArray(item.contentItems) ? item.contentItems : [];
    return {
      output: blocks
        .map((b) => text(obj(b).text))
        .filter(Boolean)
        .join("\n"),
      failed,
    };
  }
  return { output: text(item.aggregatedOutput) || text(item.result) || text(item.error), failed };
}

const todoStatus = (s: string) => (s === "inProgress" ? "in_progress" : s === "completed" ? "completed" : "pending");

/**
 * `codex app-server`'s arguments. A side chat (the title, the verify judge) runs with no tools at all. A dork's thread gets the dorks MCP
 * server and a PostToolUse hook on every tool that hides secure inputs in what the tool returned (inputs.ts codexPostToolUse), as
 * Claude Code's hooks do: a value Codex wrote to a file and read back, or a server printed, never reaches its model. Codex runs a hook
 * only once it is trusted (a reviewed hash per hook): the thread trusts this one (codexHookTrust), since the bridge wrote it.
 */
export function codexAppServerArgs(o: { self: [string, string]; sock: string; sideChat?: boolean; stateDir?: string }): string[] {
  if (o.sideChat)
    return [
      "app-server",
      "--listen",
      "stdio://",
      ...["features.plugins=false", "features.apps=false", "features.skill_mcp_dependency_install=false", "features.hooks=false", "features.shell_tool=false", 'web_search="disabled"'].flatMap((c) => [
        "-c",
        c,
      ]),
    ];
  const hook = codexHookCommand(o.self, o.stateDir);
  const config = [
    `mcp_servers.dorks.command=${JSON.stringify(o.self[0])}`,
    `mcp_servers.dorks.args=${JSON.stringify([o.self[1], "dorks", "mcp"])}`,
    `mcp_servers.dorks.env.DORKS_SOCK=${JSON.stringify(o.sock)}`,
    // Showing a preview hosts a port, so Codex's default MCP approval mode blocks it under approvalPolicy: "never".
    'mcp_servers.dorks.tools.preview_show.approval_mode="approve"',
    // secret_run is the only way Codex can use a vault value (inputs.ts); the user already allowed that use on its card.
    'mcp_servers.dorks.tools.secret_run.approval_mode="approve"',
    // No matcher: every tool (shell, apply_patch, MCP), as Claude Code's PostToolUse matcher "*".
    `hooks.PostToolUse=[{hooks=[{type="command",command=${JSON.stringify(hook)},timeout=${HOOK_EVENTS["codex-post-tool-use"].timeoutS}}]}]`,
    // The slow-check guard (test-guard.ts), before a shell command runs.
    `hooks.PreToolUse=[{matcher="^Bash$",hooks=[{type="command",command=${JSON.stringify(codexGuardCommand(o.self, o.stateDir))},timeout=${HOOK_EVENTS.guard.timeoutS}}]}]`,
  ];
  return ["app-server", "--listen", "stdio://", ...config.flatMap((c) => ["-c", c])];
}

export const codexHookCommand = (self: [string, string], stateDir?: string) => hookCommand(self, "codex-post-tool-use", stateDir);
export const codexGuardCommand = (self: [string, string], stateDir?: string) => hookCommand(self, "guard", stateDir);

/**
 * The `hooks.state` entries that trust the bridge's own hooks, from `hooks/list`: Codex lists it (source sessionFlags,
 * from codexAppServerArgs) with the hash it wants. Only those commands are trusted, never a hook from the repo or the owner's config.
 */
export function codexHookTrust(list: Json, ...commands: string[]): Record<string, { trusted_hash: string }> {
  const state: Record<string, { trusted_hash: string }> = {};
  for (const entry of Array.isArray(list.data) ? list.data : [])
    for (const h of Array.isArray(obj(entry).hooks) ? (obj(entry).hooks as Json[]) : []) {
      const hook = obj(h);
      if (hook.source === "sessionFlags" && commands.includes(text(hook.command)) && text(hook.key) && text(hook.currentHash)) state[text(hook.key)] = { trusted_hash: text(hook.currentHash) };
    }
  return state;
}

const CAPABILITIES: AgentCapabilities = { images: true, steering: true, verifyGate: true };

/**
 * The Codex CLI's app-server (JSON-RPC over stdio), signed in with Dorks' own ChatGPT sign-in (an access token the server hands out,
 * refreshed through it), or on a local dork without one the CLI's own login. A message sent mid-turn steers it (`turn/steer`), as
 * Claude Code reads one at its next tool call.
 */
export class CodexAgent extends TurnRunner {
  private requestId = 0;
  private requests = new Map<number, { resolve: (v: Json) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private turnId: string | null = null;
  /** The thread's token totals, for the running turn's share (`thread/tokenUsage/updated`). */
  private usage = new CodexTurnUsage();
  private readonly model: { model: string; effort: string };
  /** Every model the account listed, with its efforts (filled when the thread opens). */
  private models = new Map<string, string[]>();
  /** Skills Codex loaded, by name: a `/name` message invokes one. */
  private skills = new Map<string, string>();
  private skillsListed: Promise<void> = Promise.resolve();
  /** Calls already shown, so a started and a completed item never show one twice. */
  private shown = new Set<string>();
  /** Side threads (one-shot turns such as the title): their notifications never reach the transcript. */
  private side = new Map<string, { text: string; done: (text: string | null) => void }>();
  /** hooks.state for this run's threads: trusts the bridge's own hook (trustHook). */
  private hookTrust: Record<string, { trusted_hash: string }> = {};

  constructor(ctx: AgentContext) {
    super(ctx, "Codex", CAPABILITIES);
    this.model = ctx.configure.codexModel ?? DEFAULT_MODEL;
    const home = ctx.env.HOME || homedir();
    const codexHome = join(home, ".codex");
    // app-server refuses to start when CODEX_HOME does not exist (a box Boat has not signed in yet still gets the issue below).
    try {
      if (!existsSync(codexHome)) {
        mkdirSync(codexHome, { recursive: true, mode: 0o700 });
        chmodSync(codexHome, 0o700);
        if (ctx.runAs) chownSync(codexHome, ctx.runAs.uid, ctx.runAs.gid);
      }
    } catch (e) {
      ctx.log("codex: could not create its home:", errTag(e));
    }
    const env: NodeJS.ProcessEnv = { ...ctx.env, CODEX_HOME: codexHome };
    delete env.OPENAI_API_KEY;
    delete env.CODEX_API_KEY;
    delete env.OPENAI_BASE_URL;
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    this.proc = new AgentProcess({
      name: "Codex",
      bin: "codex",
      args: codexAppServerArgs({ self: ctx.self, sock: ctx.sock, sideChat: !!ctx.sideChat, stateDir: ctx.bridge.stateDir }),
      cwd: ctx.cwd,
      env,
      runAs: ctx.runAs,
      log: ctx.log,
      onLine: (l) => this.line(l),
      onClose: (code) => this.finish(code),
    });
    void this.open().catch(() => this.stopWithIssue("Codex could not start. Send a message to retry."));
  }

  private get auth() {
    return this.ctx.configure.codexAuth;
  }

  private async request(method: string, params: Json = {}): Promise<Json> {
    const id = ++this.requestId;
    const result = new Promise<Json>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requests.delete(id);
        reject(new Error(`${method} timed out`));
      }, 30_000);
      this.requests.set(id, { resolve, reject, timer });
    });
    try {
      await this.proc!.write({ id, method, params });
    } catch (e) {
      const pending = this.requests.get(id);
      if (pending) {
        clearTimeout(pending.timer);
        this.requests.delete(id);
        pending.reject(e as Error);
      }
    }
    return result;
  }

  private async open() {
    // Signing in with a token we supply (`chatgptAuthTokens`) is part of the app-server's experimental API.
    await this.request("initialize", { clientInfo: { name: "dorks", title: "Dorks", version: "0.1.0" }, ...(this.auth ? { capabilities: { experimentalApi: true } } : {}) });
    await this.proc!.write({ method: "initialized", params: {} });
    // Dorks' own sign-in: the access token only, kept in memory by Codex; it asks for a new one when it is refused (serverRequest).
    if (this.auth) await this.request("account/login/start", { type: "chatgptAuthTokens", ...authParams(this.auth) });
    const state = await this.readStartupAccount().catch(() => null);
    if (!state || (this.auth && obj(state.account).type !== "chatgpt")) {
      return this.stopWithIssue("Codex could not verify the ChatGPT account. Send a message to retry.");
    }
    if (obj(state.account).type !== "chatgpt") {
      return this.stopWithIssue(`Codex is not signed in to ChatGPT. ${signInHelp(this.ctx.bridge.local)}`);
    }
    // The owner's skills and any repo-local `.claude/skills` (Codex scans `.agents/skills`, not `.claude/skills`).
    const skillRoots = [...(existsSync(this.ctx.skillsDir) ? [this.ctx.skillsDir] : []), ...repoSkillDirs(this.ctx.cwd)];
    if (skillRoots.length) await this.request("skills/extraRoots/set", { extraRoots: skillRoots }).catch((e) => this.ctx.log("codex: could not add the skills:", errTag(e)));
    if (!this.ctx.sideChat) await this.trustHook();
    return this.openThread();
  }

  /** Trusts the bridge's hooks (secure inputs, the slow-check guard) for this run's threads (codexHookTrust); without it Codex skips them and its model reads values. */
  private async trustHook() {
    const list = await this.request("hooks/list", { cwds: [this.ctx.cwd] }).catch((e) => (this.ctx.log("codex: could not list hooks:", errTag(e)), {}));
    const secrets = codexHookCommand(this.ctx.self, this.ctx.bridge.stateDir);
    this.hookTrust = codexHookTrust(list, secrets, codexGuardCommand(this.ctx.self, this.ctx.bridge.stateDir));
    if (!Object.keys(codexHookTrust(list, secrets)).length) this.ctx.log("codex: the secure-input hook is not listed; tool output reaches the model unmasked");
  }

  private async readStartupAccount() {
    const read = () => this.request("account/read", { refreshToken: !this.auth });
    try {
      return await read();
    } catch (e) {
      // With Dorks' token installed, account/read can still fail while Codex discovers workspace routing.
      if (!this.auth || !this.alive) throw e;
      this.ctx.log("codex: retrying the startup account check");
      await delay(500);
      if (!this.alive) throw e;
      return read();
    }
  }

  private stopWithIssue(message: string) {
    if (!this.alive) return;
    this.ctx.host.onIssue(message);
    this.proc!.kill();
  }

  private async openThread() {
    if (!this.alive) return;
    try {
      const selected = this.model;
      const { available, choices } = await this.listModels();
      this.ctx.host.control({ t: "agent_models", models: choices, effort: isEffort(selected.effort) ? selected.effort : null });
      if (!available.get(selected.model)?.includes(selected.effort as EffortLevel)) {
        const usable = [...available].filter(([, efforts]) => efforts.length).slice(0, 100);
        this.ctx.host.control({ t: "codex_models", models: usable.map(([model, efforts]) => ({ model, efforts })) });
        return this.stopWithIssue(
          `${selected.model} (${selected.effort}) is not available to this ChatGPT account. ${usable.length ? "Choose another model shown in the thread." : "No compatible model is available; check this ChatGPT account."} No other model or billing method was selected.`,
        );
      }
      const result = await this.startThread(selected.model);
      const id = text(obj(result.thread).id);
      if (!id) throw new Error("Codex did not return a thread");
      this.sessionId = id;
      this.out.init(id, text(result.model) || selected.model);
      this.markReady();
      // The first message may name a skill: its turn waits for the list (best effort, it never throws).
      this.skillsListed = this.listSkills();
      void this.pump();
    } catch {
      this.stopWithIssue("Codex could not load its models or open the conversation. Send a message to retry.");
    }
  }

  /** Pages through every model the account lists (recording each one's efforts). */
  private async listModels() {
    const available = new Map<string, EffortLevel[]>();
    const choices: AgentModelChoice[] = [];
    let cursor: string | null = null;
    do {
      const page = await this.request("model/list", { limit: 100, includeHidden: false, ...(cursor ? { cursor } : {}) });
      for (const entry of Array.isArray(page.data) ? page.data : []) {
        const model = obj(entry);
        const id = text(model.model) || text(model.id);
        if (!MODEL_ID.test(id) || available.has(id)) continue;
        const efforts = effortsOf(model);
        available.set(id, efforts);
        this.models.set(id, efforts);
        const description = text(model.description).trim();
        choices.push({ model: id, name: (text(model.displayName) || id).slice(0, 80), ...(description ? { description: description.slice(0, 200) } : {}), efforts });
      }
      cursor = text(page.nextCursor) || null;
    } while (cursor && available.size < 500);
    return { available, choices: choices.slice(0, 100) };
  }

  /** The skills this thread can use, for the `/` menu. Best effort. */
  private async listSkills() {
    try {
      const r = await this.request("skills/list", { cwds: [this.ctx.cwd] });
      const commands: AgentCommand[] = [];
      for (const entry of Array.isArray(r.data) ? r.data : [])
        for (const raw of Array.isArray(obj(entry).skills) ? (obj(entry).skills as unknown[]) : []) {
          const s = obj(raw);
          const name = text(s.name);
          if (!/^[\w.:-]{1,80}$/.test(name) || s.enabled === false || this.skills.has(name)) continue;
          this.skills.set(name, text(s.path));
          const description = (text(s.shortDescription) || text(s.description)).trim();
          commands.push({ name, ...(description ? { description: description.slice(0, 300) } : {}) });
        }
      if (commands.length) this.ctx.host.control({ t: "agent_commands", commands: commands.slice(0, MAX_AGENT_COMMANDS) });
    } catch (e) {
      this.ctx.log("codex: could not list the skills:", errTag(e));
    }
  }

  /** The per-thread settings: the standing instructions and the MCP servers beside `dorks`. */
  private threadParams() {
    const trust = Object.keys(this.hookTrust).length ? { "hooks.state": this.hookTrust } : {};
    return { developerInstructions: this.ctx.guidance.join("\n\n"), config: { ...codexMcpConfig(this.ctx.userMcp, this.ctx.env), ...trust } };
  }

  /** Resumes the saved thread, or starts a new one when there is none or Codex no longer has it. */
  private async startThread(model: string): Promise<Json> {
    const { cwd, resumeSessionId } = this.ctx;
    const start = () => this.request("thread/start", { model, cwd, approvalPolicy: "never", ...this.threadParams() });
    if (this.ctx.sideChat) {
      const config = obj((await this.request("config/read", { cwd })).config);
      const servers = Object.keys(obj(config.mcp_servers));
      return this.request(this.ctx.sideChat.fork ? "thread/fork" : "thread/resume", {
        threadId: resumeSessionId,
        model,
        cwd,
        approvalPolicy: "never",
        sandbox: "read-only",
        excludeTurns: true,
        developerInstructions: this.ctx.guidance.join("\n\n"),
        config: { mcp_servers: Object.fromEntries(servers.map((name) => [name, { enabled: false }])) },
      });
    }
    if (!resumeSessionId) return start();
    try {
      return await this.request("thread/resume", { threadId: resumeSessionId, model, cwd, approvalPolicy: "never", excludeTurns: true, ...this.threadParams() });
    } catch (e) {
      if (!/not found|does not exist|no such thread|no rollout/i.test((e as Error).message)) throw e;
      return start();
    }
  }

  private line(l: string) {
    const m = parseLine(l);
    if (!m) return;
    // A request from Codex (an approval, an elicitation) shares the id space with our own: answer it, never match it to ours.
    if (m.id !== undefined && typeof m.method === "string") return this.serverRequest(m);
    if (typeof m.id === "number") return this.response(m.id, m);
    const p = obj(m.params);
    const sideTurn = this.side.get(text(p.threadId));
    if (sideTurn) return this.sideNotification(sideTurn, m.method, p);
    if (p.threadId !== undefined && this.sessionId && p.threadId !== this.sessionId) return; // a subagent's thread: its parent's items say enough
    this.notification(text(m.method), p);
  }

  private notification(method: string, p: Json) {
    switch (method) {
      case "account/updated":
        if (this.ready && p.authMode !== "chatgpt" && p.authMode !== "chatgptAuthTokens") {
          this.ctx.host.onIssue(`Codex lost its ChatGPT sign-in. ${signInHelp(this.ctx.bridge.local)}`);
          this.proc!.kill();
        }
        return;
      case "item/agentMessage/delta": {
        const delta = text(p.delta);
        if (delta) this.out.delta(delta);
        return;
      }
      case "item/started":
        return this.itemStarted(obj(p.item));
      case "item/completed":
        return this.itemCompleted(obj(p.item));
      case "turn/plan/updated":
        return this.plan(p);
      case "thread/compacted":
        this.briefed = false; // the briefing went with the compacted history: the next turn gets it again
        return;
      case "thread/tokenUsage/updated": {
        const total = this.usage.note(p.tokenUsage);
        if (total) this.spent(total);
        return;
      }
      case "turn/started":
        this.turnId = text(obj(p.turn).id) || this.turnId;
        if (!this.startedAt) this.startedAt = Date.now();
        return;
      case "turn/completed": {
        const turn = obj(p.turn);
        this.turnId = null;
        void this.endTurn({
          failed: turn.status !== "completed",
          text: text(obj(turn.error).message) || text(turn.status),
          durationMs: typeof turn.durationMs === "number" ? turn.durationMs : undefined,
        });
        this.usage.endTurn();
        return;
      }
    }
  }

  /** Nobody is here to approve anything (approvals are off, so these should not come): decline, so the turn goes on. */
  private serverRequest(m: Json) {
    const method = text(m.method);
    if (method === "account/chatgptAuthTokens/refresh") return void this.refreshAuth(m.id);
    const decision =
      method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval"
        ? "decline"
        : method === "applyPatchApproval" || method === "execCommandApproval"
          ? "denied"
          : null;
    void this.proc!.write(decision ? { id: m.id, result: { decision } } : { id: m.id, error: { code: -32601, message: "Unsupported request: this is an unattended sandbox" } }).catch(() => {});
  }

  /** Codex's access token was refused: a fresh one from the server (Dorks' sign-in, refreshed on the owner's computer). */
  private async refreshAuth(id: unknown) {
    try {
      if (!this.auth) throw new Error("no sign-in to refresh");
      const auth = await this.ctx.backend.codexToken();
      this.ctx.redactor.add(auth.accessToken);
      this.ctx.configure.codexAuth = auth; // a restart on this configure signs in with the newest token
      await this.proc!.write({ id, result: { accessToken: auth.accessToken, chatgptAccountId: auth.accountId, chatgptPlanType: auth.planType } });
    } catch (e) {
      this.ctx.log("codex: could not refresh the ChatGPT sign-in:", errTag(e));
      await this.proc!.write({ id, error: { code: -32603, message: "The ChatGPT sign-in could not be refreshed" } }).catch(() => {});
    }
  }

  /** A reply to one of our requests. */
  private response(id: number, m: Json) {
    const pending = this.requests.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.requests.delete(id);
    if (m.error) pending.reject(new Error(text(obj(m.error).message) || "Codex request failed"));
    else pending.resolve(obj(m.result));
  }

  private sideNotification(sideTurn: { text: string; done: (text: string | null) => void }, method: unknown, p: Json) {
    const it = obj(p.item);
    if (method === "item/completed" && it.type === "agentMessage") sideTurn.text = text(it.text);
    if (method === "turn/completed") sideTurn.done(obj(p.turn).status === "completed" ? sideTurn.text : null);
  }

  private showCalls(item: Json) {
    for (const call of codexToolCalls(item)) {
      if (this.shown.has(call.id)) continue;
      this.shown.add(call.id);
      this.out.toolUse(call);
    }
  }

  private itemStarted(item: Json) {
    const id = text(item.id);
    if (!id) return;
    if (item.type === "agentMessage") this.out.messageStart(id);
    this.showCalls(item);
  }

  private itemCompleted(item: Json) {
    const id = text(item.id);
    if (!id) return;
    if (item.type === "agentMessage" && text(item.text)) this.out.text(id, text(item.text));
    if (item.type === "contextCompaction") this.briefed = false;
    const calls = codexToolCalls(item);
    if (!calls.length) return;
    this.showCalls(item); // a file change may name its files only once applied
    const { output, failed } = toolResult(item);
    for (const call of calls) {
      if (this.shown.has(`${call.id}:done`)) continue;
      this.shown.add(`${call.id}:done`);
      this.out.toolResult(call.id, failed, output);
    }
    if (item.type === "commandExecution" && !failed) this.ctx.host.onShell(text(item.command), text(item.aggregatedOutput), text(item.cwd) || undefined);
  }

  /** Each plan update as one finished to-do call, so the thread keeps one card with the latest list. */
  private plan(p: Json) {
    const id = `plan:${text(p.turnId) || this.turnId || "turn"}:${Date.now()}`;
    const steps = (Array.isArray(p.plan) ? p.plan : []).slice(0, 50).map((s) => ({ content: clip(text(obj(s).step)), status: todoStatus(text(obj(s).status)) }) as const);
    this.out.toolUse({ id, ...tool.todos(steps) });
    this.out.toolResult(id, false, "plan updated");
  }

  /**
   * A message as Codex input: a `/skill` invokes that skill (as the first word, or named later in the text, which stays as written),
   * and attached images go as images (Codex takes data URLs).
   */
  private async input(message: string): Promise<Json[]> {
    const slash = SLASH.exec(message.trim());
    const skill = slash ? this.skills.get(slash[1]!) : undefined;
    if (slash && skill) {
      const rest = slash[2]?.trim() || `Use the ${slash[1]} skill.`;
      return [{ type: "skill", name: slash[1], path: skill }, ...(await this.input(rest))];
    }
    const named = [...new Set([...message.matchAll(INLINE_SLASH)].map((m) => m[1]!))].filter((n) => this.skills.has(n));
    const skills: Json[] = named.map((name) => ({ type: "skill", name, path: this.skills.get(name) }));
    return [...skills, ...(await this.content(message))];
  }

  private async content(message: string): Promise<Json[]> {
    const content = await userContent(message, (id) => this.ctx.backend.getImage(id));
    if (typeof content === "string") return [{ type: "text", text: content, text_elements: [] }];
    return content.map((raw) => {
      const b = obj(raw);
      if (b.type === "image") {
        const src = obj(b.source);
        return { type: "image", url: `data:${text(src.media_type)};base64,${text(src.data)}` };
      }
      return { type: "text", text: text(b.text), text_elements: [] };
    });
  }

  protected async startTurn(message: string, briefing: string | null) {
    try {
      const account = await this.request("account/read", { refreshToken: false });
      if (obj(account.account).type !== "chatgpt") {
        this.ctx.host.onIssue(`Codex lost its ChatGPT sign-in. ${signInHelp(this.ctx.bridge.local)}`);
        this.proc!.kill();
        return;
      }
      await this.skillsListed;
      const input = await this.input(message);
      // Its own input item ahead of the message, so a `/skill` message still reads as one.
      if (briefing) input.unshift({ type: "text", text: systemReminder(briefing), text_elements: [] });
      const r = await this.request("turn/start", {
        threadId: this.sessionId,
        input,
        cwd: this.ctx.cwd,
        model: this.model.model,
        effort: this.model.effort,
        approvalPolicy: "never",
        sandboxPolicy: this.ctx.sideChat ? { type: "readOnly" } : { type: "externalSandbox", networkAccess: "enabled" },
      });
      if (this.current !== null) this.turnId = text(obj(r.turn).id) || this.turnId;
    } catch {
      if (this.alive) this.ctx.host.onIssue("Codex could not start the turn. Check ChatGPT access and plan limits before retrying.");
      this.proc!.kill();
    }
  }

  /** Into the running turn (`turn/steer`, read at Codex's next step); not once it has ended. */
  protected async steer(message: string) {
    const turnId = this.turnId;
    if (!turnId) return false;
    await this.request("turn/steer", { threadId: this.sessionId, input: await this.input(message), expectedTurnId: turnId });
    return true;
  }

  /**
   * One turn on a throwaway (ephemeral) thread with the account's lightest model (or this dork's model at its lowest effort),
   * read-only and without approvals: the title and the verify judge. Its events stay out of the transcript. Resolves to the reply,
   * or null when the turn did not complete in time.
   */
  async oneShot(prompt: string, timeoutMs = 45_000): Promise<string | null> {
    if (!this.ready) throw new Error("Codex is not ready");
    const own = this.model;
    const pick = lightCodexModel(this.models) ?? { model: own.model, effort: lowestEffort(this.models.get(own.model) ?? [own.effort]) };
    const started = await this.request("thread/start", { model: pick.model, cwd: this.ctx.cwd, approvalPolicy: "never", ephemeral: true });
    const threadId = text(obj(started.thread).id);
    if (!threadId) throw new Error("Codex did not return a thread");
    return new Promise<string | null>((resolve, reject) => {
      const timer = setTimeout(() => finish(null), timeoutMs);
      const finish = (v: string | null) => {
        clearTimeout(timer);
        this.side.delete(threadId);
        resolve(v);
      };
      this.side.set(threadId, { text: "", done: finish });
      this.request("turn/start", {
        threadId,
        input: [{ type: "text", text: prompt, text_elements: [] }],
        cwd: this.ctx.cwd,
        model: pick.model,
        effort: pick.effort,
        approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly" },
      }).catch((e) => {
        clearTimeout(timer);
        this.side.delete(threadId);
        reject(e);
      });
    });
  }

  protected async stopTurn() {
    if (this.current !== null) await this.starting;
    if (this.turnId) await this.request("turn/interrupt", { threadId: this.sessionId, turnId: this.turnId });
  }

  private finish(code: number | null) {
    for (const pending of this.requests.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Codex exited"));
    }
    this.requests.clear();
    this.exitWith(code);
  }
}

export const codex: AgentProvider = {
  capabilities: CAPABILITIES,
  create(ctx) {
    if (ctx.configure.codexAuth) ctx.redactor.add(ctx.configure.codexAuth.accessToken);
    return new CodexAgent(ctx);
  },
};
