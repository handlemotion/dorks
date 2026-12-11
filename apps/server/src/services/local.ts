import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve, sep } from "node:path";
import type { LocalKind } from "@dorks/shared";
import { fail, touch, type App } from "../app";
import { localAlwaysAllow, setLocalAlwaysAllow } from "./settings";
import { decodeComputer, DEFAULT_TIMEOUT_S as COMPUTER_TIMEOUT_S, encodeComputer, runComputer, type ComputerImage } from "./computer";

// Local access (docs/local-access.md): a Dorks Cloud session's agent runs in a box the cloud drives, but this computer is the
// owner's own. When the agent needs something that only exists here (a CLI that is signed in, a file, a local service), it asks
// ("can I run `xcrun simctl list` in ~/app?"). The request reaches this server through the relay, from dorks-cloud, as the person who
// started the session and linked this computer (only they: phoneLink.ts admits nothing else on these paths). The cloud keeps the
// request, the chat card and the per-session answer; this server keeps its own switches: Agents can ask Off refuses every request,
// and Always allow (`localAlwaysAllow`) lets one run without the cloud asking. A run lives in memory only: a restart ends it (the exit
// hook below kills its process group) and the cloud reports that.
//
// A third kind, `computer`, drives the owner's apps in the background through Cua Driver (services/computer.ts) under the same
// permission; its screenshots go back to the agent from memory and are never stored.

export const DEFAULT_TIMEOUT_S = 120;
export const MAX_TIMEOUT_S = 600;
export const MAX_COMMAND_CHARS = 4_000;
export const MAX_REASON_CHARS = 500;
export const MAX_PATH_CHARS = 1_024;
export const MAX_READ_BYTES = 256 * 1024;
export const OUTPUT_HEAD = 16 * 1024; // what the agent gets back from a command: the start and the end of its output
export const OUTPUT_TAIL = 48 * 1024;
export const MAX_WAIT_MS = 8_000; // one wait; the cloud gives this computer 10 s per call
const KILL_GRACE_MS = 3_000;
const SETTING = "local_access";

/** Where a Finder-launched app should also look for tools (its PATH is minimal). */
const EXTRA_PATH = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
/** Never handed to a command the agent runs: the server's own configuration and the credentials it was started with. */
const SCRUBBED_ENV = /^(DORKS_|CLAUDE_CODE_|ANTHROPIC_|BOAT_|SIM_|WURMHOL_|DOPPLER_)|^(GH_TOKEN|GITHUB_TOKEN|SESSION_INGRESS_URL)$/;

/** A session allowed to use this computer. None are kept here: a cloud session's answer lives in its own chat. */
export interface LocalSessionView {
  dorkId: string;
  dorkTitle: string;
  allowedAt: number;
}

// ---------------------------------------------------------------- the owner's switches

/** On unless the owner turned it off: a request only asks, so being able to ask is harmless. */
export const localAccessEnabled = (app: App) => app.db.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", SETTING)?.value !== "off";

export function localAccessView(app: App): { enabled: boolean; sessions: LocalSessionView[] } {
  return { enabled: localAccessEnabled(app), sessions: [] };
}

/** Turning it off also ends Always allow; the cloud's requests are refused until it is on again. */
export function setLocalAccess(app: App, enabled: unknown) {
  if (typeof enabled !== "boolean") fail("invalid", "enabled must be a boolean");
  app.db.tx(() => {
    app.db.run("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", SETTING, enabled ? "ask" : "off");
    if (!enabled) setLocalAlwaysAllow(app, false);
    touch(app, { t: "settings" });
  });
}

// ---------------------------------------------------------------- paths

/** `~` and `~/x` are the owner's home; anything else must be absolute. Returns a normalized absolute path. */
export function expandPath(p: string, home = homedir()): string {
  const t = p.trim();
  const expanded = t === "~" ? home : t.startsWith("~/") ? join(home, t.slice(2)) : t;
  if (!isAbsolute(expanded)) fail("invalid", "Give an absolute path or one that starts with ~/ (the owner's home folder).");
  return resolve(expanded);
}

const realOrNull = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

const within = (file: string, dir: string) => file === dir || file.startsWith(dir.endsWith(sep) ? dir : dir + sep);

// ---------------------------------------------------------------- the request

