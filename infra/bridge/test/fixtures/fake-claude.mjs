#!/usr/bin/env node
// A stand-in for the Claude Code CLI in headless streaming mode (`-p --input-format stream-json --output-format stream-json
// --verbose --include-partial-messages`). Its events mirror the shapes the real CLI emits (checked against the Agent SDK types and a
// live unauthenticated run of v2.1.293; no paid session was recorded): per user
// turn a state change, init (once per process), message_start, text deltas, a full assistant message with a tool_use, the
// tool_result, a result and an idle state change. Interrupts, `--resume` and EOF behave like the real CLI. A message written mid-turn
// with `priority: "now"` and a human origin is read by the running turn (its result answers both); any other waits for the turn to end
// (the real CLI reads it at the next tool call), so it shows up as the next turn here.
//
// Test hooks (all via the child env, so they only exist when a test sets them):
//   FAKE_CLAUDE_DELTAS / FAKE_CLAUDE_GAP_MS   text deltas per turn / gap between them (defaults 40 / 40)
//   FAKE_CLAUDE_REPORT=<file>                 at startup, write {argv, cwd, envKeys, env} as JSON
//   message text "crash"      -> exit(3) mid-turn;   "permission" -> ask the host for permission and report the answer
//   message text "die"        -> SIGKILL itself mid-turn, like the kernel's OOM killer would;   "hang" -> start the turn and write nothing more
//   FAKE_CLAUDE_DIE=always    every turn dies that way, so a restarted turn dies again
//   message text "noise"      -> emit events the bridge must not forward
//   message text "agents"     -> start subagents whose own calls carry `parent_tool_use_id`, over ~16s, and one in the background
//   message text "background" -> only the background one. It outlives the turn: `system/task_*` lines (shapes read from the
//                                v2.1.332 binary) report its progress every 5s for ~30s, then it finishes and starts a turn of its own
//   message text "background command" -> a Bash command run in the background, as v2.1.336 does: a Stop leaves it running, it
//                                finishes after FAKE_CLAUDE_TASK_MS (default 1500) and starts a turn of its own; `stop_task` ends it
//                                with a "stopped" notification and no turn
//   FAKE_CLAUDE_NO_SESSION=start|message   with --resume: behave like the real CLI for an unknown session id ("No conversation found", exit 1)
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

const argv = process.argv.slice(2);
const resume = argv.includes("--resume") ? argv[argv.indexOf("--resume") + 1] : null;
// Like the real CLI's `initialize` answer: aliases with the full id they resolve to and the efforts they support.
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const MODELS = [
  { value: "default", resolvedModel: "fake-opus-1", displayName: "Default (recommended)", description: "Fake Opus 1", supportsEffort: true, supportedEffortLevels: EFFORTS },
  { value: "opus", resolvedModel: "fake-opus-1", displayName: "Fake Opus 1", description: "The thorough one", supportsEffort: true, supportedEffortLevels: EFFORTS },
  { value: "haiku", resolvedModel: "fake-haiku-1", displayName: "Fake Haiku 1", description: "The quick one", supportsEffort: true, supportedEffortLevels: EFFORTS },
];
const modelArg = argv.includes("--model") ? argv[argv.indexOf("--model") + 1] : "default";
const model = MODELS.find((m) => m.value === modelArg)?.resolvedModel ?? modelArg;
const sessionId = resume ?? randomUUID();
const DELTAS = Number(process.env.FAKE_CLAUDE_DELTAS ?? 40);
const GAP = Number(process.env.FAKE_CLAUDE_GAP_MS ?? 40);
if (process.env.FAKE_CLAUDE_REPORT) writeFileSync(process.env.FAKE_CLAUDE_REPORT, JSON.stringify({ argv, cwd: process.cwd(), envKeys: Object.keys(process.env), env: process.env, pid: process.pid }));

