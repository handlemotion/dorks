/**
 * Tier 2 of the brain's tools: the dork's own box, reached when a task needs a shell or files (docs/research/pi.md).
 *
 * Pi's file and shell tools (read, write, edit, bash) touch nothing except through an `ExecutionEnv` the host supplies. `BoxExecutionEnv` is
 * one whose calls go to a `BoxClient`: the few operations a box has to answer. Every call first asks the client to `wake()` the box, so a
 * box that sleeps boots on first use, and a turn that never uses a box tool never wakes it. The box sleeps again on its own idle timer;
 * the brain does nothing to put it to sleep.
 *
 * TODO(cloud wiring), a `BoxClient` over the Dorks cloud for a dork's session row, in apps/cloud:
 * - `wake`: `dispatch(env, id, input)` (runtime/lifecycle.ts) with the input that makes the machine `resume_box` (a box create or resume
 *   takes about 10 s there), then wait until the bridge connects (`bridge_connected_at`). `bridgeCall` (runtime/files.ts) refuses a sleeping
 *   box with 409 and never wakes one, so the wake is a step of its own.
 * - `read`, `write`, `list`, `stat`: `bridgeCall` with the bridge's `fs.read`, `fs.write`, `fs.tree` ops (infra/bridge/src/workspace.ts),
 *   which take a root and a path inside it and a sha to write over.
 * - `exec`, `mkdir`, `remove`, `rename`: the bridge has no op for them yet. A new `exec` op (a command, a cwd, a timeout, and output
 *   streamed back as `events` records) is the one thing the box needs for bash and for the rest to be built on.
 * - Calls from the brain are recorded as activity on the session so its idle timer restarts, and a box asleep for good (archived) fails
 *   the call with an error the model can read, not a hang.
 */
import type { Context } from "@earendil-works/chord/context";
import {
  ExecutionError,
  FileError,
  LineScanner,
  err,
  ok,
  type BinaryReader,
  type DirReader,
  type ExecutionEnv,
  type FileErrorCode,
  type FileInfo,
  type FileKind,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
  type TextLineReader,
} from "@earendil-works/pi-durable/env";

export type BoxEntry = { path: string; kind: FileKind; size: number; mtimeMs: number };

