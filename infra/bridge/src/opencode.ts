import { randomBytes } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AgentProcess, plainModels, type AgentCapabilities, type AgentContext, type AgentProvider } from "./agent";
import { obj, str as text, type Json } from "./json";
import { errTag } from "./redact";
import { repoSkillDirs } from "./skills";
import { clip, tool, type Tool, type ToolCall } from "./transcript";
import { systemReminder, TurnRunner } from "./turn-runner";

/** "provider/model", the form OpenCode names a model in (`opencode/deepseek-v4.1-flash`, `deepseek/deepseek-chat`). */
const MODEL = /^[a-zA-Z0-9._-]{1,64}\/[a-zA-Z0-9._:[\]/-]{1,128}$/;

/** `${NAME}` references (Claude Code's form) as OpenCode's `{env:NAME}`. */
const envRefs = (v: string) => v.replace(/\$\{([A-Z0-9_]+)\}/g, "{env:$1}");
const mapValues = (v: unknown) => Object.fromEntries(Object.entries(obj(v)).map(([k, x]) => [k, envRefs(text(x))]));

/**
 * OpenCode's plugin that hides secure inputs in what every tool returns (its `tool.execute.after` hook, as Claude Code's PostToolUse):
 * the output goes to the bridge (`secret.scrub`, inputs.ts) and comes back with each held value as [redacted]. When the bridge does not
 * answer, the output is withheld rather than shown unchecked.
 */
export function openCodePlugin(sock: string) {
  return `// Written by the dorks bridge: secure inputs never reach the model in a tool's output.
import { connect } from "node:net";
const SOCK = ${JSON.stringify(sock)};
const scrub = (output) =>
  new Promise((resolve) => {
    const s = connect(SOCK);
    let out = "";
    const timer = setTimeout(() => (s.destroy(), resolve(null)), 15000);
    s.setEncoding("utf8");
    s.on("connect", () => s.end(JSON.stringify({ method: "secret.scrub", params: { output } }) + "\\n"));
    s.on("data", (d) => (out += d));
    s.on("error", () => (clearTimeout(timer), resolve(null)));
    s.on("close", () => {
      clearTimeout(timer);
      try {
        const r = JSON.parse(out);
        resolve(r && r.ok === true ? r.result : null);
      } catch {
        resolve(null);
      }
    });
  });
export const DorksSecureInputs = async () => ({
  "tool.execute.after": async (_input, output) => {
    const r = await scrub({ title: output.title, output: output.output, metadata: output.metadata });
    if (!r) {
      output.output = "[dorks could not check this output for secure inputs, so it is hidden]";
      output.metadata = {};
      return;
    }
    if (r.changed) Object.assign(output, r.output);
  },
});
`;
}

/** The config OpenCode runs with: no prompts, the dorks MCP server and the owner's, the shared skills, the secure-input plugin. No secrets: values are references. */
export function openCodeConfig(o: { self: [string, string]; sock: string; userMcp: Record<string, unknown>; skillsDir: string; extraSkillDirs?: readonly string[]; model?: string; plugin?: string }) {
  const mcp: Json = {};
  for (const [name, raw] of Object.entries(o.userMcp)) {
    const s = obj(raw);
    if (s.type === "http") mcp[name] = { type: "remote", url: envRefs(text(s.url)), headers: mapValues(s.headers), oauth: false };
    else if (s.type === "stdio") mcp[name] = { type: "local", command: [text(s.command), ...(Array.isArray(s.args) ? s.args.map(text) : [])], environment: mapValues(s.env) };
  }
  mcp.dorks = { type: "local", command: [o.self[0], o.self[1], "dorks", "mcp"], environment: { DORKS_SOCK: o.sock } };
  return {
    $schema: "https://opencode.ai/config.json",
    // Nobody can answer a permission prompt in an unattended box (the Claude equivalent is bypassPermissions).
    permission: "allow",
    share: "disabled",
    autoupdate: false,
    skills: { paths: [...new Set([o.skillsDir, ...(o.extraSkillDirs ?? [])])] },
    mcp,
    ...(o.plugin ? { plugin: [`file://${o.plugin}`] } : {}),
    ...(o.model ? { model: o.model } : {}),
  };
}