const out = (o) => process.stdout.write(`${JSON.stringify({ ...o, session_id: sessionId })}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// like the real CLI: <config dir>/projects/<encoded cwd>/<session>.jsonl (the bridge only resumes sessions it finds there)
const transcript = join(process.env.CLAUDE_CONFIG_DIR || join(process.env.HOME || "/tmp", ".claude"), "projects", "-fake");
mkdirSync(transcript, { recursive: true });
const record = (o) => appendFileSync(join(transcript, `${sessionId}.jsonl`), `${JSON.stringify(o)}\n`);

if (resume && process.env.FAKE_CLAUDE_NO_SESSION === "start") {
  out({ type: "result", subtype: "error_during_execution", is_error: true, duration_ms: 0, result: `No conversation found with session ID: ${resume}` });
  process.stderr.write(`No conversation found with session ID: ${resume}\n`);
  process.exit(1);
}
let inited = false;
let turn = 0;
let aborted = false;
let busy = false;
const queue = [];
let readNow = []; // messages the running turn took in mid-turn
const pendingControl = new Map();

async function runTurn(text) {
  if (resume && process.env.FAKE_CLAUDE_NO_SESSION === "message") {
    out({ type: "system", subtype: "session_state_changed", state: "running", uuid: randomUUID() });
    out({ type: "result", subtype: "error_during_execution", is_error: true, duration_ms: 0, result: `No conversation found with session ID: ${resume}` });
    process.exit(1);
  }
  busy = true;
  aborted = false;
  readNow = [];
  const n = ++turn;
  const mid = `msg_fake_${randomUUID().slice(0, 8)}_${n}`; // unique across restarts, like real message ids
  const tid = `toolu_fake_${n}`;
  record({ type: "user", text });
  out({ type: "system", subtype: "session_state_changed", state: "running", uuid: randomUUID() });
  if (!inited) {
    inited = true;
    out({
      type: "system",
      subtype: "init",
      cwd: process.cwd(),
      tools: ["Bash", "Read", "Edit"],
      mcp_servers: [],
      model,
      permissionMode: "bypassPermissions",
      apiKeySource: "none",
      uuid: randomUUID(),
    });
  }
  out({ type: "system", subtype: "status", status: "requesting", uuid: randomUUID() });
  out({
    type: "stream_event",
    event: { type: "message_start", message: { id: mid, role: "assistant", content: [], usage: { input_tokens: 3, output_tokens: 1 } } },
    parent_tool_use_id: null,
    uuid: randomUUID(),
  });
  out({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, parent_tool_use_id: null, uuid: randomUUID() });
  if (text === "crash") process.exit(3);
  if (text === "die" || process.env.FAKE_CLAUDE_DIE === "always") process.kill(process.pid, "SIGKILL");
  if (text === "hang") await new Promise(() => {});
  if (text === "stderr-echo") {
    // a CLI that dumps its env to stderr on a fatal error: the bridge must neither log nor forward the secrets
    process.stderr.write(`echo-marker ${process.env.CLAUDE_CODE_OAUTH_TOKEN} ${process.env.CF_TOKEN}\n`);
    process.exit(1);
  }
  if (text === "noise") out({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "hmm" } }, parent_tool_use_id: null });
  if (text === "permission") {
    const rid = randomUUID();
    const answer = new Promise((r) => pendingControl.set(rid, r));
    out({ type: "control_request", request_id: rid, request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "rm -rf /" }, tool_use_id: "toolu_perm" } });
    const res = await answer;
    out({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `permission:${res?.behavior}` } }, parent_tool_use_id: null });
  }
  if (text === "agents") await subagents(mid);
  if (text === "background") background(mid);
  if (text === "background command") backgroundCommand(mid);
  for (let i = 0; i < DELTAS && !aborted; i++) {
    out({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: `w${i} ` } }, parent_tool_use_id: null, uuid: randomUUID() });
    await sleep(GAP);
  }
  if (aborted) {
    out({ type: "result", subtype: "error_during_execution", is_error: true, duration_ms: 5, result: "interrupted", terminal_reason: "aborted_streaming", uuid: randomUUID() });
  } else {
    out({ type: "stream_event", event: { type: "content_block_stop", index: 0 }, parent_tool_use_id: null });
    out({
      type: "assistant",
      message: {
        id: mid,
        type: "message",
        role: "assistant",
        model,
        content: [
          { type: "text", text: `Done: ${text}` },
          { type: "tool_use", id: tid, name: "Bash", input: { command: "git push", description: "push" } },
        ],
        stop_reason: "tool_use",
        usage: { input_tokens: 3, output_tokens: 9 },
      },
      parent_tool_use_id: null,
      uuid: randomUUID(),
    });
    out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: tid, content: "ok" }] }, parent_tool_use_id: null, uuid: randomUUID() });
    // The final answer: a text-only message after the last tool call.
    out({
      type: "assistant",
      message: {
        id: `${mid}_final`,
        type: "message",
        role: "assistant",
        model,
        content: [{ type: "text", text: `Finished: ${text}. Pushed the branch; nothing else is pending.` }],
        stop_reason: "end_turn",
        usage: { input_tokens: 3, output_tokens: 9 },
      },
      parent_tool_use_id: null,
      uuid: randomUUID(),
    });
    const answered = [text, ...readNow].join("\n\n");
    out({ type: "result", subtype: "success", is_error: false, duration_ms: DELTAS * GAP, duration_api_ms: 1, num_turns: 1, result: `Done: ${answered}`, total_cost_usd: 0, uuid: randomUUID() });
  }
  out({ type: "system", subtype: "session_state_changed", state: "idle", uuid: randomUUID() });
  busy = false;
  drain();
}

/** Like the real CLI with subagents: each Agent call, then the subagent's own calls (tagged with the call's id), then its result. */
async function subagents(mid) {
  // Ids unique per turn, like the real CLI's, so a second run's results never land on the first run's calls.
  const u = (id) => (id ? `${id}_${mid}` : null);
  const call = (id, name, input, parent = null) =>
    out({
      type: "assistant",
      message: { id: `${mid}_${id}`, type: "message", role: "assistant", model, content: [{ type: "tool_use", id: u(id), name, input }], stop_reason: "tool_use" },
      parent_tool_use_id: u(parent),
      uuid: randomUUID(),
    });
  const result = (id, content, parent = null) =>
    out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: u(id), content }] }, parent_tool_use_id: u(parent), uuid: randomUUID() });
  const wait = async (ms) => {
    for (let t = 0; t < ms && !aborted; t += 100) await sleep(100);
  };
  call("ag_find", "Agent", { description: "Find every wake path", subagent_type: "Explore", prompt: "List every code path that wakes a box." });
  background(mid);
  call("ag_find_1", "Grep", { pattern: "wake\\(", path: "apps/server" }, "ag_find");
  await wait(4000);
  result("ag_find_1", "3 matches", "ag_find");
  call("ag_find_2", "Read", { file_path: "apps/server/src/services/lifecycle.ts" }, "ag_find");
  call("ag_review", "Agent", { description: "Review the reconnect handler", prompt: "Review the reconnect handler for races." });
  call("ag_review_1", "Read", { file_path: "infra/bridge/src/transport.ts" }, "ag_review");
  await wait(6000);
  result("ag_find_2", "…", "ag_find");
  result("ag_find", "Three paths wake a box: a message, a PR event and the owner opening the chat.");
  await wait(6000);
  result("ag_review_1", "…", "ag_review");
  result("ag_review", "No race found.");
}

/** Like the real CLI's background Agent call: launched at once, then reported only by task lines, after the turn too, until it ends. */
function background(mid) {
  const toolId = `ag_bg_${mid}`;
  const task = `task_${mid}`;
  const description = "Run the e2e against the sim";
  out({
    type: "assistant",
    message: {
      id: `${mid}_bg`,
      type: "message",
      role: "assistant",
      model,
      content: [{ type: "tool_use", id: toolId, name: "Agent", input: { description, run_in_background: true, subagent_type: "general-purpose", prompt: "Run the e2e." } }],
      stop_reason: "tool_use",
    },
    parent_tool_use_id: null,
    uuid: randomUUID(),
  });
  const base = { type: "system", task_id: task, run_id: task, tool_use_id: toolId, description, uuid: randomUUID(), session_id: sessionId };
  out({ ...base, subtype: "task_started", subagent_type: "general-purpose", is_backgrounded: true, task_type: "local_agent", prompt: "Run the e2e." });
  out({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: "Async agent launched successfully.\nagentId: a1 (use SendMessage to continue this agent)" }] },
    parent_tool_use_id: null,
    uuid: randomUUID(),
  });
  const started = Date.now();
  const tools = ["Read", "Grep", "Bash", "Bash", "Read", "Bash"];
  void (async () => {
    for (let i = 0; i < tools.length; i++) {
      await sleep(5000);
      const usage = { total_tokens: 1000 * (i + 1), tool_uses: i + 1, duration_ms: Date.now() - started };
      out({ ...base, subtype: "task_progress", subagent_type: "general-purpose", usage, last_tool_name: tools[i], summary: "" });
    }
    out({ ...base, subtype: "task_updated", patch: { status: "completed", end_time: Date.now() } });
    out({
      ...base,
      subtype: "task_notification",
      status: "completed",
      summary: "All e2e passed",
      output_file: "/tmp/tasks/a1.output",
      usage: { total_tokens: 6000, tool_uses: tools.length, duration_ms: Date.now() - started },
    });
    // The CLI hears the agent finished as a message of its own and starts a turn on it.
    queue.push({ text: "background agent finished" });
    drain();
  })();
}

const tasks = new Map(); // live background tasks: task id -> stop()
const tasksChanged = () =>
  out({ type: "system", subtype: "background_tasks_changed", tasks: [...tasks.keys()].map((task_id) => ({ task_id, task_type: "local_bash", description: "e2e" })), uuid: randomUUID() });

/** Like the real CLI's Bash call with `run_in_background`: it outlives the turn and the Stop, and reports its end with a turn. */
function backgroundCommand(mid) {
  const toolId = `bash_bg_${mid}`;
  const task = `b${mid.slice(-6)}`;
  out({
    type: "assistant",
    message: {
      id: `${mid}_bash`,
      type: "message",
      role: "assistant",
      model,
      content: [{ type: "tool_use", id: toolId, name: "Bash", input: { command: "pnpm e2e", run_in_background: true } }],
      stop_reason: "tool_use",
    },
    parent_tool_use_id: null,
    uuid: randomUUID(),
  });
  const base = { type: "system", task_id: task, tool_use_id: toolId, description: "e2e", uuid: randomUUID(), session_id: sessionId };
  const end = (status) => {
    clearTimeout(timer);
    tasks.delete(task);
    out({ ...base, subtype: "task_notification", status, output_file: `/tmp/tasks/${task}.output`, summary: "e2e" });
    tasksChanged();
  };
  const timer = setTimeout(
    () => {
      end("completed");
      queue.push({ text: "background command finished" });
      drain();
    },
    Number(process.env.FAKE_CLAUDE_TASK_MS ?? 1500),
  );
  tasks.set(task, () => end("stopped"));
  tasksChanged();
  out({ ...base, subtype: "task_started", is_backgrounded: true, task_type: "local_bash" });
  out({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: toolId, content: `Command running in background with ID: ${task}.` }] },
    parent_tool_use_id: null,
    uuid: randomUUID(),
  });
}

function drain() {
  if (!busy && queue.length) void runTurn(queue.shift().text);
  else if (!busy && ended) process.exit(0);
}

/** A user message: one the user sent to be read now joins the running turn; any other waits for its own. */
function takeMessage(m) {
  const c = m.message?.content;
  const text = typeof c === "string" ? c : c.map((b) => b.text ?? "").join("");
  if (busy && !aborted && m.priority === "now" && m.origin?.kind === "human") return void readNow.push(text);
  queue.push({ text, uuid: m.uuid });
  drain();
}

let ended = false;
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
  buf += d;
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    const m = JSON.parse(line);
    if (m.type === "user") takeMessage(m);
    else if (m.type === "control_request" && m.request?.subtype === "initialize") {
      process.stdout.write(`${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { commands: [], models: MODELS } } })}\n`);
    } else if (m.type === "control_request" && m.request?.subtype === "interrupt") {
      aborted = true;
      // Like v2.1.334: what waits (stamped with a uuid) runs after the Stop unless `cancel_queued` drops it; the receipt says which.
      const waiting = queue.filter((q) => q.uuid).map((q) => q.uuid);
      if (m.request.cancel_queued) queue.splice(0, queue.length, ...queue.filter((q) => !q.uuid));
      const receipt = m.request.cancel_queued ? { still_queued: [], cancelled: waiting } : { still_queued: waiting };
      process.stdout.write(`${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: receipt } })}\n`);
    } else if (m.type === "control_request" && m.request?.subtype === "stop_task") {
      tasks.get(m.request.task_id)?.();
      process.stdout.write(`${JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } })}\n`);
    } else if (m.type === "control_response") {
      pendingControl.get(m.response?.request_id)?.(m.response?.response);
    }
  }
});
process.stdin.on("end", () => {
  ended = true;
  drain();
});
process.on("SIGTERM", () => process.exit(143));
