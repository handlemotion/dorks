// The slow-check guard: before a shell command runs, a whole-suite test run or a whole-workspace typecheck is sent back with the exact
// command that covers what changed, so an agent waits seconds for its answer and CI runs the rest. Every agent with a hook that runs
// before a command meets it: Claude Code and Devin in PreToolUse (hooks.ts), Codex and Antigravity through "hook.guard".
//
// It reads the workspace rather than guessing from the command: "pnpm test" in a small repository is let through. What it stops is
//   - a test, typecheck or check script run over a whole monorepo (its root, or -r), and
//   - one package's whole suite when that has SUITE_FILES test files or more.
// A run that names files, a pattern or "--changed" is never stopped, nor is anything with DORKS_ALLOW_BROAD=1.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/** Git as the agent's user: its stdout, or null when it fails. */
export type GitRead = (args: string[], cwd: string) => Promise<string | null>;

type Kind = "test" | "typecheck" | "check";
interface Run {
  kind: Kind;
  /** Where it runs. */
  dir: string;
  /** Over every package (-r, --workspaces, turbo). */
  recursive: boolean;
  /** The one package it is filtered to, by name or path. */
  filter?: string;
  /** A test runner called by name, not through a script. */
  direct: boolean;
  text: string;
}

/** A package's suite with this many test files is worth narrowing (40 files take this repository's packages 40 s and more). */
const SUITE_FILES = 20;
/** More changed files than this and the runner is asked to find them itself. */
const MAX_NAMED = 8;
const MAX_PACKAGES = 4;
const ALLOW = /\bDORKS_ALLOW_BROAD=1\b/;

// ------------------------------------------------------------------ reading the command

/** Reads a command into its simple commands. Each reader takes the text at `at` and moves past it. */
class CommandReader {
  private out: string[][] = [];
  private words: string[] = [];
  private word: string | null = null;
  private heredocs: string[] = [];
  private at = 0;

  constructor(private text: string) {}

  read(): string[][] {
    for (; this.at < this.text.length; this.at++) {
      const c = this.text[this.at]!;
      if (c === "\\") this.escaped();
      else if (c === "'" || c === '"') this.quoted();
      else if (c === "#" && this.word === null) this.comment();
      else if (c === ">" || c === "<") this.redirection();
      else if (c === "\n") this.newline();
      else if (";|&()".includes(c)) this.endCommand();
      else if (/\s/.test(c)) this.endWord();
      else this.add(c);
    }
    this.endCommand();
    return this.out;
  }

  private add(s: string) {
    this.word = (this.word ?? "") + s;
  }

  private endWord() {
    if (this.word !== null) this.words.push(this.word);
    this.word = null;
  }

  private endCommand() {
    this.endWord();
    if (this.words.length) this.out.push(this.words);
    this.words = [];
  }

  private escaped() {
    const next = this.text[++this.at];
    if (next !== "\n" && next !== undefined) this.add(next);
  }

  private quoted() {
    const end = closingQuote(this.text, this.at);
    this.add(this.text.slice(this.at + 1, end));
    this.at = end;
  }

  private comment() {
    while (this.at + 1 < this.text.length && this.text[this.at + 1] !== "\n") this.at++;
  }

