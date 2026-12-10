/**
 * The spike's stand-in for a dork's box (see `BoxClient` in box.ts): files in this object's SQLite, a tiny shell, and a box that sleeps.
 *
 * It models the shape, not the speed. `wakeMs` is a pause, not a measured boot, so what the spike can show is *when* the box woke
 * (`stats()`), never how long a real one takes (about 10 s for a cloud box create or resume, runtime/lifecycle.ts). The box is awake
 * from a `wake()` until `idleMs` after its last call, then asleep; its files stay, as a real box's disk does.
 */
import { BoxError, BoxTimeout, resolvePath, type BoxClient, type BoxEntry, type BoxExecOptions } from "./box";

export type FakeBoxOptions = { wakeMs: number; idleMs: number };
export type BoxStats = { awake: boolean; wakes: number; lastWakeMs: number | null; calls: number; idleMs: number; waking: boolean };

type FileRow = { path: string; kind: "file" | "directory"; content: ArrayBuffer | null; mtime: number };

export class FakeBox implements BoxClient {
  readonly id = "fake-box";
  readonly cwd = "/work";
  #booting: Promise<void> | undefined;

  constructor(
    private readonly sql: SqlStorage,
    private readonly options: FakeBoxOptions,
  ) {
    sql.exec("CREATE TABLE IF NOT EXISTS box_files (path TEXT PRIMARY KEY, kind TEXT NOT NULL, content BLOB, mtime INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS box_meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL)");
    sql.exec("INSERT OR IGNORE INTO box_files (path, kind, content, mtime) VALUES ('/', 'directory', NULL, ?), ('/work', 'directory', NULL, ?)", Date.now(), Date.now());
  }

