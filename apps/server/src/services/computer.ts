import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { commandEnv } from "./local";

// Computer use on the owner's own computer (docs/local-access.md, "Computer use"): the agent's `local_computer` tool calls one tool of
// Cua Driver (github.com/trycua/cua, libs/cua-driver), which drives macOS apps in the background: it does not raise windows, move the
// owner's pointer or switch the frontmost app, and its `agent_display` tool adds a virtual display the owner's screens do not show.
// Accessibility and Screen Recording belong to CuaDriver.app (its daemon), granted once by the owner, never to Dorks.
//
// Each session gets its own long-lived `cua-driver mcp` process: Cua ties element tokens, screenshots and an agent display to the MCP
// connection that made them, so one connection per session keeps a read and the click after it together. It ends after
// IDLE_MS without a call, and with this server.

export const DEFAULT_TIMEOUT_S = 60;
const IDLE_MS = 10 * 60_000;
const INIT_MS = 20_000;
/** Above this the screenshots are dropped (the relay and the bridge carry at most 10 MB). */
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const TOOL = /^[a-z][a-z0-9_]{0,63}$/;

export const INSTALL_HINT =
  "Cua Driver is not installed on the owner's computer. Ask the owner in your reply whether to install it (free, MIT, no admin rights). " +
  'With their OK, run it with local_run: /bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)" -- --no-connect --no-test ' +
  "(timeoutSeconds 300). Then they switch on Accessibility and Screen Recording for CuaDriver.app: `cua-driver permissions grant` opens a " +
  "short guide on their screen, and `cua-driver permissions status` shows both.";

export interface ComputerImage {
  data: string;
  mimeType: string;
}

export interface ComputerOutcome {
  ok: boolean;
  exitCode: null;
  output: string | null;
  truncated: boolean;
  error?: string;
  images?: ComputerImage[];
}

/** A computer request is stored as its `command`: the tool name, a space, then its arguments as JSON (shown as is in the chat). */
export function encodeComputer(tool: unknown, args: unknown): string {
  if (typeof tool !== "string" || !TOOL.test(tool)) throw new Error("tool must be a Cua Driver tool name, e.g. get_window_state.");
  if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) throw new Error("args must be an object.");
  return args && Object.keys(args).length ? `${tool} ${JSON.stringify(args)}` : tool;
}

export function decodeComputer(command: string): { tool: string; args: Record<string, unknown> } {
  const i = command.indexOf(" ");
  const tool = i < 0 ? command : command.slice(0, i);
  const args = i < 0 ? {} : (JSON.parse(command.slice(i + 1)) as Record<string, unknown>);
  return { tool, args };
}

/** CuaDriver.app's own binary first (its daemon holds the permissions), then the installer's link, then PATH. */
export function findCuaDriver(env: NodeJS.ProcessEnv = process.env): string | null {
  const home = env.HOME || homedir();
  const candidates = [
    "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
    join(home, "Applications/CuaDriver.app/Contents/MacOS/cua-driver"),
    join(home, ".local/bin/cua-driver"),
    ...(commandEnv(env).PATH ?? "")
      .split(delimiter)
      .filter(Boolean)
      .map((d) => join(d, "cua-driver")),
  ];
  return candidates.find((c): c is string => !!c && existsSync(c)) ?? null;
}

type Pending = { resolve: (m: RpcMessage) => void; reject: (e: Error) => void };
type RpcMessage = { id?: number; result?: unknown; error?: { message?: string } };
type ToolResult = { content?: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; isError?: boolean };

/** One `cua-driver mcp` process speaking MCP (newline-delimited JSON-RPC) over stdio. */
class CuaSession {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private buf = "";
  private stderr = "";
  private idle: ReturnType<typeof setTimeout> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  readonly ready: Promise<void>;
  exited = false;

