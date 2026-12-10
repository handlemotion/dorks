import { spawn } from "node:child_process";
import { SECRET_REF, secretMasks, secretVariants } from "@dorks/shared";
import { shellQuote } from "./credentials";
import { callBackend } from "./prs";
import { signalGroup } from "./process-group";
import { errTag, type Log, type Redactor } from "./redact";
import { RpcError, type RpcMethods } from "./rpc";
import { asIdentity, type Identity } from "./runas";
import type { Transport } from "./transport";

// Secure inputs (docs/secure-inputs.md), the bridge's side. The owner's values live only in this process's memory (fetched from the
// backend over the authenticated socket) and never in the agent's environment, a file or the CLI's config. The agent writes
// `{{secret:NAME}}` in a tool's input; Claude Code's hooks (hooks.ts) call in here:
//   PreToolUse   swaps each reference for its value in the input the tool runs with (the model keeps the input it wrote). For Bash
//                the command gets `${DORKS_SECRET_NAME}` and an `export` of the value in front, so a value is never pasted into
//                shell syntax.
//   PostToolUse  replaces the value (and its common encodings) with [redacted] in what the tool returns, for every tool, so a value
//                echoed, written to a file and read back, or printed by a server never reaches the model.
// The transcript (Bridge.onRaw) and the bridge's logs are scrubbed the same way. Agents without those hooks (Codex, OpenCode) run a
// command that needs a value through the dorks MCP tool secret_run (`secret.run` below): the same fill-in as Bash, in a shell this
// process starts as the agent's user, and the same scrubbing of what it prints. Every other tool's output reaches them scrubbed too:
// Codex through its own PostToolUse hook (`hook.codexPostToolUse`, codex.ts), OpenCode through a plugin (`secret.scrub`, opencode.ts).

const REDACTED = "[redacted]";
/** The `dorks` MCP server's own tools take references as text (a request's description), never values. */
const OWN_TOOLS = "mcp__dorks__";
/**
 * Tools whose input goes to a model or to the person, not to a program: a value filled in there would sit in plain text in a
 * subagent's prompt, a web search, a plan or a question. A reference in them is refused, never filled.
 */
const TO_MODELS = new Set(["Task", "Agent", "TodoWrite", "WebSearch", "WebFetch", "ExitPlanMode", "AskUserQuestion"]);
/** How old the values may be when a tool uses one: a value the backend took back (its vault item deleted or changed) stops working within this. */
const STALE_MS = 30_000;

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);

/** The forms a value commonly takes in output (@dorks/shared `secretVariants`). */
export const variants = secretVariants;

/** Every form to hide for a set of values (@dorks/shared `secretMasks`). */
export const masksFor = (values: ReadonlyMap<string, string>) => secretMasks(values);

/** Every string in `v` through `f`, keeping the shape (a tool's output must keep its own). */
export function mapStrings(v: unknown, f: (s: string) => string): unknown {
  if (typeof v === "string") return f(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, f));
  const o = obj(v);
  return o ? Object.fromEntries(Object.entries(o).map(([k, x]) => [k, mapStrings(x, f)])) : v;
}

const refsIn = (s: string) => [...new Set([...s.matchAll(SECRET_REF)].map((m) => m[1]!))];
const envName = (name: string) => `DORKS_SECRET_${name}`;

/** Where secret_run runs a command: the agent's working directory, environment and user (null until the agent started). */
export type AgentShell = { cwd: string; env: NodeJS.ProcessEnv; runAs: Identity | null };
/** secret_run's wait for a command, by default and at most. */
const RUN_DEFAULT_MS = 2 * 60_000;
const RUN_MAX_MS = 10 * 60_000;
/** How much of each stream secret_run returns: its end, where errors are. */
const RUN_TAIL = 30_000;
/** What a stream keeps while the command runs: dropped from its start, far ahead of the tail, so a value cut in two never reaches it. */
const RUN_KEEP = 1_000_000;

