import { spawn, type StdioOptions } from "node:child_process";
import { accessSync, constants, existsSync, realpathSync } from "node:fs";
import { constants as osConstants, homedir } from "node:os";
import { delimiter, join } from "node:path";
import { isatty } from "node:tty";
import { describeRpcError, socketOf, type Io } from "./dorks";
import { findPrUrls, prLabel } from "./pr-ref";
import { rpcCall } from "./rpc";

// The `gh` shim: the bridge binary run as `gh`, installed ahead of the real gh on PATH. It asks the bridge for the current GitHub
// token (they expire hourly, so a static GH_TOKEN would go stale), runs the real gh with it in GH_TOKEN, and passes stdio and the exit
// code through untouched. The token travels only over the socket and in the child's environment: never in argv, never on disk.
// After a successful command that creates PRs it subscribes the dork to the PR URLs the command printed. Agents never open draft PRs:
// `--draft` is dropped from the commands that create them unless the owner allows drafts (`DORKS_DRAFT_PRS=1`, e.g. a shared variable).

/** Commands whose successful output lists the PRs they just created, and whether the URLs may also be on stderr. */
const CREATES_PRS: { args: string[]; stderrToo: boolean }[] = [
  { args: ["pr", "create"], stderrToo: false },
  { args: ["stack", "submit"], stderrToo: true },
  { args: ["stack", "link"], stderrToo: true },
];
/** The `gh stack` extension (github/gh-stack) every agent's gh has: installed on first use where the machine's gh lacks it. */
const GH_STACK = { repo: "github/gh-stack", pin: "v0.2.0" };
const INSTALL_WAIT_MS = 120_000;
const CAPTURE_MAX = 1024 * 1024;
const SUB_WAIT_MS = 12_000;
/** The PR gate may ask a small model whether the change was tested. */
const GATE_WAIT_MS = 45_000;
const LOOKUP_WAIT_MS = 5_000;

function hasFlag(argv: string[], names: string[]): boolean {
  return argv.some(
    (a, i) =>
      i >= 2 &&
      names.some((n) => (n.startsWith("--") ? a === n || a.startsWith(`${n}=`) : a === n || (a.length > 2 && a.startsWith(n) && !a.startsWith("--")))),
  );
}

/**
 * Whether the shim can pipe a PR-creating command's output without breaking an interactive prompt.
 * Non-TTY stdout is always piped; in a PTY (e.g. an agent harness that allocates one), we still pipe when the flags already make
 * the command non-interactive (`gh pr create --title … --body …`, `--fill`, `gh stack submit --auto`, `gh stack link`).
 */
export function shouldCapture(rule: { args: string[]; stderrToo: boolean } | undefined, argv: string[], env: NodeJS.ProcessEnv, tty: boolean): boolean {
  if (!rule) return false;
  if (!tty) return true;
  if (env.GH_PROMPT_DISABLED && env.GH_PROMPT_DISABLED !== "0" && env.GH_PROMPT_DISABLED !== "false") return true;
  const cmd = rule.args.join(" ");
  if (cmd === "pr create") {
    return (
      hasFlag(argv, ["--fill", "-f", "--fill-first", "--fill-verbose", "--web", "-w"]) ||
      (hasFlag(argv, ["--title", "-t"]) && hasFlag(argv, ["--body", "-b", "--body-file", "-F"]))
    );
  }
  if (cmd === "stack submit") return hasFlag(argv, ["--auto"]);
  if (cmd === "stack link") return true;
  return false;
}

/** When an interactive `gh pr create` ran with inherited stdio on a TTY, ask gh for the current branch's PR URL. */
function lookupCreatedPr(gh: string, argv: string[], env: NodeJS.ProcessEnv): Promise<string> {
  const viewArgs = ["pr", "view", "--json", "url", "-q", ".url"];
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i]!;
    if ((a === "-R" || a === "--repo") && argv[i + 1]) {
      viewArgs.push("-R", argv[++i]!);
      break;
    }
    if (a.startsWith("--repo=") || a.startsWith("-R=")) {
      viewArgs.push(a);
      break;
    }
  }
  return new Promise((resolve) => {
    const child = spawn(gh, viewArgs, { env, stdio: ["ignore", "pipe", "ignore"], timeout: LOOKUP_WAIT_MS });
    let out = "";
    child.stdout?.on("data", (d: Buffer) => out.length < 4096 && (out += d.toString("utf8")));
    child.on("error", () => resolve(""));
    child.on("close", (c) => resolve(c === 0 ? out : ""));
  });
}