  constructor(
    bin: string,
    private readonly onExit: () => void,
  ) {
    this.child = spawn(bin, ["mcp"], { env: commandEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child.stdout.setEncoding("utf8").on("data", (d: string) => this.read(d));
    this.child.stderr.setEncoding("utf8").on("data", (d: string) => (this.stderr = (this.stderr + d).slice(-2000)));
    this.child.on("error", (e) => this.close(`Could not start Cua Driver: ${e.message}`));
    this.child.on("exit", () => this.close(`Cua Driver stopped.${this.stderr.trim() ? ` ${this.stderr.trim().slice(-300)}` : ""}`));
    this.child.stdin.on("error", () => {}); // a write after it exited: the close above already failed the call
    this.ready = (async () => {
      await this.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "dorks", version: "1" } }, INIT_MS);
      this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    })();
    this.ready.catch(() => this.kill());
  }

  private read(d: string) {
    this.buf += d;
    for (let i = this.buf.indexOf("\n"); i >= 0; i = this.buf.indexOf("\n")) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let m: RpcMessage;
      try {
        m = JSON.parse(line) as RpcMessage;
      } catch {
        continue;
      }
      if (typeof m.id !== "number") continue; // a notification or a request of its own: nothing to answer here
      const p = this.pending.get(m.id);
      this.pending.delete(m.id);
      p?.resolve(m);
    }
  }

  private send(msg: object) {
    if (!this.exited) this.child.stdin.write(JSON.stringify(msg) + "\n");
  }

  private rpc(method: string, params: object, timeoutMs: number): Promise<unknown> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      if (this.exited) return reject(new Error("Cua Driver stopped."));
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Cua Driver did not answer within ${Math.round(timeoutMs / 1000)} s.`));
        this.kill(); // its state is unknown now; the next call starts a fresh one
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (m) => {
          clearTimeout(timer);
          if (m.error) reject(new Error(m.error.message ?? "Cua Driver refused the call."));
          else resolve(m.result);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  /** One call at a time, in order: an agent acts on what its previous call showed. */
  call<T>(method: string, params: object, timeoutMs: number): Promise<T> {
    const run = this.queue.then(async () => {
      await this.ready;
      this.touch();
      try {
        return (await this.rpc(method, params, timeoutMs)) as T;
      } finally {
        this.touch();
      }
    });
    this.queue = run.catch(() => {});
    return run;
  }

  private touch() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.kill(), IDLE_MS);
    this.idle.unref?.();
  }

  private close(reason: string) {
    if (this.exited) return;
    this.exited = true;
    clearTimeout(this.idle);
    for (const p of this.pending.values()) p.reject(new Error(reason));
    this.pending.clear();
    this.onExit();
  }

  kill() {
    if (this.exited) return;
    try {
      this.child.kill("SIGTERM");
    } catch {
      // already gone
    }
    this.close("Cua Driver stopped.");
  }
}

const sessions = new Map<string, CuaSession>();
let exitHook = false;

function sessionFor(key: string, bin: string): CuaSession {
  const open = sessions.get(key);
  if (open && !open.exited) return open;
  const s = new CuaSession(bin, () => {
    if (sessions.get(key) === s) sessions.delete(key);
  });
  sessions.set(key, s);
  if (!exitHook) {
    exitHook = true;
    process.once("exit", () => {
      for (const x of sessions.values()) x.kill();
    });
  }
  return s;
}

/** Ends a session's connection, and with it what Cua keeps for it (an agent display, its cursor). */
export function endComputer(key: string) {
  sessions.get(key)?.kill();
}

const firstLine = (s: string | undefined) => (s ?? "").split(/(?<=\.)\s|\n/)[0]!.trim();
const failed = (error: string): ComputerOutcome => ({ ok: false, exitCode: null, output: null, truncated: false, error });

/** Dorks' own tools: `list_tools` (every tool, one line each) and `describe_tool` {name} (one tool's description and input schema). */
async function catalog(session: CuaSession, tool: string, args: Record<string, unknown>, timeoutMs: number): Promise<ComputerOutcome> {
  const { tools = [] } = await session.call<{ tools?: Array<{ name: string; description?: string; inputSchema?: unknown }> }>("tools/list", {}, timeoutMs);
  if (tool === "list_tools") return { ok: true, exitCode: null, truncated: false, output: tools.map((t) => `${t.name}: ${firstLine(t.description)}`).join("\n") };
  const t = tools.find((x) => x.name === args.name);
  if (!t) return failed(`No Cua Driver tool is called ${String(args.name)}. list_tools names them all.`);
  return { ok: true, exitCode: null, truncated: false, output: `${t.name}\n\n${t.description ?? ""}\n\ninput schema:\n${JSON.stringify(t.inputSchema, null, 2)}` };
}

/** A tool's answer: its text, and its screenshots unless they are too large to carry. */
function outcomeOf(r: ToolResult): ComputerOutcome {
  const text = (r.content ?? [])
    .filter((c) => c.type === "text" && c.text)
    .map((c) => c.text!)
    .join("\n\n");
  let images = (r.content ?? []).filter((c) => c.type === "image" && c.data).map((c) => ({ data: c.data!, mimeType: c.mimeType ?? "image/png" }));
  let note = "";
  if (images.reduce((n, i) => n + i.data.length, 0) > MAX_IMAGE_BYTES) {
    images = [];
    note = "\n\n[The screenshot was too large to send; zoom into a region, or set a smaller max_image_dimension with set_config.]";
  }
  const shots = images.length ? { images } : {};
  if (r.isError) return { ...failed(text || "Cua Driver refused the call."), ...shots };
  return { ok: true, exitCode: null, output: text + note, truncated: false, ...shots };
}

/** Runs one Cua Driver tool (or one of Dorks' own, `catalog`) for a session (`key`: the dork, or a cloud session). */
export async function runComputer(key: string, command: string, timeoutMs: number, bin = findCuaDriver()): Promise<ComputerOutcome> {
  if (!bin) return failed(process.platform === "darwin" ? INSTALL_HINT : "Computer use on the owner's computer needs macOS and Cua Driver.");
  let call: { tool: string; args: Record<string, unknown> };
  try {
    call = decodeComputer(command);
  } catch {
    return failed("args must be a JSON object.");
  }
  const session = sessionFor(key, bin);
  try {
    if (call.tool === "list_tools" || call.tool === "describe_tool") return await catalog(session, call.tool, call.args, timeoutMs);
    return outcomeOf(await session.call<ToolResult>("tools/call", { name: call.tool, arguments: call.args }, timeoutMs));
  } catch (e) {
    return failed(e instanceof Error ? e.message.slice(0, 500) : "Cua Driver failed.");
  }
}