const todoStatus = (s: string) => (s === "in_progress" ? "in_progress" : s === "completed" || s === "cancelled" ? "completed" : "pending");

/** OpenCode's built-in tools in Claude Code's vocabulary. */
const TOOLS: Record<string, (input: Json) => Tool> = {
  bash: (i) => tool.shell(text(i.command)),
  read: (i) => tool.read(text(i.filePath)),
  write: (i) => tool.write(text(i.filePath), text(i.content)),
  edit: (i) => tool.edit(text(i.filePath), text(i.oldString), text(i.newString)),
  glob: (i) => tool.glob(text(i.pattern), text(i.path) || undefined),
  grep: (i) => tool.grep(text(i.pattern), text(i.path) || undefined),
  webfetch: (i) => tool.webFetch(text(i.url)),
  websearch: (i) => tool.webSearch(text(i.query)),
  task: (i) => tool.agent(text(i.description) || text(i.prompt)),
  todowrite: (i) => tool.todos((Array.isArray(i.todos) ? i.todos : []).slice(0, 50).map((t) => ({ content: text(obj(t).content), status: todoStatus(text(obj(t).status)) }))),
};

/** An OpenCode tool call in Claude Code's vocabulary: a built-in tool, an MCP server's (which it names `<server>_<tool>`), else its own name. */
export function openCodeToolCall(id: string, name: string, input: Json, mcpServers: string[], title = ""): ToolCall {
  if (Object.hasOwn(TOOLS, name)) return { id, ...TOOLS[name]!(input) };
  const server = mcpServers.find((s) => name.startsWith(`${s}_`));
  if (server) return { id, ...tool.mcp(server, name.slice(server.length + 1), input) };
  return { id, ...tool.other(name, text(input.command) || text(input.filePath) || text(input.pattern) || text(input.url) || text(input.description) || title) };
}

const CAPABILITIES: AgentCapabilities = { images: false, steering: false, verifyGate: false };

/** The OpenCode harness (`opencode serve`, its HTTP API and event stream). */
export class OpenCodeAgent extends TurnRunner {
  private stdout = "";
  private base = "";
  private auth: string;
  private events = new AbortController();
  private turnError = "";
  private warned = false;
  private roles = new Map<string, string>();
  private started = new Set<string>();
  private parts = new Map<string, Json>();
  private shown = new Set<string>();
  private mcpServers: string[];
  /** Side sessions (one-shot turns such as the title): their events never reach the transcript. */
  private side = new Map<string, { texts: Map<string, string>; done: (text: string | null) => void }>();
  protected endsWithStdin = false;

  constructor(ctx: AgentContext) {
    super(ctx, "OpenCode", CAPABILITIES);
    this.mcpServers = [...Object.keys(ctx.userMcp), "dorks"];
    const password = randomBytes(24).toString("base64url");
    ctx.redactor.add(password);
    this.auth = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
    const config = join(ctx.bridge.stateDir, ctx.sideChat ? "opencode-side-chat.json" : "opencode.json");
    const plugin = join(ctx.bridge.stateDir, "opencode-secure-inputs.js");
    if (!ctx.sideChat) {
      writeFileSync(plugin, openCodePlugin(ctx.sock));
      chmodSync(plugin, 0o644);
    }
    const settings = ctx.sideChat
      ? { permission: "deny", share: "disabled", autoupdate: false }
      : openCodeConfig({ ...ctx, extraSkillDirs: repoSkillDirs(ctx.cwd), model: ctx.configure.model, plugin });
    writeFileSync(config, JSON.stringify(settings, null, 2) + "\n");
    chmodSync(config, 0o644); // the agent's user reads it; references only, no values
    const env: NodeJS.ProcessEnv = { ...ctx.env, OPENCODE_CONFIG: config, OPENCODE_SERVER_PASSWORD: password, OPENCODE_DISABLE_AUTOUPDATE: "1" };
    if (ctx.sideChat) env.OPENCODE_CONFIG_CONTENT = JSON.stringify(settings);
    delete env.CLAUDE_CODE_OAUTH_TOKEN;
    this.proc = new AgentProcess({
      name: "OpenCode",
      bin: "opencode",
      args: ["serve", "--hostname", "127.0.0.1", "--port", "0"],
      cwd: ctx.cwd,
      env,
      runAs: ctx.runAs,
      log: ctx.log,
      onStdout: (s) => this.listening(s),
      onClose: (code) => this.finish(code),
    });
  }