const str = (v: unknown, what: string, max: number, required = true): string | undefined => {
  if (v === undefined || v === null || (typeof v === "string" && !v.trim())) {
    if (required) fail("invalid", `${what} is required.`);
    return undefined;
  }
  if (typeof v !== "string") return fail("invalid", `${what} must be a string.`);
  if (v.length > max) fail("invalid", `${what} is longer than ${max} characters.`);
  if (v.includes("\0")) fail("invalid", `${what} contains a NUL character.`);
  return v.trim();
};

/** What the agent asks for, checked. */
function parseAsk(args: Record<string, unknown>) {
  const kind = args.kind;
  if (kind !== "run" && kind !== "read" && kind !== "computer") return fail("invalid", "kind must be run, read or computer.");
  if (kind === "computer") return { kind: kind as LocalKind, ...parseComputer(args), cwd: undefined, path: undefined };
  const reason = str(args.reason, "reason", MAX_REASON_CHARS)!;
  const command = kind === "run" ? str(args.command, "command", MAX_COMMAND_CHARS) : undefined;
  const cwd = kind === "run" ? expandPath(str(args.cwd, "cwd", MAX_PATH_CHARS, false) ?? "~") : undefined;
  const path = kind === "read" ? expandPath(str(args.path, "path", MAX_PATH_CHARS)!) : undefined;
  let timeoutS = DEFAULT_TIMEOUT_S;
  if (args.timeoutSeconds !== undefined) {
    const t = args.timeoutSeconds;
    if (typeof t !== "number" || !Number.isInteger(t) || t < 1 || t > MAX_TIMEOUT_S) fail("invalid", `timeoutSeconds must be an integer from 1 to ${MAX_TIMEOUT_S}.`);
    timeoutS = t as number;
  }
  return { kind: kind as LocalKind, reason, command, cwd, path, timeoutS };
}

/** A Cua Driver call: `tool` and `args` from the agent, or the `command` they were stored as (a cloud session's request). */
function parseComputer(args: Record<string, unknown>) {
  let command: string;
  try {
    const stored = args.tool === undefined ? decodeComputer(str(args.command, "command", MAX_COMMAND_CHARS)!) : null;
    command = stored ? encodeComputer(stored.tool, stored.args) : encodeComputer(args.tool, args.args);
  } catch (e) {
    return fail("invalid", e instanceof Error ? e.message : "Give a tool and its args.");
  }
  if (command.length > MAX_COMMAND_CHARS) fail("invalid", `The call is longer than ${MAX_COMMAND_CHARS} characters.`);
  const reason = str(args.reason, "reason", MAX_REASON_CHARS, false) ?? "Use apps on your computer in the background";
  let timeoutS = COMPUTER_TIMEOUT_S;
  const t = args.timeoutSeconds;
  if (t !== undefined) {
    if (typeof t !== "number" || !Number.isInteger(t) || t < 1 || t > MAX_TIMEOUT_S) fail("invalid", `timeoutSeconds must be an integer from 1 to ${MAX_TIMEOUT_S}.`);
    timeoutS = t as number;
  }
  return { reason, command, timeoutS };
}

const OFF_MESSAGE = "The owner turned off access to their computer (Settings, Your computer). Ask them in your reply to run it themselves, or to turn it back on.";

// ---------------------------------------------------------------- doing it

export interface Outcome {
  ok: boolean;
  exitCode: number | null;
  output: string | null;
  truncated: boolean;
  error?: string;
  images?: ComputerImage[];
}

/** The owner's login shell and PATH (as a terminal would have them), without the server's own variables. */
export function commandEnv(env: NodeJS.ProcessEnv = process.env, interactive = false): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !SCRUBBED_ENV.test(k)) out[k] = v;
  const path = (out.PATH ?? "").split(delimiter).filter(Boolean);
  out.PATH = [...path, ...EXTRA_PATH.filter((d) => !path.includes(d))].join(delimiter);
  out.HOME ??= homedir();
  out.TERM = "dumb";
  out.NO_COLOR = "1";
  // Most tools then skip prompts and spinners: there is no one at a keyboard. A connect flow's login opens the browser for its owner.
  if (interactive) delete out.CI;
  else out.CI = "1";
  return out;
}

export function loginShell(env: NodeJS.ProcessEnv = process.env): string {
  const s = env.SHELL;
  if (s && isAbsolute(s) && existsSync(s)) return s;
  return process.platform === "darwin" ? "/bin/zsh" : existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh";
}

