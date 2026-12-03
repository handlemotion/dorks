import { randomUUID } from "node:crypto";
import { agentCommand, agentModelChoice, effortLevel, MAX_AGENT_COMMANDS } from "@dorks/shared";
import { AcpConnection, AcpError } from "./acp";
import { type AgentContext, type AgentProvider } from "./agent";
import { userContent } from "./claude";
import { devinBinary, devinEnvironment, devinMcpServers } from "./devin-config";
import { obj, str, type Json } from "./json";
import { errTag } from "./redact";
import { tool } from "./transcript";
import { TurnRunner } from "./turn-runner";

const CAPABILITIES = { images: true, steering: true, verifyGate: true };
const MID_TURN = "cognition.ai/midTurnPrompts";
const AUTH_ERROR = /log in|sign in|unauthenticated|authentication required/i;
const array = (value: unknown) => (Array.isArray(value) ? value.map(obj) : []);
const textBlock = (text: string) => ({ type: "text", text });

/** The bridge owns turn completion and retries. Devin's ACP server owns the running session and tool execution. */
export class DevinAgent extends TurnRunner {
  private connection?: AcpConnection;
  private bin?: string;
  private env?: NodeJS.ProcessEnv;
  private canSteer = false;
  private sent = false;
  private prompts = 0;
  private result: { reason: string; error?: unknown } | null = null;
  private interrupted = false;
  private turnNumber = 0;
  private message: { id: string; text: string } | null = null;
  private tools = new Map<string, Json>();

  constructor(ctx: AgentContext) {
    super(ctx, "Devin", CAPABILITIES);
    this.briefed = true; // Devin runs the native SessionStart hook.
    void this.open().catch((error: unknown) => {
      if (!this.alive) return;
      ctx.log("devin: could not open ACP session:", errTag(error));
      ctx.host.onIssue(this.actionable(error));
      this.exit({ code: null, pending: this.pending() });
      void this.connection?.process.stop(1_000);
    });
  }

  private async open() {
    this.bin = await devinBinary(this.ctx);
    if (!this.alive) return;
    this.env = devinEnvironment(this.ctx);
    const connection = this.connect(
      [],
      (params) => this.update(params),
      (code) => this.exitWith(code),
    );
    this.connection = connection;
    this.proc = connection.process;
    const init = await connection.initialize();
    if (init.protocolVersion !== 1) throw new Error("Devin did not negotiate ACP v1");
    this.canSteer = obj(obj(init.agentCapabilities)._meta)[MID_TURN] === true;
    const args = { cwd: this.ctx.cwd, mcpServers: devinMcpServers(this.ctx) };
    const resume = this.ctx.resumeSessionId;
    const session = resume
      ? await connection.request("session/load", { ...args, sessionId: resume }).catch((error: unknown) => {
          if (!(error instanceof AcpError) || error.data["cognition.ai/errorKind"] !== "session_not_found") throw error;
          return connection.request("session/new", args);
        })
      : await connection.request("session/new", args);
    this.sessionId = str(session.sessionId) || resume;
    if (!this.sessionId) throw new Error("Devin did not return a session id");
    // Match the bridge's unattended Claude/Codex sessions. Explicit permission requests still get cancelled.
    let config = await connection.request("session/set_config_option", { sessionId: this.sessionId, configId: "mode", value: "bypass" });
    const model = this.ctx.configure.model;
    if (model) config = await connection.request("session/set_config_option", { sessionId: this.sessionId, configId: "model", value: model });
    const effort = this.ctx.configure.effort;
    if (effort) config = await connection.request("session/set_config_option", { sessionId: this.sessionId, configId: "thought_level", value: effort });
    this.out.init(this.sessionId, this.models(config.configOptions ?? session.configOptions) ?? model);
    this.markReady();
    void this.pump();
  }

  private connect(args: string[], update: (params: Json) => void, close: (code: number | null) => void, side = false) {
    const ctx = side ? { ...this.ctx, cwd: this.ctx.bridge.stateDir } : this.ctx;
    return new AcpConnection(ctx, this.bin!, ["acp", "--process-model", "in-process", ...args], side ? devinEnvironment(ctx, true) : this.env!, update, close);
  }

