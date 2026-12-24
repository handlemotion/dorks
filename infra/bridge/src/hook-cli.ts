import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rpcCall } from "./rpc";
import { obj } from "./json";
import { shellQuote } from "./credentials";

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

/** Where the lightweight hook shim lives inside `stateDir` (world-readable, 0644, like claude-settings.json). */
export const hookShimPath = (stateDir: string) => join(stateDir, "dorks-hook.mjs");

/**
 * The command an agent runs for a hook. When `stateDir` is given, invokes the tiny standalone `dorks-hook.mjs` (~1.5 KB, only `node:net`)
 * instead of booting the ~2 MB `dorks-bridge` bundle on every tool call (~25 ms vs ~500 ms per call).
 */
export function hookCommand(self: [string, string], event: HookEvent, stateDir?: string, dialect?: string): string {
  const tail = dialect ? `${event} ${dialect}` : event;
  return stateDir ? `${shellQuote(self[0])} ${shellQuote(hookShimPath(stateDir))} ${tail}` : `${shellQuote(self[0])} ${shellQuote(self[1])} dorks hook ${tail}`;
}

/**
 * Writes the standalone `dorks-hook.mjs` shim into `stateDir`. Speaks the exact same Unix-socket JSON-RPC protocol and dialect
 * translations as `runHook`, failing open on any error, with zero external imports so V8 starts it in ~20 ms.
 */
export function writeHookShim(stateDir: string): string {
  const file = hookShimPath(stateDir);
  const events = JSON.stringify(HOOK_EVENTS);
  const src = `import { connect } from "node:net";
const EVENTS = ${events};
const ev = EVENTS[process.argv[2]];
const sock = process.env.DORKS_SOCK;
if (!ev || !sock) process.exit(0);
const dialect = process.argv[3];
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const toIn = (raw) => {
  if (dialect === "devin") {
    const i = obj(raw);
    return i.tool_name === "exec" ? { ...i, tool_name: "Bash", tool_response: obj(i.tool_response).output } : i;
  }
  if (dialect === "antigravity") {
    const i = obj(raw), c = obj(i.toolCall);
    if (c.name !== "run_command") return i;
    const a = obj(c.args);
    return { tool_name: "Bash", tool_input: { command: a.CommandLine }, cwd: a.Cwd || i.cwd };
  }
  return raw;
};
const toOut = (r) => {
  if (dialect === "devin") {
    const o = obj(r), s = obj(o.hookSpecificOutput);
    return s.permissionDecision === "deny" ? { decision: "block", reason: s.permissionDecisionReason } : o;
  }
  if (dialect === "antigravity") {
    const s = obj(obj(r).hookSpecificOutput);
    return s.permissionDecision === "deny" ? { decision: "deny", reason: s.permissionDecisionReason } : {};
  }
  return r;
};
const chunks = [];
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", () => {
  let params;
  try { params = toIn(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { process.exit(0); }
  const s = connect(sock);
  let buf = "", done = false;
  const finish = () => { if (!done) { done = true; clearTimeout(t); s.destroy(); } };
  const t = setTimeout(finish, Math.max(1000, (ev.timeoutS - 2) * 1000));
  t.unref();
  s.setEncoding("utf8");
  s.on("error", finish);
  s.on("connect", () => s.end(JSON.stringify({ method: ev.method, params }) + "\\n"));
  s.on("data", (d) => {
    buf += d;
    const nl = buf.indexOf("\\n");
    if (nl < 0) return;
    try {
      const msg = JSON.parse(buf.slice(0, nl));
      if (msg && msg.ok && msg.result && typeof msg.result === "object") process.stdout.write(JSON.stringify(toOut(msg.result)) + "\\n");
    } catch {}
    finish();
  });
  s.on("end", finish);
});
`;
  writeFileSync(file, src);
  chmodSync(file, 0o644);
  return file;
}
