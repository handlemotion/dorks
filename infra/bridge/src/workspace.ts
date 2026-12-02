import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, extname, isAbsolute, join, relative, sep } from "node:path";
import {
  MAX_FILE_READ_BYTES,
  MAX_OPEN_BYTES,
  OPEN_IMAGE_TYPES,
  validOpenPath,
  type OpenedFile,
  MAX_FILE_WRITE_BYTES,
  MAX_TREE_PATHS,
  MAX_CHANGED_FILES,
  MAX_CHANGES_PATCH_BYTES,
  MAX_FILE_PATCH_BYTES,
  validRootId,
  validWorkspacePath,
  type WorkspaceFile,
  type WorkspaceGitStatus,
  type WorkspaceRoot,
  type WorkspaceTree,
  type WorkingChange,
  type WorkingChanges,
} from "@dorks/shared";
import { BoxGit, boxRepos } from "./box-git";
import type { Identity } from "./runas";

// The Files tab of Chat details (docs/architecture.md, "Files"): the server asks with a `call` frame, this answers. Every git checkout in
// the work directory (the session's repository at `owner/name`, a build's, one the agent cloned beside it) is a root; inside one,
// the owner lists the files, reads one and writes one back. Paths are checked twice: by shape (validWorkspacePath), then resolved,
// symlinks and all, so nothing outside the checkout (or in its .git) is ever read or written. Writes only replace files that exist,
// in place, so the agent's user keeps owning them.

export class WorkspaceError extends Error {
  constructor(
    readonly code: "invalid" | "not_found" | "conflict",
    message: string,
  ) {
    super(message);
  }
}

/** At most this many checkouts are offered. */
const MAX_ROOTS = 50;
const GIT_TIMEOUT_MS = 20_000;

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const isRepo = (dir: string) => existsSync(join(dir, ".git"));
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

/** `git status --porcelain=v1 -z` as the tree's marks: the newest path of a rename, untracked files included. */
export function parseStatus(stdout: string): WorkspaceTree["status"] {
  const out: WorkspaceTree["status"] = [];
  const parts = stdout.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const path = entry.slice(3);
    let status: WorkspaceGitStatus;
    if (xy === "??") status = "untracked";
    else if (xy.includes("R") || xy.includes("C")) {
      status = "renamed";
      i++; // the original path follows
    } else if (xy.includes("D")) status = "deleted";
    else if (xy.includes("A")) status = "added";
    else status = "modified";
    out.push({ path, status });
  }
  return out;
}

/** `git diff --numstat -z`: each file's path (a rename's new one) and its line counts; a binary file counts 0. */
export function parseNumstat(stdout: string): WorkingChange[] {
  const out: WorkingChange[] = [];
  const parts = stdout.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(parts[i]);
    if (!m) continue;
    let path = m[3];
    if (path === "") {
      path = parts[i + 2] ?? ""; // a rename: the old path, then the new one
      i += 2;
    }
    if (path) out.push({ path, additions: m[1] === "-" ? 0 : Number(m[1]), deletions: m[2] === "-" ? 0 : Number(m[2]) });
  }
  return out;
}

/** A `git diff` cut into one patch per file, in its order; a binary file's patch has no hunks and is left out (undefined). */
export function splitPatch(stdout: string): (string | undefined)[] {
  return stdout
    .split(/^(?=diff --git )/m)
    .filter((p) => p.startsWith("diff --git "))
    .map((p) => (/^@@ /m.test(p) ? p : undefined));
}

/** Drops the patches of files over `MAX_FILE_PATCH_BYTES`, and every patch past `MAX_CHANGES_PATCH_BYTES` in all; their stats stay. */
function capPatches(files: WorkingChange[]): WorkingChange[] {
  let budget = MAX_CHANGES_PATCH_BYTES;
  return files.map((f) => {
    if (f.patch === undefined) return f;
    const size = Buffer.byteLength(f.patch, "utf8");
    if (size > MAX_FILE_PATCH_BYTES || size > budget) return { path: f.path, additions: f.additions, deletions: f.deletions };
    budget -= size;
    return f;
  });
}

