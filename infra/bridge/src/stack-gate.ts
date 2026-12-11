import type { SubscriptionView } from "@dorks/shared";
import { BoxGit } from "./box-git";
import { shellSegments } from "./push-guard";
import { errTag, type Log } from "./redact";
import type { Identity } from "./runas";
import type { BranchPrStatus } from "./work-scan";

// The stack gate (docs/autonomy.md, "Stacks"): an agent's PRs that build on each other or change the same lines go in one GitHub stack
// (`gh stack`), never side by side or chained by hand.
//   - A PR opened by hand on another PR's branch (`gh pr create --base <that branch>`) is no stack to GitHub: it cannot merge as one,
//     and merging it only lands it in that branch. Refused every time, with the `gh stack` command that makes it a stack.
//   - A new PR (or a push to an open one) whose head conflicts with another open PR of the chat on the same base: whichever merges
//     second conflicts. Said once per pair of heads, suggesting a stack; the agent may go ahead when they really are independent.
// Conflicts are a real three-way merge (`git merge-tree --write-tree`) of the two heads, not a guess from file names. It fails open:
// anything it cannot read lets the command through.

const GIT_TIMEOUT_MS = 10_000;
const FETCH_TIMEOUT_MS = 20_000;
/** Open PRs compared against at most, per check: a chat rarely has more, and each one is a fetch and a merge. */
const MAX_SIBLINGS = 6;
const MAX_FILES = 5;

/** A command that opens PRs: `gh pr create` (its --base, --head and --repo) or `gh stack submit|link`. */
export interface PrOpen {
  kind: "pr" | "stack";
  base?: string;
  head?: string;
  repo?: string;
}

const SHELLS = /(?:^|\/)(?:ba|z|da|k)?sh$/;
const VALUED: Record<string, keyof Omit<PrOpen, "kind">> = { "-B": "base", "--base": "base", "-H": "head", "--head": "head", "-R": "repo", "--repo": "repo" };

/** The PR-opening `gh` calls of argv words (the shim's argv, without the leading `gh`), or null when it opens none. */
export function prOpenOf(argv: string[]): PrOpen | null {
  const [a, b] = argv;
  const kind = a === "pr" && b === "create" ? "pr" : a === "stack" && (b === "submit" || b === "link") ? "stack" : null;
  if (!kind || argv.includes("-h") || argv.includes("--help")) return null;
  const out: PrOpen = { kind };
  for (let i = 2; i < argv.length; i++) {
    const w = argv[i]!;
    const eq = w.indexOf("=");
    const flag = eq > 0 ? w.slice(0, eq) : w;
    const key = VALUED[flag];
    if (!key) continue;
    const value = eq > 0 ? w.slice(eq + 1) : argv[++i];
    if (value) out[key] = value;
  }
  // `gh stack link --base` names the bottom's base: that is a stack, not a hand-made chain.
  if (kind === "stack") delete out.base;
  return out;
}

/** Every PR-opening `gh` call in a shell command line, following `bash -c '…'`. */
export function findPrOpens(command: string): PrOpen[] {
  if (!/\bgh\b/.test(command)) return [];
  const out: PrOpen[] = [];
  const walk = (line: string) => {
    for (const w of shellSegments(line)) {
      const words = w.filter((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x)); // VAR=value prefixes
      const [cmd = ""] = words;
      if (SHELLS.test(cmd)) {
        const c = words.findIndex((x) => /^-[a-z]*c[a-z]*$/.test(x));
        if (c !== -1 && words[c + 1]) walk(words[c + 1]!);
      } else if (/(?:^|\/)gh$/.test(cmd)) {
        const found = prOpenOf(words.slice(1));
        if (found) out.push(found);
      }
    }
  };
  walk(command);
  return out;
}

/** An open PR of the chat that a head conflicts with, and the files both change. */
export interface Clash {
  pr: SubscriptionView;
  files: string[];
}

const label = (s: SubscriptionView) => `#${s.number}${s.headRef ? ` (${s.headRef})` : ""}`;
const fileList = (files: string[]) => (files.length ? files.slice(0, MAX_FILES).join(", ") + (files.length > MAX_FILES ? ` and ${files.length - MAX_FILES} more` : "") : "the same files");

/** Why a hand-made chain is refused, and the `gh stack` command that makes it a stack. */
export function handChainReason(base: string, parent: number | null, head: string, trunk: string): string {
  const of = parent ? `PR #${parent}'s branch` : "the branch of an open PR";
  return [
    `Dorks: not opened. \`--base ${base}\` is ${of}: a PR opened by hand on another PR's branch is not a stack to GitHub. It cannot merge as one, and merging it only lands it in ${base}, not ${trunk}.`,
    "Make it a GitHub stack instead (bottom to top; it pushes the branches, opens the missing PRs on the right bases, ready for review, and links them):",
    `  gh stack link --open ${base} ${head}`,
    `For a new stack from scratch: \`gh stack init <bottom> <next>…\`, commit on each branch, then \`gh stack submit --auto --open\`. \`gh stack --help\` and the stacks skill (skill://stacks/SKILL.md) cover the rest.`,
  ].join("\n");
}