  private actionable(error: unknown) {
    if (!this.bin)
      return this.ctx.bridge.local ? "Install the Devin CLI on this computer, then run `devin auth login`." : "Dorks could not install the official Devin CLI in this box. Retry the session.";
    if ((error instanceof Error && AUTH_ERROR.test(error.message)) || (!this.ctx.bridge.local && !this.ctx.configure.devinCredentials))
      return this.ctx.bridge.local ? "Run `devin auth login` on this computer to connect your Devin account, then retry." : "Update your Devin sign-in in Settings › Connections, then retry.";
    if (error instanceof AcpError && error.message) return this.ctx.redactor.scrub(error.message);
    return "Dorks could not start Devin over ACP. Check the Devin CLI and retry.";
  }

  private async input(message: string) {
    const content = await userContent(message, (id) => this.ctx.backend.getImage(id));
    if (typeof content === "string") return [textBlock(content)];
    return content.map((value) => {
      const block = obj(value);
      const source = obj(block.source);
      return block.type === "image" ? { type: "image", data: str(source.data), mimeType: str(source.media_type) } : textBlock(str(block.text));
    });
  }

  protected async startTurn(message: string) {
    this.interrupted = false;
    this.turnNumber++;
    const prompt = await this.input(message);
    if (!this.alive) return;
    if (this.interrupted) return void this.endTurn({ failed: true, text: "interrupted" });
    this.sent = true;
    await this.prompt(prompt, false);
  }

  protected async steer(message: string) {
    if (!this.canSteer || !this.sent || this.interrupted) return false;
    const turn = this.turnNumber;
    const prompt = await this.input(message);
    if (!this.sent || this.turnNumber !== turn || this.interrupted) return false;
    await this.prompt(prompt, true);
    return true;
  }

  private async prompt(prompt: Awaited<ReturnType<DevinAgent["input"]>>, steering: boolean) {
    // Devin permits concurrent session/prompt and replies to every request at the end of the run.
    this.prompts++;
    const { written, response } = this.connection!.begin("session/prompt", { sessionId: this.sessionId, prompt });
    void response.then(
      (result) => this.promptEnded(str(result.stopReason)),
      (error: unknown) => this.promptEnded("", error),
    );
    // A reply waits for the entire turn. Await only the write so more steers and interrupts can be delivered.
    if (steering) await written;
    else await written.catch(() => {}); // The response handler ends the turn.
  }

  private promptEnded(reason: string, error?: unknown) {
    if (!this.result || error !== undefined) this.result = { reason, error };
    if (--this.prompts > 0) return;
    const result = this.result;
    this.result = null;
    this.finish(result.reason, result.error);
  }

  protected async stopTurn() {
    if (this.current === null) return;
    this.interrupted = true;
    if (this.sent) await this.connection?.send("session/cancel", { sessionId: this.sessionId });
  }

  private finish(reason: string, error?: unknown) {
    this.sent = false;
    this.flushText();
    this.tools.clear();
    if (!this.alive) return;
    const stopped = this.interrupted || reason === "cancelled";
    if (stopped) return void this.endTurn({ failed: true, text: "interrupted" });
    if (error) {
      const issue = this.actionable(error);
      if (error instanceof Error && AUTH_ERROR.test(error.message)) this.ctx.host.onIssue(issue);
      return void this.endTurn({ failed: true, text: issue });
    }
    void this.endTurn({ failed: reason !== "end_turn", text: reason === "end_turn" ? "completed" : `Devin ended the turn: ${reason}` });
  }

  private update(params: Json) {
    if (this.sessionId && params.sessionId !== this.sessionId) return;
    const update = obj(params.update);
    switch (update.sessionUpdate) {
      case "available_commands_update":
        return this.commands(update.availableCommands);
      case "config_option_update": {
        const model = this.models(update.configOptions);
        if (model && this.ready) this.out.init(this.sessionId, model);
        return;
      }
    }
    if (!this.sent) return; // session/load replays old events, which Dorks already stores.
    switch (update.sessionUpdate) {
      case "agent_message_chunk":
        return this.appendText(str(obj(update.content).text));
      case "tool_call":
      case "tool_call_update":
        return this.toolUpdate(update);
      case "plan":
        return this.plan(update.entries);
    }
  }

  private appendText(text: string) {
    if (!text) return;
    if (!this.message) {
      this.message = { id: randomUUID(), text: "" };
      this.out.messageStart(this.message.id);
    }
    this.message.text += text;
    this.out.delta(text);
  }

  private flushText() {
    if (!this.message) return;
    this.out.text(this.message.id, this.message.text);
    this.message = null;
  }