/** Files a link never opens, wherever they are: env files (not their examples), keys, credentials, and what holds them. */
const SECRET_NAME =
  /^(\.env(\.(?!example$|sample$|template$)[^/]*)?|.*\.(pem|key|p12|pfx|keystore)|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|\.netrc|\.npmrc|\.pypirc|\.git-credentials|credentials(\.json)?|secrets?\.(json|ya?ml|toml|env))$/i;
const SECRET_DIR = new Set([".git", ".ssh", ".aws", ".gnupg", ".docker", ".kube", ".dorks-bridge"]);

export class Workspace {
  private git: BoxGit;

  constructor(
    private o: {
      workDir: string;
      primary: () => string | null;
      baseEnv: NodeJS.ProcessEnv;
      runAs: Identity | null;
      /** The bridge's own directories (state, socket): never opened, even inside the work directory or /tmp. */
      hidden?: string[];
    },
  ) {
    this.git = new BoxGit(o.baseEnv, o.runAs);
  }

  /** The checkouts: the work directory itself, then one and two levels under it (a root id has at most two parts). */
  private candidates(): string[] {
    return boxRepos(this.o.workDir, 2)
      .slice(0, MAX_ROOTS)
      .map((r) => r.rel);
  }

  async roots(): Promise<WorkspaceRoot[]> {
    const primary = this.o.primary();
    const primaryReal = primary ? real(primary) : null;
    const roots = await Promise.all(
      this.candidates().map(async (id): Promise<WorkspaceRoot> => {
        const dir = join(this.o.workDir, id);
        const [branch, origin] = await Promise.all([this.git.read(["symbolic-ref", "--short", "-q", "HEAD"], dir, GIT_TIMEOUT_MS), this.git.origin(dir)]);
        const name = origin ?? (id === "." ? "work" : id);
        return { id, name, ...(branch?.trim() ? { branch: branch.trim() } : {}), primary: !!primaryReal && real(dir) === primaryReal };
      }),
    );
    // The session's own repository first, then by name.
    return roots.sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name));
  }

  /** The checkout a root id names, resolved; `not_found` unless it is one of the work directory's checkouts. */
  private rootDir(id: unknown): string {
    if (!validRootId(id)) throw new WorkspaceError("invalid", "Not a repository in this sandbox.");
    const work = real(this.o.workDir);
    const dir = real(join(this.o.workDir, id));
    if (!work || !dir || !isRepo(dir) || (dir !== work && !dir.startsWith(work + sep))) throw new WorkspaceError("not_found", "That repository is not in this sandbox.");
    return dir;
  }

  /** A file inside a root, resolved through any symlinks; it must stay inside the root and out of its .git. */
  private filePath(rootId: unknown, path: unknown): string {
    const dir = this.rootDir(rootId);
    if (!validWorkspacePath(path)) throw new WorkspaceError("invalid", "Not a file path.");
    const p = real(join(dir, path));
    if (!p) throw new WorkspaceError("not_found", "That file is not there any more.");
    const inside = p.startsWith(dir + sep) ? p.slice(dir.length + 1) : null;
    if (inside === null || inside.split(sep).includes(".git")) throw new WorkspaceError("invalid", "That file is outside the repository.");
    let st;
    try {
      st = statSync(p);
    } catch {
      throw new WorkspaceError("not_found", "That file is not there any more.");
    }
    if (!st.isFile()) throw new WorkspaceError("invalid", "Not a file.");
    return p;
  }

  async tree(rootId: unknown): Promise<WorkspaceTree> {
    const dir = this.rootDir(rootId);
    const [ls, st] = await Promise.all([this.git.files(dir, GIT_TIMEOUT_MS), this.git.read(["status", "--porcelain=v1", "-z", "--untracked-files=all"], dir, GIT_TIMEOUT_MS)]);
    if (!ls) throw new WorkspaceError("not_found", "Could not list that repository.");
    const all = ls.filter((p) => p.length <= 1024);
    const paths = all.slice(0, MAX_TREE_PATHS);
    return { root: rootId as string, paths, truncated: all.length > paths.length, status: st !== null ? parseStatus(st).slice(0, MAX_TREE_PATHS) : [] };
  }

  read(rootId: unknown, path: unknown): WorkspaceFile {
    const p = this.filePath(rootId, path);
    const base = { root: rootId as string, path: path as string };
    const size = statSync(p).size;
    if (size > MAX_FILE_READ_BYTES) return { ...base, kind: "too_large", size };
    const buf = readFileSync(p);
    const head = buf.subarray(0, 8000);
    const contents = buf.toString("utf8");
    // NUL bytes, or bytes that are not UTF-8 (they would not survive a round trip through the editor).
    if (head.includes(0) || (contents.includes("\uFFFD") && !Buffer.from(contents, "utf8").equals(buf))) return { ...base, kind: "binary", size: buf.length };
    return { ...base, kind: "text", contents, sha: sha256(buf), size: buf.length };
  }

  /** Replaces an existing file's contents. `sha`: the version it was edited from; a different one on disk is a `conflict`. */
  write(rootId: unknown, path: unknown, contents: unknown, sha: unknown): { sha: string; size: number } {
    if (typeof contents !== "string") throw new WorkspaceError("invalid", "contents must be text");
    if (sha !== undefined && sha !== null && (typeof sha !== "string" || !/^[0-9a-f]{64}$/.test(sha))) throw new WorkspaceError("invalid", "sha must be a SHA-256");
    const buf = Buffer.from(contents, "utf8");
    if (buf.length > MAX_FILE_WRITE_BYTES) throw new WorkspaceError("invalid", "That file is too large to save from here.");
    const p = this.filePath(rootId, path);
    if (sha && sha256(readFileSync(p)) !== sha) throw new WorkspaceError("conflict", "The file changed in the sandbox since you opened it.");
    writeFileSync(p, buf); // in place: owner and mode stay
    return { sha: sha256(buf), size: buf.length };
  }

  /**
   * A file the agent linked in a message (`fs.open`), read-only: a relative path is the session's repository's (the agent's working
   * directory), an absolute one must resolve, symlinks and all, inside the work directory or the temp directory. Never a `.git`, the
   * bridge's own files, or anything that looks like a secret.
   */
  open(path: unknown): OpenedFile {
    if (!validOpenPath(path)) throw new WorkspaceError("invalid", "Not a file path.");
    const base = this.o.primary() ?? this.o.workDir;
    const p = real(isAbsolute(path) ? path : join(base, path));
    if (!p) throw new WorkspaceError("not_found", `${path} is not in the sandbox.`);
    const allowed = [this.o.workDir, tmpdir(), "/tmp"].map(real).filter((d): d is string => !!d);
    const hidden = (this.o.hidden ?? []).map(real).filter((d): d is string => !!d);
    const under = (d: string) => p.startsWith(d + sep);
    if (!allowed.some(under) || hidden.some((d) => p === d || under(d))) throw new WorkspaceError("invalid", "Only files in the sandbox's work directory or /tmp open here.");
    if (p.split(sep).some((s) => SECRET_DIR.has(s)) || SECRET_NAME.test(basename(p))) throw new WorkspaceError("invalid", "That file may hold secrets, so it does not open here.");
    let st;
    try {
      st = statSync(p);
    } catch {
      throw new WorkspaceError("not_found", `${path} is not in the sandbox.`);
    }
    if (!st.isFile()) throw new WorkspaceError("invalid", `${path} is not a file.`);
    const primary = real(base);
    const shown = primary && under(primary) ? relative(primary, p) : p;
    if (st.size > MAX_OPEN_BYTES) return { path: shown, kind: "too_large", size: st.size };
    const buf = readFileSync(p);
    const mime = OPEN_IMAGE_TYPES[extname(p).slice(1).toLowerCase()];
    if (mime) return { path: shown, kind: "image", mime, data: buf.toString("base64"), size: buf.length };
    const contents = buf.toString("utf8");
    if (buf.subarray(0, 8000).includes(0) || (contents.includes("\uFFFD") && !Buffer.from(contents, "utf8").equals(buf))) return { path: shown, kind: "binary", size: buf.length };
    return { path: shown, kind: "text", contents, size: buf.length };
  }

  /**
   * The Changes tab before a pull request: the session's checkout against where its branch left the default branch (`origin/HEAD`,
   * else HEAD), committed or not, untracked files included. Read-only, without optional locks, so it never gets in the agent's way.
   */
  async changes(): Promise<WorkingChanges> {
    const { dir, root } = this.primaryDir();
    const git = (args: string[]) => this.git.read(["-c", "core.quotePath=false", ...args], dir, GIT_TIMEOUT_MS);
    const head = (await git(["rev-parse", "--verify", "-q", "HEAD"]))?.trim();
    const fork = head ? (await git(["merge-base", "HEAD", "refs/remotes/origin/HEAD"]))?.trim() || head : null;
    const files = fork ? await this.tracked(git, fork) : [];
    const untracked = (await git(["ls-files", "-z", "--others", "--exclude-standard"]))?.split("\0").filter(Boolean) ?? [];
    for (const path of untracked.slice(0, MAX_CHANGED_FILES)) files.push(this.newFile(dir, path));
    files.sort((a, b) => a.path.localeCompare(b.path));
    const listed = capPatches(files.slice(0, MAX_CHANGED_FILES));
    return { root, files: listed, truncated: files.length > listed.length || untracked.length > MAX_CHANGED_FILES };
  }

  /** The session's own checkout (the agent's working directory), inside the work directory. */
  private primaryDir(): { dir: string; root: string } {
    const primary = this.o.primary();
    const work = real(this.o.workDir);
    const dir = primary ? real(primary) : null;
    if (!work || !dir || !isRepo(dir) || (dir !== work && !dir.startsWith(work + sep))) throw new WorkspaceError("not_found", "The session has no repository yet.");
    return { dir, root: relative(work, dir) || "." };
  }

  /** Tracked files that differ from `fork`. Two reads with the same options list them in the same order: stats from --numstat, patches from the diff. */
  private async tracked(git: (args: string[]) => Promise<string | null>, fork: string): Promise<WorkingChange[]> {
    const opts = ["diff", "--no-color", "--no-ext-diff", "-M", fork];
    const [numstat, patch] = await Promise.all([git([...opts, "--numstat", "-z", "--"]), git([...opts, "--"])]);
    if (numstat === null) throw new WorkspaceError("not_found", "Could not read that repository's changes.");
    const stats = parseNumstat(numstat);
    const patches = patch === null ? [] : splitPatch(patch);
    return stats.map((s, i) => (patches.length === stats.length && patches[i] !== undefined ? { ...s, patch: patches[i] } : s));
  }

  /** An untracked file as a new file's diff: every line added; a binary, unreadable or oversized one with its stats only. */
  private newFile(dir: string, path: string): WorkingChange {
    const p = real(join(dir, path));
    let buf: Buffer | null = null;
    try {
      if (p && p.startsWith(dir + sep) && statSync(p).isFile() && statSync(p).size <= MAX_FILE_PATCH_BYTES) buf = readFileSync(p);
    } catch {
      buf = null;
    }
    if (!buf || buf.subarray(0, 8000).includes(0)) return { path, additions: 0, deletions: 0 };
    const text = buf.toString("utf8");
    const lines = text.length === 0 ? [] : text.replace(/\n$/, "").split("\n");
    const tail = text.length > 0 && !text.endsWith("\n") ? "\n\\ No newline at end of file" : "";
    const body = lines.length ? `@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => "+" + l).join("\n")}${tail}\n` : "";
    return { path, additions: lines.length, deletions: 0, patch: `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n${body}` };
  }

  /** One `call` from the server. */
  async call(op: string, args: Record<string, unknown>): Promise<unknown> {
    switch (op) {
      case "fs.roots":
        return { roots: await this.roots() };
      case "fs.tree":
        return this.tree(args.root);
      case "fs.read":
        return this.read(args.root, args.path);
      case "fs.write":
        return this.write(args.root, args.path, args.contents, args.sha);
      case "fs.open":
        return this.open(args.path);
      case "fs.changes":
        return this.changes();
      default:
        throw new WorkspaceError("invalid", `unknown call: ${op}`);
    }
  }
}