/** What to tell the agent about a new PR whose head conflicts with its other open PRs. */
export function clashReason(head: string, clashes: Clash[]): string {
  const lines = clashes.map((c) => `- ${label(c.pr)}: ${fileList(c.files)}`);
  const first = clashes[0]!.pr;
  return [
    `Dorks: not opened yet. ${head} conflicts with your open PR${clashes.length > 1 ? "s" : ""} on the same base, so whichever merges second will not merge cleanly:`,
    ...lines,
    "Changes that touch the same code belong in one stack, the later one on top of the earlier. Rebase this branch onto the other PR's branch and link them:",
    `  git rebase ${first.headRef ?? "<its branch>"} && gh stack link --open ${first.headRef ?? "<its branch>"} ${head}`,
    "If they really are independent and you will resolve the conflict once the first one merges, run the same command again: this is said once.",
  ].join("\n");
}

/** What to tell the agent after a push made its open PR conflict with another one of its PRs. */
export function pushClashReason(pr: SubscriptionView, clashes: Clash[]): string {
  const lines = clashes.map((c) => `- ${label(c.pr)}: ${fileList(c.files)}`);
  return [
    `Dorks: after this push, your PR ${label(pr)} conflicts with another of your open PRs on the same base, so whichever merges second will not merge cleanly:`,
    ...lines,
    `Stack them so they merge in order (rebase one onto the other, then \`gh stack link --open <bottom branch> <top branch>\`), or resolve the overlap now. Said once for these commits.`,
  ].join("\n");
}

export interface StackGateDeps {
  env: NodeJS.ProcessEnv;
  runAs: Identity | null;
  /** The chat's subscriptions; null when they could not be loaded (the gate then lets everything through). */
  subs: () => Promise<SubscriptionView[] | null>;
  /** The latest PR of a branch (pr-lookup.ts); null when GitHub cannot be asked. */
  prStatus: (repo: string, branch: string, timeoutMs?: number) => Promise<BranchPrStatus | null>;
  log: Log;
}

export class StackGate {
  /** Clashes already told, by both heads: a suggestion is made once. */
  private told = new Set<string>();

  constructor(private d: StackGateDeps) {}

  private git() {
    return new BoxGit(this.d.env, this.d.runAs);
  }

  /**
   * Before PRs open in the repository at `cwd`: the reason to refuse, or null. A hand-made chain is refused every time; a conflict with
   * another open PR of the chat once per pair of heads. Never throws.
   */
  async beforeOpen(open: PrOpen, cwd: string): Promise<string | null> {
    try {
      return await this.check(open, cwd);
    } catch (e) {
      this.d.log("stack gate failed:", errTag(e));
      return null;
    }
  }

  /** After (or before) a push to open PRs' branches: what to tell the agent about conflicts with its other PRs, or null. Never throws. */
  async afterPush(targets: { dir: string; repo: string; branch: string; sha: string | null }[]): Promise<string | null> {
    try {
      const subs = await this.d.subs();
      if (!subs) return null;
      for (const t of targets) {
        const pr = subs.find((s) => s.state === "open" && s.repo.toLowerCase() === t.repo.toLowerCase() && s.headRef === t.branch);
        if (!pr || !t.sha || !pr.baseRef) continue;
        const clashes = await this.clashes(t.dir, t.repo, t.sha, t.branch, pr.baseRef, subs);
        if (clashes.length) return pushClashReason(pr, clashes);
      }
    } catch (e) {
      this.d.log("stack gate (push) failed:", errTag(e));
    }
    return null;
  }