export class BoxError extends Error {
  constructor(
    readonly code: FileErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** A command ran past its `timeoutMs`. */
export class BoxTimeout extends Error {}

export type BoxExecOptions = {
  cwd: string;
  env?: Record<string, string>;
  /** The box stops the command after this long and rejects with a BoxTimeout. */
  timeoutMs?: number;
  onOutput(text: string, stream: "stdout" | "stderr"): void;
};

/** What a box answers. Paths are absolute and POSIX. A missing path is a `not_found` BoxError, except from `stat`, which returns undefined. */
export interface BoxClient {
  /** The files' namespace: equal ids see the same files (Pi serializes edits to one file by it). One per box. */
  readonly id: string;
  readonly cwd: string;
  /** Boots the box if it sleeps and resolves when it answers; cheap when it is up. Concurrent callers share one boot. */
  wake(signal?: AbortSignal): Promise<void>;
  exec(command: string | readonly string[], options: BoxExecOptions, signal?: AbortSignal): Promise<{ exitCode: number }>;
  stat(path: string): Promise<BoxEntry | undefined>;
  list(path: string): Promise<BoxEntry[]>;
  read(path: string): Promise<Uint8Array>;
  write(path: string, content: Uint8Array): Promise<void>;
  mkdir(path: string, recursive: boolean): Promise<void>;
  remove(path: string, options: { recursive: boolean; force: boolean }): Promise<void>;
  rename(from: string, to: string): Promise<void>;
}

/** `path` resolved against `cwd` the POSIX way: `.` and `..` folded, no trailing slash. */
export function resolvePath(cwd: string, path: string): string {
  const parts: string[] = [];
  for (const part of (path.startsWith("/") ? path : cwd + "/" + path).split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return "/" + parts.join("/");
}
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

const good = <T>(value: T) => ok<T, FileError>(value);
/** A failed Result of any value type, so a method can return it as its own. */
const fail = (code: FileErrorCode, message: string, path?: string, cause?: Error) => err<never, FileError>(new FileError(code, message, path, cause));

const info = (entry: BoxEntry): FileInfo => ({ name: nameOf(entry.path), ...entry });

/** An ExecutionEnv whose files and shell are a box's. Every operation wakes the box first. */
export class BoxExecutionEnv implements ExecutionEnv {
  readonly id: string;
  cwd: string;

  constructor(private readonly box: BoxClient) {
    this.id = box.id;
    this.cwd = box.cwd;
  }

  /** Wakes the box, runs `fn`, and turns a box's refusal into the result the tools read. A caller's abort wins. */
  private async run<T>(context: Context, path: string | undefined, fn: () => Promise<T>): Promise<Result<T, FileError>> {
    try {
      if (context.abortSignal?.aborted) return fail("aborted", "Aborted", path);
      await this.box.wake(context.abortSignal);
      // A wake takes seconds: a turn aborted meanwhile must not touch the box.
      if (context.abortSignal?.aborted) return fail("aborted", "Aborted", path);
      return good(await fn());
    } catch (error) {
      if (context.abortSignal?.aborted) return fail("aborted", "Aborted", path);
      if (error instanceof BoxError) return fail(error.code, error.message, path, error);
      return fail("unknown", error instanceof Error ? error.message : String(error), path, error instanceof Error ? error : undefined);
    }
  }

  private abs(path: string) {
    return resolvePath(this.cwd, path);
  }

  async absolutePath(path: string): Promise<Result<string, FileError>> {
    return good(this.abs(path));
  }
  async joinPath(parts: string[]): Promise<Result<string, FileError>> {
    return good(this.abs(parts.join("/")));
  }
  /** A box has no symbolic links the brain sees, so the canonical path is the absolute one. */
  async canonicalPath(path: string): Promise<Result<string, FileError>> {
    return good(this.abs(path));
  }

  async exists(path: string, context: Context) {
    return this.run(context, path, async () => (await this.box.stat(this.abs(path))) !== undefined);
  }
  async fileInfo(path: string, context: Context) {
    return this.run(context, path, async () => {
      const entry = await this.box.stat(this.abs(path));
      if (!entry) throw new BoxError("not_found", "No such file or directory: " + path);
      return info(entry);
    });
  }
  async listDir(path: string, context: Context) {
    return this.run(context, path, async () => (await this.box.list(this.abs(path))).map(info));
  }

  async readBinaryFile(path: string, context: Context) {
    return this.run(context, path, () => this.box.read(this.abs(path)));
  }
  async readTextFile(path: string, context: Context) {
    return this.run(context, path, async () => new TextDecoder().decode(await this.box.read(this.abs(path))));
  }
  async readTextLines(path: string, options: { maxLines?: number } | undefined, context: Context) {
    const text = await this.readTextFile(path, context);
    if (!text.ok) return text;
    const lines = text.value.split("\n");
    if (lines.at(-1) === "") lines.pop();
    return good(lines.slice(0, options?.maxLines));
  }
  async openTextLineReader(path: string, context: Context): Promise<Result<TextLineReader, FileError>> {
    const lines = await this.readTextLines(path, undefined, context);
    if (!lines.ok) return lines;
    let next = 0;
    return good({
      readLine: async () => good(next < lines.value.length ? { text: lines.value[next++]!, terminated: true } : undefined),
      close: async () => {},
    });
  }
  /** Reads the whole file once and serves ranges from memory: fine for the sizes a chat tool reads, a TODO for ranged reads over the bridge. */
  async openBinaryReader(path: string, _options: { noFollow?: boolean } | undefined, context: Context): Promise<Result<BinaryReader, FileError>> {
    const entry = await this.fileInfo(path, context);
    if (!entry.ok) return entry;
    if (entry.value.kind === "directory") return fail("is_directory", "Is a directory: " + path, path);
    const bytes = await this.readBinaryFile(path, context);
    if (!bytes.ok) return bytes;
    const data = bytes.value;
    return good({
      info: async () => good(entry.value),
      read: async (offset, length) => good(data.slice(offset, offset + length)),
      scanLines: async ({ startLine, endLine }) => {
        try {
          const scanner = new LineScanner(startLine, endLine);
          scanner.push(data);
          return good(scanner.finish());
        } catch {
          return fail("invalid", "Invalid line range", path);
        }
      },
      close: async () => {},
    });
  }

  async writeFile(path: string, content: string | Uint8Array, context: Context) {
    return this.run(context, path, () => this.box.write(this.abs(path), typeof content === "string" ? new TextEncoder().encode(content) : content));
  }
  async appendFile(path: string, content: string | Uint8Array, context: Context) {
    return this.run(context, path, async () => {
      const abs = this.abs(path);
      const before = (await this.box.stat(abs)) ? await this.box.read(abs) : new Uint8Array();
      const added = typeof content === "string" ? new TextEncoder().encode(content) : content;
      const joined = new Uint8Array(before.length + added.length);
      joined.set(before);
      joined.set(added, before.length);
      await this.box.write(abs, joined);
    });
  }
  async truncateFile(path: string, size: number, context: Context) {
    return this.run(context, path, async () => {
      const abs = this.abs(path);
      const sized = new Uint8Array(size);
      sized.set((await this.box.read(abs)).subarray(0, size));
      await this.box.write(abs, sized);
    });
  }
  async flushFile(path: string, context: Context) {
    return this.run(context, path, async () => {});
  }
  async flushDir(path: string, context: Context) {
    return this.run(context, path, async () => {});
  }
  async renameFile(from: string, to: string, context: Context) {
    return this.run(context, from, () => this.box.rename(this.abs(from), this.abs(to)));
  }
  async createDir(path: string, options: { recursive?: boolean } | undefined, context: Context) {
    return this.run(context, path, () => this.box.mkdir(this.abs(path), options?.recursive ?? false));
  }
  async remove(path: string, options: { recursive?: boolean; force?: boolean } | undefined, context: Context) {
    return this.run(context, path, () => this.box.remove(this.abs(path), { recursive: options?.recursive ?? false, force: options?.force ?? false }));
  }
  async createTempDir(prefix: string | undefined, context: Context) {
    const path = "/tmp/" + (prefix ?? "tmp-") + crypto.randomUUID().slice(0, 8);
    const made = await this.createDir(path, { recursive: true }, context);
    if (!made.ok) return made;
    return good(path);
  }
  async createTempFile(options: { prefix?: string; suffix?: string } | undefined, context: Context) {
    const path = "/tmp/" + (options?.prefix ?? "tmp-") + crypto.randomUUID().slice(0, 8) + (options?.suffix ?? "");
    const made = await this.createDir("/tmp", { recursive: true }, context);
    if (!made.ok) return made;
    const written = await this.writeFile(path, "", context);
    if (!written.ok) return written;
    return good(path);
  }
  async openDirReader(path: string, context: Context): Promise<Result<DirReader, FileError>> {
    const entries = await this.listDir(path, context);
    if (!entries.ok) return entries;
    let at = 0;
    return good({
      next: async (max) => {
        const page = entries.value.slice(at, at + max);
        at += page.length;
        return good({ entries: page, done: at >= entries.value.length });
      },
      close: async () => {},
    });
  }
  async watch(): Promise<Result<never, FileError>> {
    return fail("not_supported", "A box's files are not watched from the brain");
  }
  async cleanup() {}

  async exec(command: string | readonly string[], options: ShellExecOptions | undefined, context: Context): Promise<Result<ShellExecResult, ExecutionError>> {
    const failed = (code: ExecutionError["code"], message: string, cause?: Error) => err<never, ExecutionError>(new ExecutionError(code, message, cause));
    try {
      if (context.abortSignal?.aborted) return failed("aborted", "Aborted");
      await this.box.wake(context.abortSignal);
      if (context.abortSignal?.aborted) return failed("aborted", "Aborted");
      const { exitCode } = await this.box.exec(
        command,
        {
          cwd: options?.cwd ? this.abs(options.cwd) : this.cwd,
          env: options?.env,
          timeoutMs: options?.timeout === undefined ? undefined : options.timeout * 1000,
          onOutput: (text, stream) => options?.onOutput?.(text, context, { stream }),
        },
        context.abortSignal,
      );
      return ok<ShellExecResult, ExecutionError>({ exitCode });
    } catch (error) {
      if (context.abortSignal?.aborted) return failed("aborted", "Aborted");
      return failed(error instanceof BoxTimeout ? "timeout" : "unknown", error instanceof Error ? error.message : String(error), error instanceof Error ? error : undefined);
    }
  }
}
