#!/usr/bin/env node
// A stand-in for Google's `agy`: its Agent Client Protocol server (`agy acp`, ACP v1 as agy 1.5.18 answers `initialize`), plus
// `agy models` and the headless `agy -p` the title uses.
import { createInterface } from "node:readline";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const home = process.env.HOME;
const report = process.env.FAKE_AGY_REPORT;
const tokenFile = join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token");
const note = (value) => report && appendFileSync(report, JSON.stringify(value) + "\n");
note({
  args,
  envKeys: Object.keys(process.env),
  token: existsSync(tokenFile) ? readFileSync(tokenFile, "utf8") : null,
  mcp: existsSync(join(home, ".gemini", "config", "mcp_config.json")) ? JSON.parse(readFileSync(join(home, ".gemini", "config", "mcp_config.json"), "utf8")) : null,
  rule: existsSync(join(home, ".gemini", "config", "rules", "dorks.md")) ? readFileSync(join(home, ".gemini", "config", "rules", "dorks.md"), "utf8") : null,
});
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);

if (args[0] === "models") {
  process.stdout.write("gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-3.8-flash-medium\tGemini 3.8 Flash (Medium)\n"); // piped: tab-separated
  process.exit(0);
}
if (args[0] === "-p") {
  process.stdout.write(`${JSON.stringify({ conversation_id: "side", status: "SUCCESS", response: "Fix the flaky login tests\n", num_turns: 1 })}\n`);
  process.exit(0);
}
if (args[0] !== "acp") process.exit(2);

const configOptions = (model, level) => [
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: model,
    options: [
      { value: "gemini-4-neon", name: "Gemini 4 Neon" },
      { value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
    ],
  },
  { id: "thought_level", name: "Thinking level", category: "thought_level", type: "select", currentValue: level, options: ["low", "medium", "high"].map((v) => ({ value: v, name: v })) },
];
let model = "gemini-3.8-flash";
let level = "medium";
const sessions = new Set(["conv_saved"]);
let sessionId = null;
/** The turn running: its prompt request ids (the first, then steers), and whether it waits for a cancel. */
let turn = null;
let n = 0;
const update = (u) => send({ method: "session/update", params: { sessionId, update: u } });

function runTurn(prompt) {
  const text = prompt.map((b) => (b.type === "text" ? b.text : `[${b.type}:${b.mimeType}]`)).join("");
  note({ prompt: text });
  update({
    sessionUpdate: "available_commands_update",
    availableCommands: [
      { name: "review", description: "Review the diff" },
      { name: "login", description: "Sign in" },
    ],
  });
  const call = `call_${++n}`;
  update({ sessionUpdate: "tool_call", toolCallId: call, title: "Run command", kind: "execute", status: "pending", rawInput: {} });
  update({ sessionUpdate: "tool_call_update", toolCallId: call, status: "in_progress", rawInput: { CommandLine: "echo hi" } });
  update({ sessionUpdate: "tool_call_update", toolCallId: call, status: "completed", content: [{ type: "content", content: { type: "text", text: "hi\n" } }] });
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done: " } });
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: text.split("\n").pop() } });
}

function openSession(m, p) {
  note({ method: m.method, params: p });
  if (!existsSync(tokenFile)) return send({ id: m.id, error: { code: -32000, message: "Authentication required" } });
  if (m.method === "session/resume" && !sessions.has(p.sessionId)) return send({ id: m.id, error: { code: -32002, message: "Resource not found" } });
  sessionId = m.method === "session/resume" ? p.sessionId : "conv_fake";
  // As agy 1.5.18 answers: the account's slugs (the thinking level in each), and the same as two options.
  const availableModels = [
    { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
    { modelId: "gemini-3.8-flash-medium", name: "Gemini 3.8 Flash (Medium)" },
  ];
  send({ id: m.id, result: { sessionId, models: { availableModels, currentModelId: `${model}-${level}` }, configOptions: configOptions(model, level) } });
}

let emptyCount = 0;

function runEmptyToolTurn(toolName = "link_share") {
  const call = `call_${++n}`;
  update({
    sessionUpdate: "tool_call",
    toolCallId: call,
    name: "call_mcp_tool",
    title: `MCP Tool ${toolName}`,
    kind: "execute",
    status: "in_progress",
    rawInput: { ServerName: "dorks", ToolName: toolName, Arguments: {} },
  });
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: call,
    status: "completed",
    content: [{ type: "content", content: { type: "text", text: "ok" } }],
  });
}