export class SecretInputs {
  private values = new Map<string, string>();
  /** Every form of every value, longest first (so a value containing another is masked whole). Kept for values taken back too. */
  private masks: string[] = [];
  private fetchedAt = 0;

  constructor(
    private t: Pick<Transport, "input" | "vault" | "errorCode">,
    private redactor: Redactor,
    private log: Log,
    private shell: () => AgentShell | null = () => null,
  ) {}

  get size() {
    return this.values.size;
  }

  /** Fetches this session's values from the backend (after the owner answered, after a restart, or for a name not known yet). */
  async refresh() {
    const r = obj(await callBackend(this.t as Transport, this.log, () => this.t.input({ action: "values" })));
    if (!r) return;
    // The backend's set is the whole truth: a value it no longer holds (a vault item deleted or changed since) is dropped, so a
    // reference to it stops working. Its forms stay masked: it was in this session once.
    const values = obj(r.values) ?? {};
    this.values = new Map(Object.entries(values).filter((e): e is [string, string] => typeof e[1] === "string"));
    this.fetchedAt = Date.now();
    const masks = new Set(this.masks);
    for (const m of masksFor(this.values)) masks.add(m);
    this.masks = [...masks].sort((a, b) => b.length - a.length);
    this.redactor.addAll(this.masks);
  }

  /** Replaces every form of every value with [redacted]. */
  scrub(text: string): string {
    let out = text;
    for (const m of this.masks) if (out.includes(m)) out = out.split(m).join(REDACTED);
    return out;
  }

  scrubDeep<T>(v: T): T {
    return this.masks.length ? (mapStrings(v, (s) => this.scrub(s)) as T) : v;
  }

  /** The local RPC behind the input_* MCP tools: forwarded to the backend; once the owner answered, the values are fetched. */
  readonly methods: RpcMethods = {
    input: async (params) => {
      const p = obj(params) ?? {};
      if (p.action !== "request" && p.action !== "wait") throw new RpcError("invalid", "unknown input action");
      const r = await callBackend(this.t as Transport, this.log, () => this.t.input(p), true);
      if (obj(r)?.status === "provided") await this.refresh().catch((e) => this.log("could not fetch the inputs:", errTag(e)));
      return r;
    },
    // The vault_* MCP tools (docs/vault.md): forwarded to the backend. Once the owner allowed a use, the items' values are this
    // session's secure inputs: fetched now, so the next tool call can use them.
    vault: async (params) => {
      const p = obj(params) ?? {};
      if (!["list", "use", "save", "delete", "wait"].includes(String(p.action))) throw new RpcError("invalid", "unknown vault action");
      const r = obj(await callBackend(this.t as Transport, this.log, () => this.t.vault(p), true));
      if (r?.status === "allowed" && r.action === "use") await this.refresh().catch((e) => this.log("could not fetch the inputs:", errTag(e)));
      return r;
    },
    // Every tool's output on its way back to OpenCode (its plugin, opencode.ts): what Claude Code's PostToolUse does, shape kept.
    "secret.scrub": (params) => {
      const output = obj(params)?.output;
      const scrubbed = this.scrubDeep(output);
      const changed = JSON.stringify(scrubbed) !== JSON.stringify(output);
      if (changed) this.log("secret.scrub: redacted a secure input from a tool's output");
      return { changed, output: scrubbed };
    },
    "hook.codexPostToolUse": (params) => this.codexPostToolUse(obj(params) ?? {}),
    // secret_run (agents without hooks: Codex, OpenCode): a command with its references filled in as shell variables, run as the
    // agent; what it prints comes back scrubbed. The values are in the child's environment only, never in its command line.
    "secret.run": async (params) => {
      const p = obj(params) ?? {};
      const command = typeof p.command === "string" ? p.command : "";
      if (!command.trim()) throw new RpcError("invalid", "command is required");
      const shell = this.shell();
      if (!shell) throw new RpcError("unavailable", "The agent is not running yet.");
      const names = refsIn(command);
      const refused = await this.unfilled(names);
      if (refused) throw new RpcError("invalid", refused);
      const env: NodeJS.ProcessEnv = { ...shell.env };
      for (const n of names) env[envName(n)] = this.values.get(n)!;
      const body = command.replace(SECRET_REF, (_m, n: string) => `\${${envName(n)}}`);
      const cwd = typeof p.cwd === "string" && p.cwd.startsWith("/") ? p.cwd : shell.cwd;
      const timeoutMs = typeof p.timeoutMs === "number" && Number.isFinite(p.timeoutMs) ? Math.min(Math.max(p.timeoutMs, 1_000), RUN_MAX_MS) : RUN_DEFAULT_MS;
      if (names.length) this.log("secret.run: filled", names.length, "secure input(s) for a command");
      const r = await runShell(body, { cwd, env, runAs: shell.runAs, timeoutMs });
      const tail = (s: string) => {
        const clean = this.scrub(s);
        return clean.length > RUN_TAIL ? { text: clean.slice(-RUN_TAIL), cut: true } : { text: clean, cut: false };
      };
      const stdout = tail(r.stdout);
      const stderr = tail(r.stderr);
      return { exitCode: r.exitCode, timedOut: r.timedOut, stdout: stdout.text, stderr: stderr.text, truncated: stdout.cut || stderr.cut || r.dropped };
    },
  };