  private toolUpdate(update: Json) {
    const id = str(update.toolCallId);
    if (!id) return;
    const previous = this.tools.get(id);
    if (previous?.status === "completed" || previous?.status === "failed") return;
    const call = { ...previous, ...update };
    const done = call.status === "completed" || call.status === "failed";
    this.tools.set(id, call);
    // The full input and edit diff may arrive on the final update.
    if (!done) return;
    this.flushText();
    const diff = array(call.content).find((c) => c.type === "diff");
    const input = obj(call.rawInput);
    const name = str(input.tool_name) || str(call.title);
    const mapped = this.mapTool(name, call, input, diff);
    this.out.toolUse({ id, ...mapped });
    this.out.toolResult(
      id,
      call.status === "failed",
      array(call.content)
        .map((c) => str(obj(c.content).text))
        .filter(Boolean)
        .join("\n"),
    );
  }

  private mapTool(name: string, call: Json, input: Json, diff: Json | undefined) {
    if (diff) return tool.edit(str(diff.path), str(diff.oldText), str(diff.newText));
    if (call.kind === "execute") return tool.shell(str(input.command) || str(call.title));
    if (call.kind === "read") return tool.read(str(array(call.locations)[0]?.path) || str(call.title));
    if (name.startsWith("mcp__")) return { name, input };
    return tool.other(name || "Devin tool", str(call.title));
  }

  private plan(entries: unknown) {
    this.flushText();
    const id = randomUUID();
    const todos = array(entries).map((e): Parameters<typeof tool.todos>[0][number] => ({
      content: str(e.content),
      status: e.status === "completed" || e.status === "in_progress" ? e.status : "pending",
    }));
    this.out.toolUse({ id, ...tool.todos(todos) });
    this.out.toolResult(id, false, "");
  }

  private commands(value: unknown) {
    const commands = array(value)
      .slice(0, MAX_AGENT_COMMANDS)
      .flatMap((c) => {
        const name = str(c.name);
        if (["login", "logout", "billing"].includes(name)) return [];
        const parsed = agentCommand.safeParse({ name, description: str(c.description).slice(0, 300), argumentHint: str(obj(c.input).hint).slice(0, 200) });
        return parsed.success ? [parsed.data] : [];
      });
    this.ctx.host.control({ t: "agent_commands", commands });
  }

  private models(options: unknown) {
    const config = array(options);
    const model = config.find((c) => c.category === "model");
    if (!model) return undefined;
    const effort = config.find((c) => c.id === "thought_level");
    const levels = array(effort?.options).flatMap(({ value }) => {
      const parsed = effortLevel.safeParse(value);
      return parsed.success ? [parsed.data] : [];
    });
    const currentEffort = effortLevel.safeParse(effort?.currentValue);
    const choices = array(model.options).flatMap((option) => (Array.isArray(option.options) ? array(option.options) : [option]));
    const models = choices.slice(0, 100).flatMap((c) => {
      const parsed = agentModelChoice.safeParse({ model: c.value, name: str(c.name).slice(0, 80), efforts: c.value === model.currentValue ? levels : [] });
      return parsed.success ? [parsed.data] : [];
    });
    if (models.length) this.ctx.host.control({ t: "agent_models", models, effort: currentEffort.data ?? null });
    return str(model.currentValue) || undefined;
  }

  async oneShot(prompt: string, timeoutMs = 45_000): Promise<string | null> {
    if (!this.bin || !this.env || !this.ready) return null;
    let answer = "";
    const connection = this.connect(
      ["--agent-type", "summarizer", "--model", "swe-1.6-fast"],
      ({ update }) => {
        const event = obj(update);
        if (event.sessionUpdate === "agent_message_chunk") answer += str(obj(event.content).text);
      },
      () => {},
      true,
    );
    const timer = setTimeout(() => connection.process.kill("SIGKILL"), timeoutMs);
    try {
      await connection.initialize();
      const session = await connection.request("session/new", { cwd: this.ctx.bridge.stateDir, mcpServers: [], _meta: { "cognition.ai/ephemeral": true } });
      await connection.request("session/prompt", { sessionId: session.sessionId, prompt: [textBlock(prompt)] }, timeoutMs);
      return answer || null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      await connection.process.stop(500);
    }
  }
}

export const devin: AgentProvider = { capabilities: CAPABILITIES, create: (ctx) => new DevinAgent(ctx) };