  private async check(open: PrOpen, cwd: string): Promise<string | null> {
    const git = this.git();
    const read = async (...args: string[]) => (await git.read(args, cwd, GIT_TIMEOUT_MS))?.trim() || null;
    const dir = await read("rev-parse", "--show-toplevel");
    if (!dir) return null;
    const repo = open.repo && /^[\w.-]+\/[\w.-]+$/.test(open.repo) ? open.repo : await git.origin(dir);
    if (!repo) return null;
    const trunk = (await read("symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"))?.replace(/^origin\//, "") || "main";
    const branch = open.head?.replace(/^[^:]+:/, "") ?? (await read("symbolic-ref", "--short", "-q", "HEAD"));
    const subs = await this.d.subs();
    const chain = await this.handChain(open, repo, trunk, branch, subs);
    if (chain) return chain;
    if (!subs || !branch) return null;
    const sha = await read("rev-parse", "--verify", "-q", `${open.head ? branch : "HEAD"}^{commit}`);
    if (!sha) return null;
    const base = open.kind === "pr" ? (open.base ?? trunk) : trunk;
    const clashes = await this.clashes(dir, repo, sha, branch, base, subs);
    if (!clashes.length) return null;
    this.d.log("stack gate: a new PR conflicts with", clashes.length, "open PR(s) of the chat");
    return clashReason(branch, clashes);
  }

  /** `gh pr create --base <an open PR's head>` (not the trunk): the refusal, said every time; else null. */
  private async handChain(open: PrOpen, repo: string, trunk: string, branch: string | null, subs: SubscriptionView[] | null): Promise<string | null> {
    if (open.kind !== "pr" || !open.base || open.base === trunk) return null;
    const parent = subs?.find((s) => s.state === "open" && s.repo.toLowerCase() === repo.toLowerCase() && s.headRef === open.base);
    const status = parent ? null : await this.d.prStatus(repo, open.base, 5_000);
    if (!parent && status?.state !== "open") return null;
    this.d.log("stack gate: refused a PR opened by hand on another PR's branch");
    return handChainReason(open.base, parent?.number ?? null, branch ?? "<this branch>", trunk);
  }

  /** The chat's other open PRs on `base` that `sha` conflicts with, not told before. */
  private async clashes(dir: string, repo: string, sha: string, branch: string, base: string, subs: SubscriptionView[]): Promise<Clash[]> {
    const siblings = subs.filter((s) => s.state === "open" && s.repo.toLowerCase() === repo.toLowerCase() && s.baseRef === base && s.headRef && s.headRef !== branch).slice(0, MAX_SIBLINGS);
    const out: Clash[] = [];
    for (const s of siblings) {
      const theirs = await this.commitOf(dir, s);
      if (!theirs) continue;
      const key = `${repo}#${s.number}|${theirs}|${sha}`;
      if (this.told.has(key)) continue;
      const conflicted = await this.conflicts(dir, theirs, sha);
      if (conflicted === null) continue;
      // Only what this head itself changes on its base: a conflict in files only the base gained since the other PR's head (a squash
      // or stack merge of that PR, later edits on main) is not this branch's.
      const mine = await this.changed(dir, sha, base);
      const files = mine ? conflicted.filter((f) => mine.has(f)) : conflicted;
      if (mine && conflicted.length && !files.length) continue;
      // The chat's record can lag GitHub (a PR merged with `gh stack merge`): a PR GitHub says merged or closed is not open.
      const status = await this.d.prStatus(repo, s.headRef!, 5_000).catch(() => null);
      if (status && status.state !== "open") continue;
      this.told.add(key);
      out.push({ pr: s, files });
    }
    return out;
  }

  /** The head commit of an open PR, fetched when the checkout does not have it. */
  private async commitOf(dir: string, s: SubscriptionView): Promise<string | null> {
    const git = this.git();
    const has = async (rev: string) => (await git.read(["rev-parse", "--verify", "-q", `${rev}^{commit}`], dir, GIT_TIMEOUT_MS))?.trim() || null;
    if (s.headSha && (await has(s.headSha))) return s.headSha;
    const fetched = await git.run(["fetch", "-q", "--no-tags", "origin", `refs/heads/${s.headRef}`], dir, FETCH_TIMEOUT_MS);
    return fetched.code === 0 ? has("FETCH_HEAD") : null;
  }

  /** The files `sha` changes since it left `origin/<base>`; null when git cannot say. */
  private async changed(dir: string, sha: string, base: string): Promise<Set<string> | null> {
    const git = this.git();
    const mb = (await git.read(["merge-base", sha, `refs/remotes/origin/${base}`], dir, GIT_TIMEOUT_MS))?.trim();
    if (!mb) return null;
    const out = await git.read(["diff", "--name-only", "--no-renames", mb, sha], dir, GIT_TIMEOUT_MS);
    return out === null ? null : new Set(out.split("\n").filter(Boolean));
  }

  /** The files a merge of two commits conflicts in; null when it merges cleanly or git cannot tell. */
  private async conflicts(dir: string, a: string, b: string): Promise<string[] | null> {
    const r = await this.git().run(["merge-tree", "--write-tree", "--name-only", "--no-messages", a, b], dir, GIT_TIMEOUT_MS);
    if (r.code !== 1) return null; // 0: clean; anything else: git could not merge them (unrelated histories, too old a git)
    return r.stdout.split("\n").slice(1).filter(Boolean);
  }
}