  /**
   * Why these references cannot be filled in now, or null when they can: every one has a value, read from the backend within STALE_MS.
   * Fails closed: values older than that may have been taken back meanwhile (a vault item deleted or changed), so without a fresh
   * read none is filled in. Their masks stay, so output is still scrubbed.
   */
  private async unfilled(names: string[]): Promise<string | null> {
    if (!names.length) return null;
    if (names.some((n) => !this.values.has(n)) || Date.now() - this.fetchedAt > STALE_MS) await this.refresh().catch((e) => this.log("could not fetch the inputs:", errTag(e)));
    if (Date.now() - this.fetchedAt > STALE_MS) return "Could not confirm the secure inputs with the Dorks server just now, so none were filled in. Try the call again in a moment.";
    const missing = names.filter((n) => !this.values.has(n));
    if (!missing.length) return null;
    return `The user has not given a value for ${missing.map((n) => `{{secret:${n}}}`).join(", ")}. Ask for it with the input_request tool first.`;
  }

  /**
   * The references in a dorks tool's input that stores values for the team (self_connection's url, headers and env), filled here: the
   * PreToolUse hook leaves the dorks tools alone, and the backend seals what it gets. A reference to an unknown name stops the call.
   */
  async fillRefs<T>(v: T): Promise<T> {
    const names = refsIn(JSON.stringify(v ?? null));
    if (!names.length) return v;
    if (names.some((n) => !this.values.has(n)) || Date.now() - this.fetchedAt > STALE_MS) await this.refresh().catch((e) => this.log("could not fetch the inputs:", errTag(e)));
    if (Date.now() - this.fetchedAt > STALE_MS) throw new RpcError("unavailable", "Could not confirm the secure inputs with the Dorks server just now. Try again in a moment.");
    const missing = names.filter((n) => !this.values.has(n));
    if (missing.length) throw new RpcError("invalid", `The user has not given a value for ${missing.map((n) => `{{secret:${n}}}`).join(", ")}. Ask for it with the input_request tool first.`);
    return mapStrings(v, (s) => s.replace(SECRET_REF, (m, n: string) => this.values.get(n) ?? m)) as T;
  }

  // ------------------------------------------------------------------ hooks