/** The draft flags of the commands that create PRs (`-d` is `gh pr create`'s short form). */
const DRAFT_FLAGS: Record<string, string[]> = { "pr create": ["--draft", "-d", "--draft=true"], "stack submit": ["--draft", "--draft=true"], "stack link": [] };
/** `gh stack` commands that open PRs as drafts unless told `--open` (`submit --auto`, and `submit` outside a terminal). */
const NEEDS_OPEN = new Set(["stack submit", "stack link"]);

/**
 * A PR create without its draft flag, unless the owner allows drafts; a `gh stack` one with `--open`, which it otherwise leaves out
 * (it opens drafts then). A draft waits for someone to notice and mark it ready; the agent marks one ready (`gh pr ready`) only when
 * the user asks.
 */
export function withoutDraft(argv: string[], env: NodeJS.ProcessEnv): { argv: string[]; dropped: boolean } {
  const cmd = argv.slice(0, 2).join(" ");
  const flags = DRAFT_FLAGS[cmd];
  if (!flags || env.DORKS_DRAFT_PRS === "1" || argv.includes("-h") || argv.includes("--help")) return { argv, dropped: false };
  const out = argv.filter((a, i) => i < 2 || !flags.includes(a));
  const dropped = out.length !== argv.length;
  if (NEEDS_OPEN.has(cmd) && !out.includes("--open")) out.push("--open");
  return { argv: out, dropped };
}

/** Where gh keeps its extensions: XDG_DATA_HOME/gh/extensions, else ~/.local/share/gh/extensions (gh ignores GH_DATA_DIR for them). */
function ghExtensionsDir(env: NodeJS.ProcessEnv) {
  return join(env.XDG_DATA_HOME || join(env.HOME || homedir(), ".local", "share"), "gh", "extensions");
}

/**
 * `gh stack …` on a machine whose gh lacks the extension (a Mac running local sessions, a build that predates it): installs the
 * pinned release first, saying so, so stacks work wherever an agent runs. A failed install is one stderr line; gh then says what it says.
 */
async function ensureGhStack(gh: string, argv: string[], env: NodeJS.ProcessEnv, io: Io) {
  if (argv[0] !== "stack" || existsSync(join(ghExtensionsDir(env), "gh-stack"))) return;
  io.err(`dorks: installing the gh stack extension (${GH_STACK.repo} ${GH_STACK.pin}) for stacked PRs\n`);
  const code = await new Promise<number>((resolve) => {
    const child = spawn(gh, ["extension", "install", GH_STACK.repo, "--pin", GH_STACK.pin], { env, stdio: ["ignore", "ignore", "pipe"], timeout: INSTALL_WAIT_MS });
    let err = "";
    child.stderr?.on("data", (d: Buffer) => err.length < 2000 && (err += d.toString("utf8")));
    child.on("error", () => resolve(127));
    child.on("close", (c) => {
      if (c !== 0 && err.trim()) io.err(`dorks: ${err.trim().split("\n").at(-1)}\n`);
      resolve(c ?? 1);
    });
  });
  if (code !== 0) io.err(`dorks: could not install gh stack; run \`gh extension install ${GH_STACK.repo}\` and try again\n`);
}

