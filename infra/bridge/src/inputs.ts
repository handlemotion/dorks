import { SECRET_REF } from "@dorks/shared";
import { shellQuote } from "./credentials";
import { callBackend } from "./prs";
import { errTag, type Log, type Redactor } from "./redact";
import { RpcError, type RpcMethods } from "./rpc";
import type { Transport } from "./transport";

// Secure inputs (docs/secure-inputs.md), the bridge's side. The owner's values live only in this process's memory (fetched from the
// backend over the authenticated socket) and never in the agent's environment, a file or the CLI's config. The agent writes
// `{{secret:NAME}}` in a tool's input; Claude Code's hooks (hooks.ts) call in here:
//   PreToolUse   swaps each reference for its value in the input the tool runs with (the model keeps the input it wrote). For Bash
//                the command gets `${DORKS_SECRET_NAME}` and an `export` of the value in front, so a value is never pasted into
//                shell syntax.
//   PostToolUse  replaces the value (and its common encodings) with [redacted] in what the tool returns, for every tool, so a value
//                echoed, written to a file and read back, or printed by a server never reaches the model.
// The transcript (Bridge.onRaw) and the bridge's logs are scrubbed the same way.

/** Shorter values would shred ordinary output; a 4-digit code is the shortest worth hiding. */
const MIN_SCRUB = 4;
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

/** The forms a value commonly takes in output: as typed, base64 (a Basic auth header), URL-encoded, JSON-escaped. */
export function variants(value: string): string[] {
  const b64 = Buffer.from(value, "utf8").toString("base64");
  const all = [value, b64, b64.replace(/=+$/, ""), b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""), encodeURIComponent(value), JSON.stringify(value).slice(1, -1)];
  return [...new Set(all)].filter((v) => v.length >= MIN_SCRUB);
}

/**
 * Every form to hide for a set of values: each value's variants, plus what values become together. A login's
 * `<item>_username` and `<item>_password` make a Basic auth header (base64 of "user:password"), and a card number shows up with or
 * without its spaces and dashes.
 */
export function masksFor(values: ReadonlyMap<string, string>): string[] {
  const out = new Set<string>();
  for (const [name, v] of values) {
    for (const m of variants(v)) out.add(m);
    if (/^[\d -]{12,}$/.test(v)) {
      const digits = v.replace(/\D/g, "");
      for (const m of [digits, digits.replace(/(\d{4})(?=\d)/g, "$1 "), digits.replace(/(\d{4})(?=\d)/g, "$1-")]) for (const x of variants(m)) out.add(x);
    }
    const user = /^(.+)_username$/.exec(name);
    const password = user ? values.get(`${user[1]}_password`) : undefined;
    if (password) for (const m of variants(`${v}:${password}`)) out.add(m);
  }
  return [...out];
}

/** Every string in `v` through `f`, keeping the shape (a tool's output must keep its own). */
export function mapStrings(v: unknown, f: (s: string) => string): unknown {
  if (typeof v === "string") return f(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, f));
  const o = obj(v);
  return o ? Object.fromEntries(Object.entries(o).map(([k, x]) => [k, mapStrings(x, f)])) : v;
}

const refsIn = (s: string) => [...new Set([...s.matchAll(SECRET_REF)].map((m) => m[1]!))];
const envName = (name: string) => `DORKS_SECRET_${name}`;

export class SecretInputs {
  private values = new Map<string, string>();
  /** Every form of every value, longest first (so a value containing another is masked whole). Kept for values taken back too. */
  private masks: string[] = [];
  private fetchedAt = 0;

  constructor(
    private t: Pick<Transport, "input" | "vault" | "errorCode">,
    private redactor: Redactor,
    private log: Log,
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
  };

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
    if (names.some((n) => !this.values.has(n)) || Date.now() - this.fetchedAt > STALE_MS) await this.refresh().catch((e) => this.log("could not fetch the inputs:", errTag(e)));
    // Fail closed: values older than STALE_MS may have been taken back meanwhile (a vault item deleted or changed), so without a
    // fresh read none is filled in. Their masks stay, so output is still scrubbed.
    if (Date.now() - this.fetchedAt > STALE_MS)
      return pre({
        permissionDecision: "deny",
        permissionDecisionReason: "Could not confirm the secure inputs with the Dorks server just now, so none were filled in. Try the call again in a moment.",
      });
    const missing = names.filter((n) => !this.values.has(n));
    if (missing.length) {
      const list = missing.map((n) => `{{secret:${n}}}`).join(", ");
      return pre({ permissionDecision: "deny", permissionDecisionReason: `The user has not given a value for ${list}. Ask for it with the input_request tool first.` });
    }
    this.log("hook pre-tool-use: filled", names.length, "secure input(s) for", isBash ? "Bash" : "a tool");
    if (isBash) {
      const exports = names.map((n) => `export ${envName(n)}=${shellQuote(this.values.get(n)!)}`).join("; ");
      const body = command.replace(SECRET_REF, (_m, n: string) => `\${${envName(n)}}`);
      return pre({ updatedInput: { ...toolInput, command: `${exports}\n${body}` } });
    }
    return pre({ updatedInput: mapStrings(toolInput, (s) => s.replace(SECRET_REF, (m, n: string) => this.values.get(n) ?? m)) });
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
