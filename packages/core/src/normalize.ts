import { errorEvent, type ClientEventBody } from "@dorks/shared";

// Raw Claude Code stream-json -> client events. Shapes follow the documented protocol
// (code.claude.com headless / Agent SDK types); verify against a real stream in spike S1.
export type Normalized =
  | { kind: "event"; body: ClientEventBody }
  /** `model`: the model the agent reports it runs (Claude's `system/init`), the confirmation of what was asked for. */
  | { kind: "session"; sessionId: string; model?: string }
  | { kind: "idle" }
  /** A turn began. Usually one the backend started with a message, but the CLI also starts turns on its own (a background task finished). */
  | { kind: "running" };

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : undefined);
const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

const PREVIEW_MAX = 2048;
/** Each string in a tool call's input: enough for an edit's diff or a written file, small enough for the event log. */
const INPUT_MAX = 8192;

const clipDeep = (v: unknown): unknown => {
  if (typeof v === "string") return clip(v, INPUT_MAX);
  if (Array.isArray(v)) return v.map(clipDeep);
  const o = obj(v);
  return o ? Object.fromEntries(Object.entries(o).map(([k, x]) => [k, clipDeep(x)])) : v;
};

function summarizeTool(input: unknown): string {
  const i = obj(input) ?? {};
  const pick = str(i.command) ?? str(i.file_path) ?? str(i.path) ?? str(i.pattern) ?? str(i.url) ?? str(i.description);
  return clip(pick ?? JSON.stringify(i), 200);
}

function toolResultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b) => str(obj(b)?.text) ?? "").join("");
  return "";
}

const event = (body: ClientEventBody): Normalized => ({ kind: "event", body });
const blocks = (content: unknown): Json[] => (Array.isArray(content) ? content.map(obj).filter((b): b is Json => !!b) : []);

type TaskStatus = "running" | "done" | "failed" | "stopped";
const TASK_STATUS: Record<string, TaskStatus> = { pending: "running", running: "running", completed: "done", failed: "failed", killed: "stopped", stopped: "stopped" };
const TASK_SUBTYPES = new Set(["task_started", "task_progress", "task_updated", "task_notification"]);

/**
 * Claude's `system/task_*` lines (a subagent or a background command it runs beside its turn) as one `task` event for the call that
 * started it: started is running, a progress update carries the task's newest call and summary, an update or the notification its
 * status. An update that changes no status says nothing the chat shows.
 */
function fromTask(m: Json): Normalized[] {
  const taskId = str(m.task_id);
  if (!taskId) return [];
  const raw = m.subtype === "task_started" ? "running" : m.subtype === "task_progress" ? undefined : str(m.status);
  const status = raw === undefined ? undefined : TASK_STATUS[raw];
  if (m.subtype !== "task_progress" && !status) return [];
  const toolId = str(m.tool_use_id);
  const lastTool = m.subtype === "task_progress" ? str(m.last_tool_name) : undefined;
  const summary = str(m.summary)?.trim();
  if (!status && !lastTool && !summary) return [];
  return [
    event({
      type: "task",
      taskId,
      ...(toolId ? { toolId } : {}),
      ...(status ? { status } : {}),
      ...(typeof m.is_backgrounded === "boolean" ? { background: m.is_backgrounded } : {}),
      ...(lastTool ? { lastTool: clip(lastTool, 64) } : {}),
      ...(summary ? { summary: clip(summary, 300) } : {}),
    }),
  ];
}

function fromSystem(m: Json): Normalized[] {
  if (typeof m.subtype === "string" && TASK_SUBTYPES.has(m.subtype)) return fromTask(m);
  if (m.subtype === "turn_usage") {
    // The running turn's total so far, which the bridge adds every few seconds (infra/bridge usage.ts).
    const usage = turnUsage(m.usage);
    return usage ? [event({ type: "turn_usage", usage })] : [];
  }
  const out: Normalized[] = [];
  if (m.subtype === "init" && str(m.session_id)) out.push({ kind: "session", sessionId: m.session_id as string, ...(str(m.model) ? { model: clip(m.model as string, 64) } : {}) });
  if (m.subtype === "session_state_changed" && m.state === "idle") out.push({ kind: "idle" });
  if (m.subtype === "session_state_changed" && m.state === "running") out.push({ kind: "running" });
  return out;
}

