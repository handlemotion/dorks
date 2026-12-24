import { rpcCall } from "./rpc";
import { obj } from "./json";

// `dorks hook <event>`: the command Claude Code runs for each hook (bridge-written settings, see hooks.ts). It forwards the hook's JSON
// input to the bridge over the local RPC and prints the bridge's answer, if any, as the hook's JSON output.
//
// It fails open. A hook that errors, hangs or prints garbage can wedge or derail the agent, so any problem (no bridge, a slow bridge,
// unreadable input, an exception) ends in exit 0 and no output, which Claude Code reads as "no opinion".

/** Each hook's RPC method, and how long Claude Code may wait for it (seconds; the RPC gives up a little earlier). */
export const HOOK_EVENTS = {
  // 60: besides the git scan, the verify gate may wait on a small model's answer (verify.ts).
  stop: { method: "hook.stop", timeoutS: 60 },
  "pre-tool-use": { method: "hook.preToolUse", timeoutS: 20 },
  "post-tool-use": { method: "hook.postToolUse", timeoutS: 15 },
  // Codex's (codex.ts): only hides secure inputs in a tool's output; the bridge sees Codex's commands itself.
  "codex-post-tool-use": { method: "hook.codexPostToolUse", timeoutS: 15 },
  "session-start": { method: "hook.sessionStart", timeoutS: 10 },
  // Codex and Antigravity: only the slow-check guard (test-guard.ts); the bridge sees the rest of their commands on their streams.
  guard: { method: "hook.guard", timeoutS: 10 },
} as const;
export type HookEvent = keyof typeof HOOK_EVENTS;

/** Agents whose hooks speak another JSON than Claude Code's (Codex's is the same). */
const DIALECTS: Record<string, { input: (raw: unknown) => unknown; output: (reply: unknown) => unknown }> = {
  devin: { input: devinHookInput, output: devinHookOutput },
  antigravity: { input: antigravityHookInput, output: antigravityHookOutput },
};

const isEvent = (s: string | undefined): s is HookEvent => s !== undefined && Object.hasOwn(HOOK_EVENTS, s);

export async function runHook(event: string | undefined, env: NodeJS.ProcessEnv, readInput: () => Promise<string>, out: (s: string) => void, dialect?: string): Promise<number> {
  const sock = env.DORKS_SOCK;
  if (!isEvent(event) || !sock) return 0;
  try {
    const raw: unknown = JSON.parse(await readInput());
    const speaks = dialect && Object.hasOwn(DIALECTS, dialect) ? DIALECTS[dialect] : undefined;
    const input = speaks ? speaks.input(raw) : raw;
    const reply = await rpcCall(sock, HOOK_EVENTS[event].method, input, (HOOK_EVENTS[event].timeoutS - 2) * 1000);
    if (reply && typeof reply === "object") out(JSON.stringify(speaks ? speaks.output(reply) : reply) + "\n");
  } catch {
    /* fail open */
  }
  return 0;
}

/** Translate Devin's native exec hook into the common tool hook contract. */
function devinHookInput(raw: unknown) {
  const input = obj(raw);
  if (input.tool_name !== "exec") return input;
  return { ...input, tool_name: "Bash", tool_response: obj(input.tool_response).output };
}

function devinHookOutput(reply: unknown) {
  const output = obj(reply);
  const specific = obj(output.hookSpecificOutput);
  return specific.permissionDecision === "deny" ? { decision: "block", reason: specific.permissionDecisionReason } : output;
}

/** Antigravity's PreToolUse input: the call's own arguments, under the names its run_command tool gives them. */
function antigravityHookInput(raw: unknown) {
  const input = obj(raw);
  const call = obj(input.toolCall);
  if (call.name !== "run_command") return input;
  const args = obj(call.args);
  return { tool_name: "Bash", tool_input: { command: args.CommandLine }, cwd: args.Cwd || input.cwd };
}

function antigravityHookOutput(reply: unknown) {
  const specific = obj(obj(reply).hookSpecificOutput);
  return specific.permissionDecision === "deny" ? { decision: "deny", reason: specific.permissionDecisionReason } : {};
}