  #get(k: string): number | null {
    return this.sql.exec<{ v: number }>("SELECT v FROM box_meta WHERE k = ?", k).toArray()[0]?.v ?? null;
  }
  #set(k: string, v: number) {
    this.sql.exec("INSERT INTO box_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", k, v);
  }
  #awake(now: number) {
    const last = this.#get("lastUsedAt");
    return last !== null && now - last < this.options.idleMs;
  }

  stats(): BoxStats {
    return {
      awake: this.#awake(Date.now()),
      wakes: this.#get("wakes") ?? 0,
      lastWakeMs: this.#get("lastWakeMs"),
      calls: this.#get("calls") ?? 0,
      idleMs: this.options.idleMs,
      waking: this.#booting !== undefined,
    };
  }

  async wake(): Promise<void> {
    if (!this.#awake(Date.now())) {
      this.#booting ??= (async () => {
        const started = Date.now();
        await new Promise((resolve) => setTimeout(resolve, this.options.wakeMs));
        this.#set("wakes", (this.#get("wakes") ?? 0) + 1);
        this.#set("lastWakeMs", Date.now() - started);
      })().finally(() => (this.#booting = undefined));
      await this.#booting;
    }
    this.#set("lastUsedAt", Date.now());
    this.#set("calls", (this.#get("calls") ?? 0) + 1);
  }

  #row(path: string): FileRow | undefined {
    return this.sql.exec<FileRow>("SELECT * FROM box_files WHERE path = ?", path).toArray()[0];
  }
  #entry(row: FileRow): BoxEntry {
    return { path: row.path, kind: row.kind, size: row.content?.byteLength ?? 0, mtimeMs: row.mtime };
  }
  #need(path: string): FileRow {
    const row = this.#row(path);
    if (!row) throw new BoxError("not_found", "No such file or directory: " + path);
    return row;
  }
  #parentMustBeDir(path: string) {
    const parent = this.#row(path.slice(0, path.lastIndexOf("/")) || "/");
    if (!parent) throw new BoxError("not_found", "No such directory: " + path.slice(0, path.lastIndexOf("/")));
    if (parent.kind !== "directory") throw new BoxError("not_directory", "Not a directory: " + parent.path);
  }

  async stat(path: string) {
    const row = this.#row(path);
    return row ? this.#entry(row) : undefined;
  }
  async list(path: string) {
    const dir = this.#need(path);
    if (dir.kind !== "directory") throw new BoxError("not_directory", "Not a directory: " + path);
    const prefix = path === "/" ? "/" : path + "/";
    return this.sql
      .exec<FileRow>("SELECT * FROM box_files WHERE path LIKE ? AND path != ? AND instr(substr(path, ?), '/') = 0 ORDER BY path", prefix + "%", path, prefix.length + 1)
      .toArray()
      .map((row) => this.#entry(row));
  }
  async read(path: string) {
    const row = this.#need(path);
    if (row.kind === "directory") throw new BoxError("is_directory", "Is a directory: " + path);
    return new Uint8Array(row.content ?? new ArrayBuffer(0));
  }
  async write(path: string, content: Uint8Array) {
    this.#parentMustBeDir(path);
    if (this.#row(path)?.kind === "directory") throw new BoxError("is_directory", "Is a directory: " + path);
    const bytes = content.buffer.slice(content.byteOffset, content.byteOffset + content.byteLength);
    this.sql.exec(
      "INSERT INTO box_files (path, kind, content, mtime) VALUES (?, 'file', ?, ?) ON CONFLICT(path) DO UPDATE SET content = excluded.content, mtime = excluded.mtime",
      path,
      bytes,
      Date.now(),
    );
  }
  async mkdir(path: string, recursive: boolean) {
    if (recursive) {
      let at = "";
      for (const part of path.split("/").filter(Boolean)) {
        at += "/" + part;
        if (!this.#row(at)) this.sql.exec("INSERT INTO box_files (path, kind, content, mtime) VALUES (?, 'directory', NULL, ?)", at, Date.now());
      }
      return;
    }
    this.#parentMustBeDir(path);
    if (this.#row(path)) throw new BoxError("invalid", "File exists: " + path);
    this.sql.exec("INSERT INTO box_files (path, kind, content, mtime) VALUES (?, 'directory', NULL, ?)", path, Date.now());
  }
  async remove(path: string, options: { recursive: boolean; force: boolean }) {
    const row = this.#row(path);
    if (!row) {
      if (options.force) return;
      throw new BoxError("not_found", "No such file or directory: " + path);
    }
    if (row.kind === "directory" && !options.recursive && (await this.list(path)).length) throw new BoxError("invalid", "Directory not empty: " + path);
    this.sql.exec("DELETE FROM box_files WHERE path = ? OR path LIKE ?", path, path + "/%");
  }
  async rename(from: string, to: string) {
    this.#need(from);
    this.#parentMustBeDir(to);
    this.sql.exec("UPDATE box_files SET path = ? || substr(path, ?) WHERE path = ? OR path LIKE ?", to, from.length + 1, from, from + "/%");
  }

  /** A shell of a few commands (echo, printf, cat, ls, pwd, wc -l, mkdir -p, uname, true, false, exit, `>`, `>>` and `<`, `&&`, `;`): enough to show that a command ran in the box. */
  async exec(command: string | readonly string[], options: BoxExecOptions, signal?: AbortSignal) {
    const script = typeof command === "string" ? command : command.map((word) => "'" + word.replaceAll("'", "'\\''") + "'").join(" ");
    const sleepFor = script.match(/^\s*sleep\s+(\d+(?:\.\d+)?)\s*$/);
    if (sleepFor) {
      const ms = Number(sleepFor[1]) * 1000;
      if (options.timeoutMs !== undefined && ms > options.timeoutMs) {
        await new Promise((resolve) => setTimeout(resolve, options.timeoutMs));
        throw new BoxTimeout("Command timed out after " + options.timeoutMs + " ms");
      }
      await new Promise((resolve) => setTimeout(resolve, ms));
      return { exitCode: 0 };
    }
    let exitCode = 0;
    for (const part of script.split(/&&|;/)) {
      if (signal?.aborted) throw new Error("Aborted");
      exitCode = await this.#command(part.trim(), options);
      if (exitCode !== 0 && script.includes("&&")) break;
    }
    return { exitCode };
  }

  async #command(text: string, options: BoxExecOptions): Promise<number> {
    const words = [...text.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]!);
    let redirect: { path: string; append: boolean } | undefined;
    const at = words.findIndex((w) => w === ">" || w === ">>");
    if (at >= 0) {
      redirect = { path: resolvePath(options.cwd, words[at + 1] ?? ""), append: words[at] === ">>" };
      words.splice(at);
    }
    // `wc -l < file`: the file is the command's input.
    const stdinAt = words.indexOf("<");
    const stdin = stdinAt >= 0 ? words[stdinAt + 1] : undefined;
    if (stdinAt >= 0) words.splice(stdinAt, 2);
    const [name = "", ...args] = words;
    const run = COMMANDS[name];
    if (!run) {
      options.onOutput("sh: " + name + ": command not found\n", "stderr");
      return 127;
    }
    let output = "";
    try {
      const result = await run({ args, stdin, cwd: options.cwd, box: this });
      if (typeof result === "number") return result;
      output = result;
    } catch (error) {
      options.onOutput(name + ": " + (error instanceof Error ? error.message : String(error)) + "\n", "stderr");
      return 1;
    }
    if (redirect) {
      const before = redirect.append && (await this.stat(redirect.path)) ? new TextDecoder().decode(await this.read(redirect.path)) : "";
      await this.write(redirect.path, new TextEncoder().encode(before + output));
    } else if (output) options.onOutput(output, "stdout");
    return 0;
  }
}

type CommandInput = { args: string[]; stdin: string | undefined; cwd: string; box: FakeBox };
/** A command returns its output, or an exit code when it has none (a failure message is thrown). */
const COMMANDS: Record<string, (input: CommandInput) => Promise<string | number>> = {
  "": async () => "",
  true: async () => "",
  false: async () => 1,
  exit: async ({ args }) => Number(args[0] ?? 0),
  echo: async ({ args }) => args.join(" ") + "\n",
  printf: async ({ args }) => (args[0] ?? "").replaceAll("\\n", "\n").replaceAll("\\t", "\t"),
  pwd: async ({ cwd }) => cwd + "\n",
  uname: async () => "Linux\n",
  cat: async ({ args, cwd, box }) => {
    const files = await Promise.all(args.map(async (file) => new TextDecoder().decode(await box.read(resolvePath(cwd, file)))));
    return files.join("");
  },
  ls: async ({ args, cwd, box }) =>
    (await box.list(resolvePath(cwd, args[0] ?? "."))).map((entry) => entry.path.slice(entry.path.lastIndexOf("/") + 1) + (entry.kind === "directory" ? "/" : "") + "\n").join(""),
  wc: async ({ args, stdin, cwd, box }) => {
    const file = args.find((a) => !a.startsWith("-")) ?? stdin;
    if (!file) throw new Error("missing file");
    const text = new TextDecoder().decode(await box.read(resolvePath(cwd, file)));
    return text.split("\n").length - (text.endsWith("\n") ? 1 : 0) + (stdin ? "\n" : " " + file + "\n");
  },
  mkdir: async ({ args, cwd, box }) => {
    for (const dir of args.filter((a) => !a.startsWith("-"))) await box.mkdir(resolvePath(cwd, dir), args.includes("-p"));
    return "";
  },
};