function isExecutable(path: string) {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** `DORKS_REAL_GH`, else the first `gh` on PATH that is not this shim (compared by real path, so symlinks to the bundle are skipped). */
export function findRealGh(env: NodeJS.ProcessEnv, self: string): string | null {
  if (env.DORKS_REAL_GH) return isExecutable(env.DORKS_REAL_GH) ? env.DORKS_REAL_GH : null;
  const me = realpathSync(self);
  for (const dir of (env.PATH ?? "").split(delimiter).filter(Boolean)) {
    const candidate = join(dir, "gh");
    if (isExecutable(candidate) && realpathSync(candidate) !== me) return candidate;
  }
  return null;
}

export async function runGhShim(given: string[], env: NodeJS.ProcessEnv, self: string, io: Io): Promise<number> {
  const { argv, dropped } = withoutDraft(given, env);
  if (dropped) io.err("dorks: opening it ready for review, not as a draft (agents do not open drafts; DORKS_DRAFT_PRS=1 allows them)\n");
  const gh = findRealGh(env, self);
  if (!gh) {
    io.err("gh: the real gh is not installed in this box (set DORKS_REAL_GH or put it on PATH)\n");
    return 127;
  }
  const sock = socketOf(env);
  const childEnv = { ...env };
  if (sock) {
    try {
      childEnv.GH_TOKEN = (await rpcCall<{ token: string }>(sock, "token", { host: "github.com" })).token;
    } catch (e) {
      io.err(`dorks: no GitHub token for gh (${describeRpcError(e)}); running it without\n`);
    }
  }

  await ensureGhStack(gh, argv, childEnv, io);
  const rule = argv.includes("-h") || argv.includes("--help") ? undefined : CREATES_PRS.find((r) => r.args.every((a, i) => argv[i] === a));
  // The PR gate (hooks.ts): tested, then verified, before a PR opens. Claude meets it in PreToolUse; this is where Codex does. It
  // fails open: a bridge that cannot answer never keeps a PR from opening.
  if (rule && sock) {
    const gate = await rpcCall<{ reason?: string | null } | null>(sock, "hook.prGate", { cwd: process.cwd(), argv }, GATE_WAIT_MS).catch(() => null);
    if (gate?.reason) {
      io.err((gate.reason.startsWith("Dorks:") ? "" : "dorks: not opened yet.\n") + gate.reason + "\n");
      return 1;
    }
  }
  const capture = shouldCapture(rule, argv, childEnv, isatty(1));
  const stdio: StdioOptions = ["inherit", capture ? "pipe" : "inherit", capture && rule!.stderrToo ? "pipe" : "inherit"];
  const child = spawn(gh, argv, { env: childEnv, stdio });
  let seen = "";
  const watch = (stream: NodeJS.ReadableStream | null, sink: "stdout" | "stderr") => {
    if (!stream) return;
    stream.on("data", (d: Buffer) => seen.length < CAPTURE_MAX && (seen += d.toString("utf8")));
    stream.pipe(process[sink], { end: false });
  };
  watch(child.stdout, "stdout");
  watch(child.stderr, "stderr");

  // A terminal delivers ^C to gh itself; otherwise relay the signals so killing the shim stops gh. (isatty, not process.stdin: touching
  // that can switch the descriptor we share with gh to non-blocking mode.)
  const relay = (["SIGTERM", "SIGHUP", ...(isatty(0) ? [] : ["SIGINT"])] as NodeJS.Signals[]).map((sig) => {
    const h = () => child.kill(sig);
    process.on(sig, h);
    return () => process.off(sig, h);
  });
  const code = await new Promise<number>((resolve) => {
    child.on("error", () => {
      io.err("gh: could not start the real gh\n");
      resolve(127);
    });
    child.on("close", (c, sig) => resolve(c ?? 128 + (sig ? osConstants.signals[sig] : 0)));
  });
  relay.forEach((off) => off());

  if (code === 0 && sock && rule) {
    await subscribeTo(sock, await createdPrOutput(gh, rule, argv, childEnv, capture, seen), io);
  }
  return code;
}

async function createdPrOutput(
  gh: string,
  rule: { args: string[]; stderrToo: boolean },
  argv: string[],
  env: NodeJS.ProcessEnv,
  capture: boolean,
  seen: string,
): Promise<string> {
  if (capture || rule.args.join(" ") !== "pr create") return seen;
  return lookupCreatedPr(gh, argv, env);
}

/** Best effort and quiet: a failure costs one stderr line and never changes gh's exit code. */
async function subscribeTo(sock: string, output: string, io: Io) {
  const failed: string[] = [];
  let reason = "";
  for (const ref of findPrUrls(output)) {
    try {
      await rpcCall(sock, "pr.sub", { ...ref, source: "auto" }, SUB_WAIT_MS);
    } catch (e) {
      failed.push(prLabel(ref));
      reason = describeRpcError(e);
    }
  }
  if (failed.length) io.err(`dorks: could not subscribe to ${failed.join(", ")} (${reason}); run \`dorks pr sub\` to retry\n`);
}