  private get model() {
    return this.ctx.configure.model;
  }

  /** `opencode server listening on http://127.0.0.1:<port>` on stdout: the address, then the session. */
  private listening(chunk: string) {
    if (this.base) return;
    this.stdout = (this.stdout + chunk).slice(-4096);
    const m = /listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(this.stdout);
    if (!m) return;
    this.base = m[1]!;
    void this.open().catch((e) => {
      if (!this.alive) return;
      this.ctx.log("opencode: could not open the session:", errTag(e));
      this.ctx.host.onIssue("OpenCode could not start a session. Check its provider key (a shared secret such as OPENCODE_API_KEY or DEEPSEEK_API_KEY) and the model, then retry.");
      this.proc!.kill();
    });
  }

  private async api(method: string, path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
    const url = `${this.base}${path}${path.includes("?") ? "&" : "?"}directory=${encodeURIComponent(this.ctx.cwd)}`;
    const r = await fetch(url, {
      method,
      headers: { authorization: this.auth, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const raw = await r.text();
    let parsed: unknown = raw;
    try {
      parsed = raw ? JSON.parse(raw) : null;
    } catch {}
    if (r.status >= 400) throw new Error(`${method} ${path.split("?")[0]} ${r.status}`);
    return { status: r.status, body: parsed };
  }

  private async open() {
    void this.subscribe();
    const providers = obj((await this.api("GET", "/config/providers")).body);
    const models = (Array.isArray(providers.providers) ? providers.providers : []).flatMap((p) => Object.keys(obj(obj(p).models)).map((m) => `${text(obj(p).id)}/${m}`));
    const listed = models.filter((m) => MODEL.test(m)).slice(0, 200);
    this.ctx.host.control(plainModels(listed.slice(0, 100).map((model) => ({ model, name: model.slice(model.indexOf("/") + 1).slice(0, 80) }))));
    if (this.model && !listed.includes(this.model)) {
      this.ctx.host.onIssue(`${this.model} is not available to OpenCode here. Add its provider key as a shared secret, or choose another model shown in the thread. No other model was selected.`);
      this.proc!.kill();
      return;
    }
    this.sessionId = await this.session();
    this.out.init(this.sessionId);
    this.markReady();
    void this.pump();
  }

  /** Resumes the saved session when OpenCode still has it (its storage lives in the box's home), else starts one. */
  private async session(): Promise<string> {
    const resume = this.ctx.resumeSessionId;
    if (this.ctx.sideChat?.fork) {
      const id = text(obj((await this.api("POST", `/session/${encodeURIComponent(resume ?? "")}/fork`, {})).body).id);
      if (!id) throw new Error("OpenCode did not return a fork");
      return id;
    }
    if (resume) {
      try {
        await this.api("GET", `/session/${encodeURIComponent(resume)}`);
        this.briefed = true; // its first turn already had the briefing
        return resume;
      } catch {
        if (this.ctx.sideChat) throw new Error("Side chat history could not be loaded");
        this.ctx.log("opencode: saved session not found, starting a fresh one");
      }
    }
    const id = text(obj((await this.api("POST", "/session", { title: "dork" })).body).id);
    if (!id) throw new Error("OpenCode did not return a session");
    return id;
  }

  /** The server's event stream (server-sent events). Losing it loses the transcript, so the agent exits and is restarted. */
  private async subscribe() {
    try {
      const r = await fetch(`${this.base}/event?directory=${encodeURIComponent(this.ctx.cwd)}`, { headers: { authorization: this.auth }, signal: this.events.signal });
      if (!r.ok || !r.body) throw new Error(`event stream ${r.status}`);
      const decoder = new TextDecoder();
      let buf = "";
      for await (const chunk of r.body as AsyncIterable<Uint8Array>) {
        buf += decoder.decode(chunk, { stream: true });
        let end: number;
        while ((end = buf.indexOf("\n\n")) !== -1) {
          const data = buf
            .slice(0, end)
            .split("\n")
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trimStart())
            .join("\n");
          buf = buf.slice(end + 2);
          if (!data) continue;
          try {
            this.event(obj(JSON.parse(data)));
          } catch (e) {
            this.ctx.log("opencode: bad event:", errTag(e));
          }
        }
      }
      throw new Error("event stream ended");
    } catch (e) {
      if (!this.alive) return;
      this.ctx.log("opencode: lost the event stream:", errTag(e));
      this.proc!.kill();
    }
  }

  private event(e: Json) {
    const p = obj(e.properties);
    const part = obj(p.part);
    const info = obj(p.info);
    const sid = text(p.sessionID) || text(part.sessionID) || text(info.sessionID);
    const sideTurn = this.side.get(sid);
    if (sideTurn) return this.sideEvent(sideTurn, e.type, p);
    if (!sid || sid !== this.sessionId) return;
    switch (e.type) {
      case "message.updated":
        if (info.id) this.roles.set(text(info.id), text(info.role));
        if (info.role === "assistant" && obj(info.error).name) this.turnError = errorText(info.error);
        return;
      case "message.part.delta":
        return this.delta(p);
      case "message.part.updated":
        return this.part(part);
      case "session.status":
        return this.status(obj(p.status));
      case "session.error":
        this.turnError = errorText(p.error);
        return;
      case "session.compacted":
        this.briefed = false; // the summary drops the briefing: the next turn carries it again
        return;
      case "session.idle":
        if (this.current !== null) this.complete();
        return;
    }
  }

  private delta(p: Json) {
    const messageId = text(p.messageID);
    if (this.roles.get(messageId) !== "assistant" || text(p.field) !== "text") return;
    const type = text(obj(this.parts.get(text(p.partID))).type);
    if (type && type !== "text") return; // reasoning streams too; only the answer is shown
    const delta = text(p.delta);
    if (!delta) return;
    this.messageStart(messageId);
    this.out.delta(delta);
  }

  private messageStart(messageId: string) {
    if (this.started.has(messageId)) return;
    this.started.add(messageId);
    this.out.messageStart(messageId);
  }

  private part(part: Json) {
    const id = text(part.id);
    if (!id) return;
    this.parts.set(id, part);
    const messageId = text(part.messageID);
    if (this.roles.get(messageId) !== "assistant") return;
    if (part.type === "text" && obj(part.time).end) this.showText(part);
    if (part.type === "tool") this.tool(part);
  }

  private showText(part: Json) {
    const id = text(part.id);
    if (this.shown.has(id) || !text(part.text).trim() || part.synthetic) return;
    this.shown.add(id);
    this.messageStart(text(part.messageID));
    this.out.text(id, text(part.text));
  }

  private tool(part: Json) {
    const id = text(part.callID) || text(part.id);
    const state = obj(part.state);
    const status = text(state.status);
    const name = text(part.tool);
    const input = obj(state.input);
    if (status === "pending") return; // the input is still streaming
    if (!this.shown.has(id)) {
      this.shown.add(id);
      this.out.toolUse(openCodeToolCall(id, name, input, this.mcpServers, text(state.title)));
    }
    if (status !== "completed" && status !== "error") return;
    if (this.shown.has(`${id}:done`)) return;
    this.shown.add(`${id}:done`);
    const output = text(state.output) || text(state.error);
    this.out.toolResult(id, status === "error", output);
    if (name === "bash" && status === "completed") this.ctx.host.onShell(text(input.command), text(obj(state.metadata).output) || output);
  }

  /** A provider that keeps refusing (a free tier used up, a missing key) retries for hours: say so once and end the turn. */
  private status(s: Json) {
    if (s.type !== "retry" || this.current === null) return;
    const action = obj(s.action);
    const message = clip(this.ctx.redactor.scrub(text(action.message) || text(s.message)));
    if (!this.warned) {
      this.warned = true;
      this.ctx.host.onIssue(`OpenCode's provider refused the request: ${message || "no reason given"}${text(action.link) ? ` (${text(action.link)})` : ""}`);
    }
    if (text(action.reason) || Number(s.attempt) >= 3) {
      this.turnError = message || "the provider refused the request";
      void this.stopTurn().catch((e) => this.ctx.log("opencode: could not stop the refused turn:", errTag(e)));
    }
  }

  private complete() {
    for (const part of this.parts.values()) if (part.type === "text" && this.roles.get(text(part.messageID)) === "assistant") this.showText(part); // a text part the stream never closed
    const error = this.turnError;
    this.turnError = "";
    this.parts.clear();
    void this.endTurn({ failed: !!error, text: error || "completed" });
  }

  protected async startTurn(message: string, briefing: string | null) {
    this.warned = false;
    try {
      const text = briefing ? `${systemReminder(briefing)}\n\n${message}` : message;
      await this.api("POST", `/session/${this.sessionId}/prompt_async`, {
        parts: [{ type: "text", text }],
        system: this.ctx.guidance.join("\n\n"),
        ...(this.ctx.sideChat ? { tools: NO_TOOLS } : {}),
        ...modelRef(this.model),
      });
    } catch (e) {
      this.ctx.log("opencode: could not start the turn:", errTag(e));
      if (this.alive) this.ctx.host.onIssue("OpenCode could not start the turn. Check its provider key and plan limits before retrying.");
      this.proc!.kill();
    }
  }

  private sideEvent(sideTurn: { texts: Map<string, string>; done: (text: string | null) => void }, type: unknown, p: Json) {
    const part = obj(p.part);
    if (type === "message.part.updated" && part.type === "text" && !part.synthetic) sideTurn.texts.set(text(part.id), text(part.text));
    if (type === "session.error") sideTurn.done(null);
    if (type === "session.idle") sideTurn.done([...sideTurn.texts.values()].pop() ?? null);
  }

  /** One turn on a throwaway session with no tools. Its events stay out of the transcript. Resolves to the reply, or null. */
  async oneShot(prompt: string, timeoutMs = 45_000): Promise<string | null> {
    if (!this.ready) throw new Error("OpenCode is not ready");
    const id = text(obj((await this.api("POST", "/session", { title: "title" })).body).id);
    if (!id) throw new Error("OpenCode did not return a session");
    const reply = await new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => finish(null), timeoutMs);
      const finish = (v: string | null) => {
        clearTimeout(timer);
        this.side.delete(id);
        resolve(v);
      };
      this.side.set(id, { texts: new Map(), done: finish });
      this.api("POST", `/session/${id}/prompt_async`, { parts: [{ type: "text", text: prompt }], tools: NO_TOOLS, ...modelRef(this.model) }).catch(() => finish(null));
    });
    void this.api("DELETE", `/session/${id}`).catch(() => {}); // a leftover throwaway session costs nothing
    return reply;
  }

  protected async stopTurn() {
    if (this.sessionId && this.current !== null) await this.api("POST", `/session/${this.sessionId}/abort`);
  }

  stop(graceMs?: number) {
    const done = super.stop(graceMs);
    this.events.abort();
    return done;
  }

  private finish(code: number | null) {
    this.events.abort();
    for (const s of this.side.values()) s.done(null);
    this.exitWith(code);
  }
}

/** A title turn needs no tools; the named ones change things, the wildcard covers the rest where OpenCode honours it. */
const NO_TOOLS = { "*": false, bash: false, edit: false, write: false, patch: false, apply_patch: false, task: false, webfetch: false };

const modelRef = (model?: string) => {
  if (!model) return {};
  const slash = model.indexOf("/");
  return { model: { providerID: model.slice(0, slash), modelID: model.slice(slash + 1) } };
};

function errorText(error: unknown): string {
  const e = obj(error);
  if (e.name === "MessageAbortedError") return "interrupted";
  return text(obj(e.data).message) || text(e.message) || text(e.name) || "OpenCode reported an error";
}

export const opencode: AgentProvider = { capabilities: CAPABILITIES, create: (ctx) => new OpenCodeAgent(ctx) };