function fromAssistant(m: Json): Normalized[] {
  const msg = obj(m.message);
  const messageId = str(msg?.id) ?? "";
  const out: Normalized[] = [];
  const parentId = str(m.parent_tool_use_id);
  for (const block of blocks(msg?.content)) {
    if (block.type === "text" && str(block.text) && !m.parent_tool_use_id) out.push(event({ type: "assistant_message", messageId, text: block.text as string }));
    if (block.type === "tool_use")
      out.push(
        event({
          type: "tool_use",
          toolId: String(block.id),
          name: String(block.name),
          summary: summarizeTool(block.input),
          ...(obj(block.input) ? { input: clipDeep(block.input) as Json } : {}),
          ...(parentId ? { parentId } : {}),
        }),
      );
  }
  return out;
}

function fromUser(m: Json): Normalized[] {
  return blocks(obj(m.message)?.content)
    .filter((block) => block.type === "tool_result")
    .map((block) => event({ type: "tool_result", toolId: String(block.tool_use_id), ok: block.is_error !== true, preview: clip(toolResultText(block.content), PREVIEW_MAX) }));
}

/** The turn's tokens the bridge added to its result (infra/bridge events.ts `turn_usage`), when whole. */
function turnUsage(v: unknown) {
  const u = obj(v);
  const n = (k: string) => (typeof u?.[k] === "number" && Number.isFinite(u[k]) && (u[k] as number) >= 0 ? (u[k] as number) : undefined);
  const [input, output, cacheRead, cacheWrite, costUsd] = [n("input"), n("output"), n("cacheRead"), n("cacheWrite"), n("costUsd")];
  if (input === undefined || output === undefined || cacheRead === undefined || cacheWrite === undefined) return undefined;
  return { input, output, cacheRead, cacheWrite, ...(costUsd !== undefined ? { costUsd } : {}) };
}

function fromResult(m: Json): Normalized[] {
  // `finalMessageId` and a `stopped` outcome are stamped by the caller, which knows the turn (services/bridge.ts).
  const usage = turnUsage(m.turn_usage);
  const out = [event({ type: "turn_complete", durationMs: typeof m.duration_ms === "number" ? m.duration_ms : 0, outcome: m.is_error === true ? "failed" : "done", ...(usage ? { usage } : {}) })];
  if (m.is_error === true) out.push(event(errorEvent({ code: "turn_failed", message: clip(str(m.result) ?? str(m.subtype) ?? "turn failed", 500) })));
  return out;
}

function fromRateLimit(m: Json): Normalized[] {
  const info = obj(m.rate_limit_info);
  if (info?.status !== "rejected") return [];
  const r = typeof info.resetsAt === "number" ? info.resetsAt : undefined;
  return [event({ type: "rate_limited", resetsAt: r === undefined ? undefined : r < 1e12 ? r * 1000 : r })]; // epoch seconds -> ms
}

const STATELESS: Record<string, (m: Json) => Normalized[]> = {
  system: fromSystem,
  assistant: fromAssistant,
  user: fromUser,
  result: fromResult,
  rate_limit_event: fromRateLimit,
};

/** Stateful (tracks the in-flight message id for deltas); create one per dork/agent process. */
export function createNormalizer() {
  let streamingMessageId = "";

  const fromStreamEvent = (m: Json): Normalized[] => {
    const e = obj(m.event);
    if (e?.type === "message_start") streamingMessageId = str(obj(e.message)?.id) ?? "";
    if (e?.type !== "content_block_delta" || m.parent_tool_use_id) return [];
    const d = obj(e.delta);
    return d?.type === "text_delta" && str(d.text) ? [event({ type: "assistant_delta", messageId: streamingMessageId, text: d.text as string })] : [];
  };

  return function normalize(raw: unknown): Normalized[] {
    const m = obj(raw);
    if (!m) return [];
    if (m.type === "stream_event") return fromStreamEvent(m);
    const handler = typeof m.type === "string" && Object.hasOwn(STATELESS, m.type) ? STATELESS[m.type] : undefined;
    return handler ? handler(m) : [];
  };
}