/** Keeps the start and the end of a stream, counting what falls between. */
export class HeadTail {
  private head = "";
  private tail = "";
  private dropped = 0;
  constructor(
    private readonly headMax = OUTPUT_HEAD,
    private readonly tailMax = OUTPUT_TAIL,
  ) {}
  push(s: string) {
    if (this.head.length < this.headMax) {
      const take = s.slice(0, this.headMax - this.head.length);
      this.head += take;
      s = s.slice(take.length);
    }
    if (!s) return;
    this.tail += s;
    if (this.tail.length > this.tailMax) {
      this.dropped += this.tail.length - this.tailMax;
      this.tail = this.tail.slice(-this.tailMax);
    }
  }
  get truncated() {
    return this.dropped > 0;
  }
  text() {
    return this.dropped ? `${this.head}\n… ${this.dropped} characters omitted …\n${this.tail}` : this.head + this.tail;
  }
}

/**
 * Process groups of allowed commands still running. Their time limits are timers in this process, so when the server exits (quit,
 * restart, crash) it ends them too: a command must never outlive its time limit.
 */
const runningGroups = new Set<number>();
let exitHookInstalled = false;
function trackGroup(pid: number) {
  runningGroups.add(pid);
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once("exit", () => {
    for (const g of runningGroups) {
      try {
        process.kill(-g, "SIGKILL");
      } catch {
        // already gone
      }
    }
  });
}

/** Runs one command in the owner's login shell, stdin closed, its whole process group killed at the timeout. */
export function runCommand(command: string, cwd: string, timeoutMs: number, env = process.env, opts: { interactive?: boolean } = {}): Promise<Outcome> {
  let st;
  try {
    st = statSync(cwd);
  } catch {
    return Promise.resolve({ ok: false, exitCode: null, output: null, truncated: false, error: `The folder ${cwd} does not exist on the owner's computer.` });
  }
  if (!st.isDirectory()) return Promise.resolve({ ok: false, exitCode: null, output: null, truncated: false, error: `${cwd} is not a folder.` });
  return new Promise((done) => {
    const out = new HeadTail();
    const child = spawn(loginShell(env), ["-lc", command], { cwd, env: commandEnv(env, opts.interactive), stdio: ["ignore", "pipe", "pipe"], detached: true, windowsHide: true });
    if (child.pid) trackGroup(child.pid);
    let timedOut = false;
    const killGroup = (signal: NodeJS.Signals) => {
      try {
        if (child.pid) process.kill(-child.pid, signal);
      } catch {
        child.kill(signal);
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup("SIGTERM");
      setTimeout(() => killGroup("SIGKILL"), KILL_GRACE_MS).unref?.();
    }, timeoutMs);
    child.stdout!.setEncoding("utf8").on("data", (d: string) => out.push(d));
    child.stderr!.setEncoding("utf8").on("data", (d: string) => out.push(d));
    child.on("error", (e) => {
      clearTimeout(timer);
      if (child.pid) runningGroups.delete(child.pid);
      done({ ok: false, exitCode: null, output: null, truncated: false, error: `Could not start the shell: ${e.message.slice(0, 200)}` });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      // Whatever the command left running in the background (`cmd &`) would escape its time limit: end the rest of its group too.
      killGroup("SIGKILL");
      if (child.pid) runningGroups.delete(child.pid);
      const output = out.text();
      if (timedOut) return done({ ok: false, exitCode: code, output, truncated: out.truncated, error: `Stopped after ${Math.round(timeoutMs / 1000)} s (the time limit).` });
      done({ ok: code === 0, exitCode: code ?? (signal ? 128 : null), output, truncated: out.truncated });
    });
  });
}

/** Reads one text file. Never Dorks' own data (its keys and database), never a binary, at most MAX_READ_BYTES. */
export function readText(app: App, path: string): Outcome {
  const real = realOrNull(path);
  if (!real) return { ok: false, exitCode: null, output: null, truncated: false, error: `${path} does not exist on the owner's computer.` };
  const dataDir = realOrNull(app.cfg.dataDir) ?? app.cfg.dataDir;
  if (within(real, dataDir)) return { ok: false, exitCode: null, output: null, truncated: false, error: "That file belongs to Dorks itself and is never shared." };
  const st = statSync(real);
  if (!st.isFile()) return { ok: false, exitCode: null, output: null, truncated: false, error: `${path} is not a file.` };
  const fd = openSync(real, "r");
  try {
    const buf = Buffer.alloc(Math.min(st.size, MAX_READ_BYTES));
    const n = readSync(fd, buf, 0, buf.length, 0);
    const bytes = buf.subarray(0, n);
    if (bytes.subarray(0, 8192).includes(0)) return { ok: false, exitCode: null, output: null, truncated: false, error: `${path} is a binary file; only text files can be read.` };
    return { ok: true, exitCode: null, output: bytes.toString("utf8"), truncated: st.size > MAX_READ_BYTES };
  } finally {
    closeSync(fd);
  }
}