  /** A redirection's descriptor and target are not arguments; a here-document's body, further down, is not commands. */
  private redirection() {
    if (this.word !== null && /^\d+$/.test(this.word)) this.word = null;
    this.endWord();
    const rest = this.text.slice(this.at);
    const heredoc = /^<<-?\s*(['"]?)([\w.-]+)\1/.exec(rest);
    if (heredoc) this.heredocs.push(heredoc[2]!);
    this.at += (heredoc ?? /^(?:<<<|[<>]+[&|]?)\s*[^\s;&|()'"]*/.exec(rest)!)[0].length - 1;
  }

  private newline() {
    this.endCommand();
    if (this.heredocs.length) this.at = skipHeredocs(this.text, this.at, this.heredocs.splice(0));
  }
}

/** The command's simple commands as words, with quotes removed. Text inside quotes, here-documents and comments is never a command. */
export const simpleCommands = (command: string): string[][] => new CommandReader(command).read();

function closingQuote(s: string, open: number): number {
  for (let i = open + 1; i < s.length; i++) {
    if (s[open] === '"' && s[i] === "\\") i++;
    else if (s[i] === s[open]) return i;
  }
  return s.length;
}

/** The index of the newline that ends the last here-document's closing line. */
function skipHeredocs(s: string, newline: number, ends: string[]): number {
  let at = newline;
  for (const end of ends) {
    for (;;) {
      const next = s.indexOf("\n", at + 1);
      const line = s.slice(at + 1, next < 0 ? s.length : next);
      at = next < 0 ? s.length : next;
      if (line.trim() === end || next < 0) break;
    }
  }
  return at;
}

const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const SHELLS = new Set(["bash", "sh", "zsh"]);
const MANAGERS = new Set(["pnpm", "npm", "yarn", "bun"]);
/** Runner options that take their value as the next word, so it is not a file to run. */
const VALUED = /^(?:-c|--config|-r|--root|--dir|--reporter|--outputFile|--environment|--pool|--maxWorkers|--minWorkers|--testTimeout|--timeout|--bail|--retry|--mode)$/;
/** Options that already narrow a run, or do not run anything. */
const NARROWS =
  /^(?:--changed|--related|--findRelatedTests|--onlyChanged|-o|-t|--testNamePattern|--testPathPattern|--testPathPatterns|--test-name-pattern|--project|--shard|--listTests|--help|-h|--version)(?:=|$)/;

/** Whether a runner's arguments pick tests: a file or pattern, or an option that narrows. */
function narrowed(args: string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (NARROWS.test(a)) return true;
    if (VALUED.test(a)) i++;
    else if (!a.startsWith("-") && a !== ".") return true;
  }
  return false;
}

/** The words without what only wraps the command: variables, timeout, time, env. */
function unwrap(words: string[]): string[] {
  let w = words;
  for (;;) {
    const head = w[0] ?? "";
    if (ASSIGNMENT.test(head) || ["time", "nohup", "command", "exec", "env", "corepack", "do", "then", "!", "{"].includes(head)) w = w.slice(1);
    else if (head === "timeout" || head === "nice") {
      let i = 1;
      while (w[i]?.startsWith("-")) i += /^-[ksn]$/.test(w[i]!) ? 2 : 1;
      w = w.slice(head === "timeout" ? i + 1 : i);
    } else return w;
  }
}

const scriptKind = (name: string): Kind | null =>
  /^(?:test|t|tst|test:(?:all|ci|unit|run))$/.test(name) ? "test" : /^(?:typecheck|type-check|check-types|tsc)$/.test(name) ? "typecheck" : name === "check" ? "check" : null;

/** A test runner called by name ("vitest run", "vp test", "jest", "bun test"), when nothing narrows it. */
function runnerCall(words: string[], dir: string, text: string): Run | null {
  const [bin, ...rest] = words;
  let args: string[] | null = null;
  if (bin === "vitest") args = ["run", "watch", "dev"].includes(rest[0] ?? "") ? rest.slice(1) : rest;
  else if (bin === "vp" && rest[0] === "test") args = ["run", "watch"].includes(rest[1] ?? "") ? rest.slice(2) : rest.slice(1);
  else if (bin === "jest") args = rest;
  else if (bin === "bun" && rest[0] === "test") args = rest.slice(1);
  if (!args || narrowed(args)) return null;
  return { kind: "test", dir, recursive: false, direct: true, text };
}

function turboCall(args: string[], dir: string, text: string): Run | null {
  if (args.some((a) => /^(?:--filter|-F|--affected)(?:=|$)/.test(a))) return null;
  const kind = args
    .filter((a) => a !== "run" && !a.startsWith("-"))
    .map(scriptKind)
    .find(Boolean);
  return kind ? { kind, dir, recursive: true, direct: false, text } : null;
}

interface ManagerOptions {
  dir: string;
  recursive: boolean;
  filters: string[];
  rest: string[];
}

/** A package manager's own options, up to its first word that is not one. */
function managerOptions(words: string[], dir: string): ManagerOptions {
  const o: ManagerOptions = { dir, recursive: false, filters: [], rest: [] };
  let i = 1;
  for (; i < words.length && words[i]!.startsWith("-"); i++) {
    const [flag, inline] = split(words[i]!);
    const value = () => inline ?? words[++i] ?? "";
    if (flag === "-r" || flag === "--recursive" || flag === "--workspaces") o.recursive = true;
    else if (["--filter", "-F", "--workspace"].includes(flag) || (flag === "-w" && words[0] === "npm")) o.filters.push(value());
    else if (["-C", "--dir", "--cwd", "--prefix"].includes(flag)) o.dir = resolve(o.dir, value());
  }
  o.rest = words.slice(i);
  return o;
}

function split(flag: string): [string, string | undefined] {
  const eq = flag.indexOf("=");
  return eq < 0 ? [flag, undefined] : [flag.slice(0, eq), flag.slice(eq + 1)];
}

function managerCall(words: string[], dir: string, text: string): Run | null {
  if (words[0] === "bun" && words[1] === "test") return runnerCall(words, dir, text);
  const o = managerOptions(words, dir);
  // Several packages, or a pattern of them, were picked on purpose.
  if (o.filters.length > 1 || o.filters.some((f) => /[*{}[\]!^]|\.\.\./.test(f))) return null;
  const filter = o.filters[0];
  const withFilter = (run: Run | null) => run && { ...run, ...(filter ? { filter } : {}) };
  let [verb, ...args] = o.rest;
  if (verb === "exec" || verb === "dlx" || verb === "x") return withFilter(toolCall(args[0] === "--" ? args.slice(1) : args, o.dir, text));
  if (verb === "run" || verb === "run-script") [verb, ...args] = args;
  const kind = scriptKind(verb ?? "");
  if (!kind) return withFilter(toolCall(o.rest, o.dir, text)); // "pnpm vitest", "yarn jest"
  // npm takes these after the script's name too.
  if (args.some((a) => /^(?:--filter|--workspace|-w)(?:=|$)/.test(a))) return null;
  if (kind === "test" && narrowed(args.filter((a) => a !== "--" && a !== "--workspaces"))) return null;
  return withFilter({ kind, dir: o.dir, recursive: o.recursive || args.includes("--workspaces"), direct: false, text });
}

function toolCall(words: string[], dir: string, text: string): Run | null {
  return words[0] === "turbo" ? turboCall(words.slice(1), dir, text) : runnerCall(words, dir, text);
}

/** The test, typecheck and check runs in a command that nothing narrows, each with the directory it runs in. */
export function broadRuns(command: string, cwd: string): Run[] {
  if (ALLOW.test(command)) return [];
  const runs: Run[] = [];
  let dir = cwd;
  for (const raw of simpleCommands(command)) {
    const words = unwrap(raw);
    const [bin = "", ...rest] = words;
    const text = words.join(" ");
    if (bin === "cd" || bin === "pushd") {
      const to = rest.find((a) => !a.startsWith("-"));
      if (to && !/[$~]/.test(to)) dir = resolve(dir, to);
    } else if (SHELLS.has(bin)) {
      const at = rest.findIndex((a) => /^-[a-z]*c$/.test(a));
      if (at >= 0 && rest[at + 1]) runs.push(...broadRuns(rest[at + 1]!, dir));
    } else {
      const run = MANAGERS.has(bin)
        ? managerCall(words, dir, text)
        : bin === "npx" || bin === "bunx" || bin === "pnpx"
          ? toolCall(
              rest.filter((a) => !/^(?:-y|--yes|--no-install)$/.test(a)),
              dir,
              text,
            )
          : toolCall(words, dir, text);
      if (run) runs.push(run);
    }
  }
  return runs;
}

// ------------------------------------------------------------------ reading the workspace

interface Package {
  dir: string;
  name?: string;
  scripts: Record<string, unknown>;
  workspaces: boolean;
}

function readPackage(dir: string): Package | null {
  try {
    const p = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: unknown; scripts?: unknown; workspaces?: unknown };
    const scripts = p.scripts && typeof p.scripts === "object" ? (p.scripts as Record<string, unknown>) : {};
    return { dir, ...(typeof p.name === "string" && p.name ? { name: p.name } : {}), scripts, workspaces: !!p.workspaces || existsSync(join(dir, "pnpm-workspace.yaml")) };
  } catch {
    return null;
  }
}

/** The package a path belongs to: the nearest package.json at or above it, inside root. */
function packageOf(path: string, root: string): Package | null {
  for (let dir = path; ; dir = dirname(dir)) {
    const p = readPackage(dir);
    if (p) return p;
    if (dir === root || dir === dirname(dir) || relative(root, dir).startsWith("..")) return null;
  }
}

const lines = (s: string | null) => (s ?? "").split("\n").filter(Boolean);
const isTest = (f: string) => /(?:\.(?:test|spec)\.[cm]?[jt]sx?|_test\.[jt]sx?)$/.test(f);
const isCode = (f: string) => /\.(?:[cm]?[jt]sx?|vue|svelte)$/.test(f) && !f.endsWith(".d.ts");

/** The branch point the changes are read from: the remote's default branch. */
async function baseRef(git: GitRead, root: string): Promise<string | null> {
  for (const ref of ["origin/HEAD", "origin/main", "origin/master"]) if ((await git(["rev-parse", "--verify", "--quiet", ref], root))?.trim()) return ref;
  return null;
}

/** Absolute paths of what this branch changed and that still exist: committed since it left the default branch, uncommitted and new. */
async function changedFiles(git: GitRead, root: string, base: string | null): Promise<string[]> {
  const [tracked, added] = await Promise.all([
    git(["diff", "--name-only", "--diff-filter=d", ...(base ? ["--merge-base", base] : ["HEAD"])], root),
    git(["ls-files", "--others", "--exclude-standard"], root),
  ]);
  return [...new Set([...lines(tracked), ...lines(added)])].map((f) => join(root, f));
}

/** The directory of the workspace package a filter names. */
async function filterDir(git: GitRead, root: string, filter: string): Promise<string | null> {
  if (filter.startsWith(".")) return resolve(root, filter);
  const files = lines(await git(["ls-files", "--", "package.json", "*/package.json"], root)).slice(0, 500);
  return files.map((f) => readPackage(join(root, dirname(f)))).find((p) => p?.name === filter)?.dir ?? null;
}

// ------------------------------------------------------------------ what to run instead

const word = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** How a package's own test script runs tests: decides how to ask for the ones a change reaches. */
function relatedCommand(p: Package, files: string[], base: string | null): string | null {
  const script = typeof p.scripts.test === "string" ? p.scripts.test : "";
  const named = files.length <= MAX_NAMED ? files.map((f) => word(relative(p.dir, f))).join(" ") : null;
  const vitest = /\bvp test\b/.test(script) ? "vp test" : /\bvitest\b/.test(script) ? "vitest" : null;
  if (vitest) return named ? `${vitest} related --run ${named}` : `${vitest} run --changed${base ? ` ${base}` : ""}`;
  if (/\bjest\b/.test(script)) return named ? `jest --findRelatedTests ${named}` : `jest ${base ? `--changedSince=${base}` : "--onlyChanged"}`;
  return null;
}

/** The workspace's package manager, by its lockfile. */
function managerOf(root: string): "pnpm" | "yarn" | "bun" | "npm" {
  if (existsSync(join(root, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(root, "yarn.lock"))) return "yarn";
  return existsSync(join(root, "bun.lock")) || existsSync(join(root, "bun.lockb")) ? "bun" : "npm";
}

/** A command inside one package, runnable from where the agent is. */
function inPackage(root: string, cwd: string, p: Package, tool: string | null, script: string): string {
  const pm = managerOf(root);
  const run = tool ? { pnpm: "pnpm exec", yarn: "yarn", bun: "bunx", npm: "npx" }[pm] + " " + tool : `${pm} run ${script}`;
  if (p.dir === cwd) return run;
  if (pm === "pnpm" && p.name && p.dir !== root) return `pnpm --filter ${p.name} ${tool ? `exec ${tool}` : script}`;
  return `(cd ${word(relative(cwd, p.dir) || ".")} && ${run})`;
}

const typecheckScript = (p: Package) => Object.keys(p.scripts).find((s) => scriptKind(s) === "typecheck");

/** The commands that cover the changed files for this kind of check, package by package. */
function targeted(kind: Kind, root: string, cwd: string, only: string | null, files: string[], base: string | null): string[] {
  const byPackage = new Map<string, { p: Package; files: string[] }>();
  for (const f of files.filter(isCode)) {
    const p = packageOf(dirname(f), root);
    if (!p || (only && p.dir !== only)) continue;
    const e = byPackage.get(p.dir) ?? { p, files: [] };
    e.files.push(f);
    byPackage.set(p.dir, e);
  }
  const out: string[] = [];
  for (const { p, files: own } of byPackage.values()) {
    if (kind === "test") {
      if (!p.scripts.test) continue;
      const tool = relatedCommand(p, own, base);
      out.push(tool ? inPackage(root, cwd, p, tool, "test") : `${inPackage(root, cwd, p, null, "test")} <test file>`);
    } else {
      const script = typecheckScript(p);
      // The workspace's own root script is the slow run that was just stopped.
      if (script && !p.workspaces) out.push(inPackage(root, cwd, p, null, script));
    }
  }
  return out.slice(0, MAX_PACKAGES);
}

const FALLBACK: Record<Kind, string> = {
  test: "Nothing this branch changed has tests of its own to pick, so name the test file you need.",
  typecheck: "Nothing this branch changed has a typecheck of its own, so skip it or name the package you need.",
  check: "Nothing this branch changed has a typecheck of its own, so skip it or name the package you need.",
};

/** Why this run is slow, or null when it is not. */
async function slowness(run: Run, root: string, git: GitRead): Promise<{ why: string; only: string | null } | null> {
  const dir = run.filter ? await filterDir(git, root, run.filter) : run.dir;
  const p = dir && packageOf(dir, root);
  if (!p) return null;
  if (!run.direct && !(run.kind in { test: 1, typecheck: 1 }) && !p.workspaces) return null;
  const script = Object.keys(p.scripts).find((s) => scriptKind(s) === run.kind);
  if (!run.filter && p.workspaces && !run.direct) {
    const body = script ? String(p.scripts[script]) : "";
    const everything = run.recursive || run.kind !== "test" || /(?:^|\s)(?:-r|--recursive|--workspaces|--filter)\b|\b(?:turbo|nx|lerna)\b/.test(body);
    if (everything && (run.recursive || body)) return { why: "goes over every package in the workspace", only: null };
  }
  if (run.kind !== "test") return null;
  const count = lines(await git(["ls-files", "--cached", "--others", "--exclude-standard"], p.dir)).filter(isTest).length;
  return count >= SUITE_FILES ? { why: `runs all ${count} test files`, only: p.workspaces ? null : p.dir } : null;
}

/** Why the command is not run, with what to run instead; null lets it through. */
export async function broadCommandReason(command: string, cwd: string, git: GitRead): Promise<string | null> {
  const runs = broadRuns(command, cwd);
  if (!runs.length) return null;
  for (const run of runs) {
    const root = (await git(["rev-parse", "--show-toplevel"], run.dir))?.trim();
    if (!root) continue;
    const slow = await slowness(run, root, git);
    if (!slow) continue;
    const base = await baseRef(git, root);
    const commands = targeted(run.kind, root, cwd, slow.only, await changedFiles(git, root, base), base);
    const instead = commands.length ? `Run what your change reaches instead:\n\n${commands.join(" && \\\n")}\n` : FALLBACK[run.kind];
    return `Not run: \`${run.text}\` ${slow.why}, which takes minutes. ${instead}\nLeave the full run to CI. If the user asked for all of it, put DORKS_ALLOW_BROAD=1 in front.`;
  }
  return null;
}