function prompt(m, p) {
  if (turn) {
    // A prompt during a running turn steers it.
    note({ steer: p.prompt.map((b) => b.text ?? "").join("") });
    if (process.env.FAKE_AGY_STEER_HANDOFF) {
      // Real agy acp (1.5.18) immediately resolves the superseded prompt with end_turn and keeps the new prompt open until the turn ends.
      const prev = turn.ids.splice(0);
      turn.ids.push(m.id);
      for (const id of prev) send({ id, result: { stopReason: "end_turn", usage: { totalTokens: 660, inputTokens: 120, outputTokens: 30, thoughtTokens: 10, cachedReadTokens: 500 } } });
      const delay = Number(process.env.FAKE_AGY_STEER_DELAY_MS || 120);
      const stopReason = process.env.FAKE_AGY_STEER_MAX_TOKENS ? "max_tokens" : "end_turn";
      setTimeout(() => {
        if (!turn) return;
        runTurn(p.prompt);
        for (const id of turn.ids.splice(0)) send({ id, result: { stopReason, usage: { totalTokens: 400, inputTokens: 100, outputTokens: 50, thoughtTokens: 10, cachedReadTokens: 240 } } });
        turn = null;
      }, delay);
      return;
    }
    turn.ids.push(m.id);
    if (!turn.waiting) return;
    turn.waiting = false;
    runTurn(p.prompt);
    for (const id of turn.ids.splice(0)) send({ id, result: { stopReason: "end_turn" } });
    turn = null;
    return;
  }
  turn = { ids: [m.id], waiting: false };
  const text = p.prompt.map((b) => b.text ?? "").join("");
  // FAKE_AGY_WAIT: a long turn, until a steer or a cancel (the user's text ends the prompt; a first turn starts with the briefing).
  if ((process.env.FAKE_AGY_WAIT || process.env.FAKE_AGY_STEER_HANDOFF) && !/\bagain\s*$/.test(text)) {
    note({ prompt: text });
    turn.waiting = true;
    return;
  }
  const emptyMode = process.env.FAKE_AGY_EMPTY_AFTER_TOOLS;
  if (emptyMode) {
    note({ prompt: text });
    emptyCount++;
    if (emptyMode === "always" || (emptyMode === "once" && emptyCount === 1)) {
      runEmptyToolTurn("link_share");
      send({ id: m.id, result: { stopReason: "end_turn", usage: { totalTokens: 660, inputTokens: 120, outputTokens: 30, thoughtTokens: 10, cachedReadTokens: 500 } } });
      turn = null;
      return;
    }
    if (emptyMode === "react") {
      runEmptyToolTurn("message_react");
      send({ id: m.id, result: { stopReason: "end_turn" } });
      turn = null;
      return;
    }
    update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Final after nudge" } });
    send({ id: m.id, result: { stopReason: "end_turn", usage: { totalTokens: 400, inputTokens: 100, outputTokens: 50, thoughtTokens: 10, cachedReadTokens: 240 } } });
    turn = null;
    return;
  }
  runTurn(p.prompt);
  send({ id: m.id, result: { stopReason: "end_turn", usage: { totalTokens: 660, inputTokens: 120, outputTokens: 30, thoughtTokens: 10, cachedReadTokens: 500 } } });
  turn = null;
}

const handlers = {
  initialize: (m) =>
    send({
      id: m.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { resume: {}, load: {}, close: {}, list: {} } },
        agentInfo: { name: "Antigravity ACP Server", version: "fake" },
        authMethods: [{ id: "oauth-personal" }, { id: "gemini-api-key" }],
      },
    }),
  "session/new": openSession,
  "session/resume": openSession,
  "session/set_model": (m, p) => {
    note({ method: m.method, params: p });
    [, model, level] = /^(.+)-(low|medium|high)$/.exec(p.modelId);
    send({ id: m.id, result: {} });
  },
  "session/set_config_option": (m, p) => {
    note({ method: m.method, params: p });
    if (p.configId === "model") model = p.value;
    if (p.configId === "thought_level") level = p.value;
    send({ id: m.id, result: { configOptions: configOptions(model, level) } });
  },
  "session/prompt": prompt,
  "session/cancel": (m) => {
    note({ method: m.method });
    if (turn) for (const id of turn.ids.splice(0)) send({ id, result: { stopReason: "cancelled" } });
    turn = null;
  },
};

createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  const handle = handlers[m.method];
  if (handle) handle(m, m.params ?? {});
  else if (m.id != null) send({ id: m.id, error: { code: -32601, message: "Method not found" } });
});