// ---------------------------------------------------------------- a cloud session's runs

interface RemoteRun {
  status: "running" | "done" | "failed";
  outcome?: Outcome;
  finishedAt?: number;
}

const REMOTE_KEEP_MS = 30 * 60_000; // a finished run's result, for the cloud's next wait
const REMOTE_MAX = 200;
const remoteRuns = new WeakMap<App, Map<string, RemoteRun>>();
const runsOf = (app: App) => {
  let m = remoteRuns.get(app);
  if (!m) remoteRuns.set(app, (m = new Map()));
  return m;
};

/** The cloud's answer for a run: `running`, or settled with the command's output or the file's text. */
export interface RemoteRunView {
  runId: string;
  status: RemoteRun["status"];
  exitCode?: number | null;
  output?: string;
  truncated?: boolean;
  error?: string;
  images?: ComputerImage[];
}

const remoteView = (runId: string, r: RemoteRun): RemoteRunView => {
  const o = r.outcome;
  if (!o) return { runId, status: r.status };
  return {
    runId,
    status: r.status,
    exitCode: o.exitCode,
    ...(o.output !== null ? { output: o.output, truncated: o.truncated } : {}),
    ...(o.error ? { error: o.error } : {}),
    ...(o.images?.length ? { images: o.images } : {}),
  };
};

/**
 * A cloud session's request. `allowed`: the owner already allowed that session (in its chat, on the cloud). `always`: they just
 * answered Always allow there, which turns on this computer's `localAlwaysAllow`. Answers
 * `{status: "ask"}` when neither covers it (the cloud then shows the card and asks again once answered), else starts it.
 */
export function remoteLocal(app: App, args: Record<string, unknown>): { status: "ask" } | (RemoteRunView & { via: "session" | "always" }) {
  if (!localAccessEnabled(app)) return fail("forbidden", OFF_MESSAGE);
  const ask = parseAsk(args);
  if (args.always === true) app.db.tx(() => setLocalAlwaysAllow(app, true));
  const always = localAlwaysAllow(app);
  if (args.allowed !== true && !always) return { status: "ask" };
  const runs = runsOf(app);
  const now = app.now();
  for (const [id, r] of runs) if (r.finishedAt !== undefined && (now - r.finishedAt > REMOTE_KEEP_MS || runs.size >= REMOTE_MAX)) runs.delete(id);
  if (runs.size >= REMOTE_MAX) return fail("conflict", "Too many commands are running on this computer; wait for one to finish.");
  const runId = app.uuid();
  const run: RemoteRun = { status: "running" };
  runs.set(runId, run);
  void (async () => {
    let o: Outcome;
    try {
      // A cloud session's computer calls share one Cua connection per session (`session`: its id on the cloud).
      const session = `cloud:${typeof args.session === "string" ? args.session.slice(0, 100) : "default"}`;
      o =
        ask.kind === "computer"
          ? await runComputer(session, ask.command!, ask.timeoutS * 1000)
          : ask.kind === "run"
            ? await runCommand(ask.command!, ask.cwd!, ask.timeoutS * 1000)
            : readText(app, ask.path!);
    } catch (e) {
      o = { ok: false, exitCode: null, output: null, truncated: false, error: e instanceof Error ? e.message.slice(0, 300) : "failed" };
    }
    run.outcome = o;
    run.status = o.ok ? "done" : "failed";
    run.finishedAt = app.now();
  })();
  return { ...remoteView(runId, run), via: args.allowed === true ? "session" : "always" };
}

/** The cloud waits for a run: returns once it settled, or after `waitMs` (at most 8 s) still running. */
export async function waitRemoteLocal(app: App, runId: string, waitMs: number | undefined): Promise<RemoteRunView> {
  const budget = waitMs !== undefined && Number.isFinite(waitMs) ? Math.min(Math.max(waitMs, 0), MAX_WAIT_MS) : MAX_WAIT_MS;
  const deadline = app.now() + budget;
  for (;;) {
    const r = runsOf(app).get(runId);
    if (!r) return fail("not_found", "Dorks restarted on the owner's computer while this ran; it may or may not have finished.");
    if (r.status !== "running" || app.now() >= deadline) return remoteView(runId, r);
    await app.sleep(250);
  }
}
