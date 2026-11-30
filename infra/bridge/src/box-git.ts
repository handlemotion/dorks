import { readdirSync } from "node:fs";
import { join } from "node:path";
import { gitEnv, runGit } from "./git";
import { validRepo } from "./pr-ref";
import type { Identity } from "./runas";

// The box's git checkouts as the bridge and its tools read them, beside the agent: which directories under the work directory are
// repositories, which GitHub repository each one is, and what is in them. Every command runs as the agent's user (git refuses a
// repository someone else owns) with git.ts's environment (no prompts, the user's home).

/** workDir/<owner>/<name> is the layout the bridge clones into; the agent may nest a little deeper. */
const MAX_DEPTH = 3;
const GIT_TIMEOUT_MS = 10_000;

export interface BoxRepo {
  dir: string;
  /** Relative to the root it was found under; "." for the root itself. */
  rel: string;
  /** A worktree or submodule checkout (its `.git` is a file): its branches are another repository's. */
  linked: boolean;
}

/**
 * The checkouts under `root`: the root itself, and directories up to `depth` levels below it, without descending into a checkout, a
 * dot directory, `node_modules` or an unfinished clone (`<name>.cloning`, git.ts). In name order.
 */
export function boxRepos(root: string, depth = MAX_DEPTH): BoxRepo[] {
  const found: BoxRepo[] = [];
  const walk = (dir: string, rel: string, left: number) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const git = entries.find((e) => e.name === ".git");
    if (git) {
      found.push({ dir, rel: rel || ".", linked: !git.isDirectory() });
      if (rel) return;
    }
    if (left === 0) return;
    for (const e of entries.filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules" && !e.name.endsWith(".cloning")).sort((a, b) => a.name.localeCompare(b.name)))
      walk(join(dir, e.name), rel ? `${rel}/${e.name}` : e.name, left - 1);
  };
  walk(root, "", depth);
  return found;
}

/** The repositories whose own branches live under `root` (not worktrees or submodules of another): what the Stop gate scans. */
export const findRepos = (root: string) => boxRepos(root).flatMap((r) => (r.linked ? [] : [r.dir]));

/** `owner/name` from an https, ssh or file remote URL. */
export function repoFromUrl(url: string | null): string | null {
  if (!url) return null;
  const repo = url
    .trim()
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .split(/[/:]/)
    .filter(Boolean)
    .slice(-2)
    .join("/");
  return validRepo(repo) ? repo : null;
}

/** Git in the box's checkouts, as the agent's user. */
export class BoxGit {
  private env: NodeJS.ProcessEnv;

  constructor(
    base: NodeJS.ProcessEnv,
    private runAs: Identity | null = null,
  ) {
    this.env = gitEnv(base, runAs);
  }

  run(args: string[], cwd: string, timeoutMs = GIT_TIMEOUT_MS) {
    return runGit(args, cwd, this.env, this.runAs, timeoutMs);
  }

  /**
   * A read beside the agent: its stdout, or null when git fails. With no optional locks, so it never takes `.git/index.lock` to refresh
   * the index (the agent's next `git add` or `git commit` would fail on it).
   */
  async read(args: string[], cwd: string, timeoutMs = GIT_TIMEOUT_MS): Promise<string | null> {
    const r = await this.run(["--no-optional-locks", ...args], cwd, timeoutMs);
    return r.code === 0 ? r.stdout : null;
  }

  /** The checkout's files, tracked and untracked but never ignored ones, in git's order; null when git cannot list them. */
  async files(dir: string, timeoutMs = 20_000): Promise<string[] | null> {
    const out = await this.read(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"], dir, timeoutMs);
    return out === null ? null : out.split("\0").filter(Boolean);
  }

  /** `owner/name` of the checkout's `origin`. */
  async origin(dir: string): Promise<string | null> {
    return repoFromUrl(await this.read(["remote", "get-url", "origin"], dir));
  }

  /** The commit checked out, or null outside a repository. */
  async head(dir: string): Promise<string | null> {
    return (await this.read(["rev-parse", "HEAD"], dir))?.trim() || null;
  }
}