  /** PreToolUse: the tool runs with the values in place of their references. A reference to an unknown name stops the call. */
  async preToolUse(input: Json): Promise<Json | null> {
    const tool = typeof input.tool_name === "string" ? input.tool_name : "";
    const toolInput = obj(input.tool_input);
    if (!toolInput || tool.startsWith(OWN_TOOLS)) return null;
    const isBash = tool === "Bash";
    const command = typeof toolInput.command === "string" ? toolInput.command : "";
    const names = refsIn(isBash ? command : JSON.stringify(toolInput));
    if (!names.length) return null;
    if (TO_MODELS.has(tool))
      return pre({
        permissionDecision: "deny",
        permissionDecisionReason: `Secret references are filled into commands and files only, never into ${tool}: its text goes to a model or a person. Use the value in a Bash command or a file instead.`,
      });
    const refused = await this.unfilled(names);
    if (refused) return pre({ permissionDecision: "deny", permissionDecisionReason: refused });
    this.log("hook pre-tool-use: filled", names.length, "secure input(s) for", isBash ? "Bash" : "a tool");
    if (isBash) {
      const exports = names.map((n) => `export ${envName(n)}=${shellQuote(this.values.get(n)!)}`).join("; ");
      const body = command.replace(SECRET_REF, (_m, n: string) => `\${${envName(n)}}`);
      return pre({ updatedInput: { ...toolInput, command: `${exports}\n${body}` } });
    }
    return pre({ updatedInput: mapStrings(toolInput, (s) => s.replace(SECRET_REF, (m, n: string) => this.values.get(n) ?? m)) });
  }

  /**
   * Codex's PostToolUse (codex.ts): it cannot rewrite a tool's output, but a block replaces the result the model reads with the
   * hook's reason, so the reason is the output with every value hidden. Null (the output goes on as it is) when there was nothing to hide.
   */
  codexPostToolUse(input: Json): Json | null {
    const r = this.postToolUse(input);
    if (!r) return null;
    return { decision: "block", reason: toolText(obj(r.hookSpecificOutput)?.updatedToolOutput) };
  }

  /** PostToolUse: the tool's output without any value in it. Null when there was nothing to hide. */
  postToolUse(input: Json): Json | null {
    if (!this.masks.length || input.tool_response === undefined) return null;
    const scrubbed = this.scrubDeep(input.tool_response);
    if (JSON.stringify(scrubbed) === JSON.stringify(input.tool_response)) return null;
    this.log("hook post-tool-use: redacted a secure input from a tool's output");
    return { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: scrubbed } };
  }
}

const pre = (out: Json) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", ...out } });

/** A tool's output as the text a model reads: an MCP result's text blocks, else the text itself, else its JSON. */
export function toolText(v: unknown): string {
  if (typeof v === "string") return v;
  const content = obj(v)?.content;
  if (Array.isArray(content)) {
    const texts = content.map((b) => obj(b)?.text).filter((t): t is string => typeof t === "string");
    if (texts.length) return texts.join("\n");
  }
  return JSON.stringify(v);
}

/**
 * Runs `command` in bash as the agent (its own process group, so a timeout stops what it started too), and collects stdout and
 * stderr apart: a value printed to one is never split by the other's output. Each keeps at most RUN_KEEP while it runs (dropped:
 * some was).
 */
export function runShell(command: string, o: { cwd: string; env: NodeJS.ProcessEnv; runAs: Identity | null; timeoutMs: number }) {
  return new Promise<{ exitCode: number | null; timedOut: boolean; stdout: string; stderr: string; dropped: boolean }>((resolve) => {
    const [bin, argv] = asIdentity(o.runAs, "bash", ["-c", command]);
    const out = { stdout: "", stderr: "", dropped: false, timedOut: false };
    const child = spawn(bin, argv, { cwd: o.cwd, env: o.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const keep = (k: "stdout" | "stderr") => (chunk: string) => {
      out[k] += chunk;
      if (out[k].length > 2 * RUN_KEEP) {
        out[k] = out[k].slice(-RUN_KEEP);
        out.dropped = true;
      }
    };
    child.stdout.setEncoding("utf8").on("data", keep("stdout"));
    child.stderr.setEncoding("utf8").on("data", keep("stderr"));
    const timer = setTimeout(() => {
      out.timedOut = true;
      if (child.pid) signalGroup(child.pid, "SIGKILL");
    }, o.timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ...out, stderr: out.stderr + String(e.message), exitCode: null });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ...out, exitCode: code });
    });
  });
}
