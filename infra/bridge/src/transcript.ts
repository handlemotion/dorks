import type { Redactor } from "./redact";
import type { TurnTotals } from "./usage";

// The transcript every agent sends: the part of Claude Code's stream-json (`claude -p --output-format stream-json`) that events.ts,
// @dorks/core's normalize and verify.ts read. Claude Code writes it itself; the other adapters build it with `Transcript`, and name
// their tool calls in Claude Code's vocabulary (`tool`), which the thread's verbs, icons and diffs and the verify gate know.

/** The most a tool's input string, a tool's output or a turn's result keeps. */
const CLIP = 16 * 1024;
export const clip = (v: string) => v.slice(0, CLIP);

export type TextBlock = { type: "text"; text: string };
export type ToolUseBlock = { type: "tool_use"; id: string; name: string; input: unknown };
export type ToolResultBlock = { type: "tool_result"; tool_use_id: string; is_error: boolean; content: string };

export type TranscriptEvent =
  | { type: "system"; subtype: "init"; session_id: string | null; model?: string }
  | { type: "system"; subtype: "session_state_changed"; state: "idle" }
  | { type: "stream_event"; event: { type: "message_start"; message: { id: string } } }
  | { type: "stream_event"; event: { type: "content_block_delta"; index: 0; delta: { type: "text_delta"; text: string } } }
  | { type: "assistant"; message: { id: string; content: (TextBlock | ToolUseBlock)[] } }
  | { type: "user"; message: { content: ToolResultBlock[] } }
  | { type: "result"; is_error: boolean; result: string; duration_ms: number; session_id?: string | null; turn_usage?: TurnTotals };

/** The agent is between turns (Claude Code says so when CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS is set). */
export function isIdle(raw: unknown): boolean {
  const m = raw as { type?: unknown; subtype?: unknown; state?: unknown } | null;
  return m?.type === "system" && m.subtype === "session_state_changed" && m.state === "idle";
}

/** The tool calls in one line of the transcript (an assistant message's `tool_use` blocks). */
export function toolUses(raw: unknown): ToolUseBlock[] {
  const m = raw as { type?: unknown; message?: { content?: unknown } } | null;
  if (m?.type !== "assistant" || !Array.isArray(m.message?.content)) return [];
  return (m.message.content as Partial<ToolUseBlock>[]).filter((b): b is ToolUseBlock => b?.type === "tool_use" && typeof b.name === "string");
}

/** A tool call, named in Claude Code's vocabulary. */
export type ToolCall = { id: string; name: string; input: Record<string, unknown> };
export type Tool = Omit<ToolCall, "id">;

export const tool = {
  shell: (command: string): Tool => ({ name: "Bash", input: { command } }),
  read: (file_path: string): Tool => ({ name: "Read", input: { file_path } }),
  write: (file_path: string, content: string): Tool => ({ name: "Write", input: { file_path, content } }),
  edit: (file_path: string, old_string: string, new_string: string): Tool => ({ name: "Edit", input: { file_path, old_string, new_string } }),
  grep: (pattern: string, path?: string): Tool => ({ name: "Grep", input: { pattern, ...(path ? { path } : {}) } }),
  glob: (pattern: string, path?: string): Tool => ({ name: "Glob", input: { pattern, ...(path ? { path } : {}) } }),
  webSearch: (query: string): Tool => ({ name: "WebSearch", input: { query } }),
  webFetch: (url: string): Tool => ({ name: "WebFetch", input: { url } }),
  agent: (description: string): Tool => ({ name: "Agent", input: { description } }),
  todos: (todos: { content: string; status: "pending" | "in_progress" | "completed" }[]): Tool => ({
    name: "TodoWrite",
    input: { todos: todos.map((t) => ({ ...t, activeForm: t.content })) },
  }),
  mcp: (server: string, name: string, input: Record<string, unknown>): Tool => ({ name: `mcp__${server}__${name}`, input }),
  /** A tool with no counterpart: its own name, and one line about what it does. */
  other: (name: string, description: string): Tool => ({ name, input: { description } }),
};

/** Builds an agent's transcript. Every string from a tool or a turn's result is scrubbed of secrets and clipped before it leaves the box. */
export class Transcript {
  /** The text of the last assistant message: the Stop gate's `last_assistant_message`. */
  lastText = "";

  constructor(
    private emit: (event: TranscriptEvent) => void,
    private redactor: Redactor,
  ) {}

  init(sessionId: string | null, model?: string) {
    this.emit({ type: "system", subtype: "init", session_id: sessionId, ...(model ? { model } : {}) });
  }

  messageStart(id: string) {
    this.emit({ type: "stream_event", event: { type: "message_start", message: { id } } });
  }

  delta(text: string) {
    this.emit({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } });
  }

  text(id: string, text: string) {
    this.lastText = text;
    this.emit({ type: "assistant", message: { id, content: [{ type: "text", text }] } });
  }

  toolUse(call: ToolCall) {
    this.emit({ type: "assistant", message: { id: `${call.id}:use`, content: [{ type: "tool_use", id: call.id, name: call.name, input: this.scrubbed(call.input) }] } });
  }

  toolResult(id: string, failed: boolean, output: string) {
    this.emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: failed, content: clip(this.redactor.scrub(output)) }] } });
  }

  /** `usage`: what the turn spent, when the agent said (events.ts keeps it on the result as `turn_usage`). */
  result(o: { failed: boolean; text: string; durationMs: number; sessionId: string | null; usage?: TurnTotals | null }) {
    this.emit({ type: "result", is_error: o.failed, result: clip(this.redactor.scrub(o.text)), duration_ms: o.durationMs, session_id: o.sessionId, ...(o.usage ? { turn_usage: o.usage } : {}) });
  }

  idle() {
    this.emit({ type: "system", subtype: "session_state_changed", state: "idle" });
  }

  private scrubbed(v: unknown): unknown {
    if (typeof v === "string") return clip(this.redactor.scrub(v));
    if (Array.isArray(v)) return v.slice(0, 100).map((x) => this.scrubbed(x));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.scrubbed(x)]));
    return v;
  }
}
