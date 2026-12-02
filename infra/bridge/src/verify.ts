import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { BoxGit, findRepos } from "./box-git";
import { gitEnv } from "./git";
import { asIdentity, type Identity } from "./runas";

// The live-test gate (docs/autonomy.md, "Live verification"; docs/services.md). Nothing is judged from what the agent did or said:
//   - What changed is read from git. Each checkout's working tree (tracked and untracked files, never ignored ones) is hashed into a
//     git tree id through a scratch index, so an edit made any way (an edit tool, a script, a rebase, Codex) shows the same.
//   - What was exercised is recorded. A request through a service's recording proxy (services.ts, record-proxy.ts), or a start of a
//     service without a port, stamps the trees as they are then: those exact trees ran.
//   - How much testing a change needs is the one thing a small model decides: it reads the diff from the last tree that passed and
//     answers none, local or prod_like. It never decides whether testing happened. When it cannot answer, the change needs local.
// The Stop hook, the PR gate (Claude's PreToolUse, the gh shim for agents without one) and a push to an open PR all ask the same question.

const GIT_TIMEOUT_MS = 10_000;
const TREE_TIMEOUT_MS = 30_000;
const MAX_STAT_CHARS = 4_000;
const MAX_DIFF_CHARS = 24_000;
/** The empty tree: what a repository first seen with no commit and nothing recorded is compared against. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
/** Requests to these paths are a health check, not a test. */
const READINESS = /^\/(?:_?health(?:z|check)?|readyz?|livez?|ping|__dorks\/)(?:[/?]|$)/i;

export type Tier = "none" | "local" | "prod_like";
/** A checkout's directory -> the tree id of its working tree. */
export type Trees = Map<string, string>;

export interface GitCtx {
  workDir: string;
  env: NodeJS.ProcessEnv;
  runAs: Identity | null;
}

// ---------------------------------------------------------------- the trees
/**
 * The working tree of the checkout at `dir` as a tree id, or null when git cannot say. A copy of the index (for its stat cache) takes
 * every file `git add -A` would; the real index and its lock are never touched, so the agent's own git commands never trip on it.
 */
export function workingTree(o: GitCtx, dir: string): Promise<string | null> {
  const script = [
    "set -e",
    "idx=$(git rev-parse --git-path index)",
    'tmp=$(mktemp "${TMPDIR:-/tmp}/dorks-tree.XXXXXX")',
    'trap \'rm -f "$tmp" "$tmp.lock"\' EXIT',
    'cp "$idx" "$tmp" 2>/dev/null || rm -f "$tmp"',
    'GIT_INDEX_FILE="$tmp" git --no-optional-locks add -A',
    'GIT_INDEX_FILE="$tmp" git --no-optional-locks write-tree',
  ].join("\n");
  const [bin, argv] = asIdentity(o.runAs, "sh", ["-c", script]);
  return new Promise((resolve) =>
    execFile(bin, argv, { cwd: dir, env: gitEnv(o.env, o.runAs), timeout: TREE_TIMEOUT_MS, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      const tree = String(stdout ?? "").trim();
      resolve(!err && /^[0-9a-f]{40,64}$/.test(tree) ? tree : null);
    }),
  );
}

/** Every checkout's working tree (box-git.ts `findRepos`); one git cannot read is left out. */
export async function treeState(o: GitCtx): Promise<Trees> {
  const trees: Trees = new Map();
  await Promise.all(
    findRepos(o.workDir).map(async (dir) => {
      const t = await workingTree(o, dir);
      if (t) trees.set(dir, t);
    }),
  );
  return trees;
}

/** The tree a commit holds, or null. */
export async function commitTree(o: GitCtx, dir: string, sha: string): Promise<string | null> {
  return (await new BoxGit(o.env, o.runAs).read(["rev-parse", "--verify", "--quiet", `${sha}^{tree}`], dir, GIT_TIMEOUT_MS))?.trim() || null;
}

/** What a checkout is compared against when nothing passed in it yet: the commit it shares with its default branch, else its HEAD. */
async function startingTree(o: GitCtx, dir: string): Promise<string> {
  const box = new BoxGit(o.env, o.runAs);
  const base = (await box.read(["merge-base", "HEAD", "origin/HEAD"], dir, GIT_TIMEOUT_MS))?.trim();
  return (await commitTree(o, dir, base || "HEAD")) ?? EMPTY_TREE;
}

/** The paths that differ between two trees of one checkout. */
export async function treeFiles(o: GitCtx, dir: string, from: string, to: string): Promise<string[]> {
  const out = await new BoxGit(o.env, o.runAs).read(["diff", "--name-only", "--no-renames", from, to], dir, GIT_TIMEOUT_MS);
  return (out ?? "").split("\n").filter(Boolean);
}

/** The change between two trees as the judge reads it: the stat, then the patch, cut to fit. */
async function treeDiff(o: GitCtx, dir: string, from: string, to: string): Promise<{ stat: string; patch: string }> {
  const box = new BoxGit(o.env, o.runAs);
  const [stat, patch] = await Promise.all([
    box.read(["diff", "--stat=160,120", "--find-renames", from, to], dir, GIT_TIMEOUT_MS),
    box.read(["diff", "--find-renames", "--unified=2", "--no-color", "--no-ext-diff", from, to], dir, GIT_TIMEOUT_MS),
  ]);
  return { stat: cut(stat ?? "", MAX_STAT_CHARS), patch: patch ?? "" };
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}\n…(cut)` : s);

// ---------------------------------------------------------------- the judge
export function tierPrompt(repos: { name: string; stat: string; patch: string }[]): string {
  let left = MAX_DIFF_CHARS;
  const parts = repos.map((r) => {
    const patch = cut(r.patch, Math.max(2_000, left));
    left -= patch.length;
    return [`<repository name="${r.name}">`, "<stat>", r.stat.trim() || "(empty)", "</stat>", "<diff>", patch.trim() || "(empty)", "</diff>", "</repository>"].join("\n");
  });
  return [
    "You decide how much live testing a code change needs before it ships. You see only the change (a diff of the working trees), never what the agent did or said.",
    "",
    "Answer with the lowest tier that is still safe:",
    '- "none": nothing that runs changed: documentation and markdown, code comments, test files and fixtures only, CI workflows, lint or editor configuration, changesets.',
    '- "local": anything that changes what the software does when it runs (code, UI, styles, user-facing copy, runtime configuration, dependencies, build scripts). It is tested by running the app in its sandbox and exercising what changed.',
    '- "prod_like": a change whose risk only shows with production\'s runtime, data or infrastructure: database migrations, queries or backfills over real data, deploy or infrastructure configuration, platform bindings, caching, authentication with real providers, performance-sensitive paths.',
    "",
    ...parts,
    "",
    'Reply with one line of JSON and nothing else: {"tier": "...", "what": "..."}. For local and prod_like, "what" is one sentence naming what to start and exactly what to exercise for THIS change (which page, endpoint or command); for none, an empty string.',
  ].join("\n");
}

/** The judge's reply, or null when it is unusable. */
export function parseTier(raw: string): { tier: Tier; what: string } | null {
  const m = /\{[\s\S]*\}/.exec(raw);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]) as { tier?: unknown; what?: unknown };
    if (o.tier !== "none" && o.tier !== "local" && o.tier !== "prod_like") return null;
    return { tier: o.tier, what: typeof o.what === "string" ? o.what.replace(/\s+/g, " ").trim().slice(0, 500) : "" };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the record
type Saved = { passed: [string, string][]; ran: [string, Tier][]; asked: string[] };

export interface LiveCheckDeps extends GitCtx {
  /** Where what passed and what ran is kept: the bridge restarts whenever the box wakes from a pause. */
  file: string;
  /** One answer from a small model (Haiku for Claude), or null. */
  judge: (prompt: string) => Promise<string | null>;
  log: (...a: unknown[]) => void;
}

/** What the gate found for the trees as they are now. */
export type Outcome =
  | { ok: true }
  | {
      ok: false;
      /** Set once per state of the trees: the agent was already sent back for exactly these. */
      asked: boolean;
      tier: Exclude<Tier, "none">;
      what: string;
      /** The repositories whose change was not exercised, relative to the work directory. */
      repos: string[];
    };

const key = (dir: string, tree: string) => `${dir}\0${tree}`;
const MAX_KEPT = 500;

/**
 * The record behind the gate: per checkout, the tree that last passed (exercised, or judged to need nothing); every tree that ran (a
 * recorded request or a run while it was checked out); the verdicts already given; the states the agent was already sent back for.
 */
export class LiveChecks {
  private passed = new Map<string, string>();
  private ran = new Map<string, Tier>();
  private asked = new Set<string>();
  private verdicts = new Map<string, Promise<{ tier: Tier; what: string }>>();
  private stamping: Promise<void> | null = null;
  private again = false;

  constructor(private d: LiveCheckDeps) {
    try {
      const s = JSON.parse(readFileSync(d.file, "utf8")) as Partial<Saved>;
      for (const [dir, tree] of s.passed ?? []) this.passed.set(dir, tree);
      for (const [k, tier] of s.ran ?? []) this.ran.set(k, tier);
      for (const k of s.asked ?? []) this.asked.add(k);
    } catch {
      // none yet, or unreadable: nothing passed, nothing ran
    }
  }

  /**
   * The running software was exercised (services.ts): the trees as they are now ran. A burst of requests is one stamp; one that
   * arrives while a stamp is being taken gets another after it. Resolves when the stamp is taken (tests wait on it).
   */
  exercised(e: { path?: string }, tier: Exclude<Tier, "none"> = "local"): Promise<void> {
    if (e.path !== undefined && READINESS.test(e.path)) return Promise.resolve();
    if (this.stamping) {
      this.again = true;
      return this.stamping;
    }
    this.stamping = (async () => {
      do {
        this.again = false;
        const trees = await treeState(this.d).catch(() => new Map() as Trees);
        for (const [dir, tree] of trees) {
          if (this.ran.get(key(dir, tree)) !== "prod_like") this.ran.set(key(dir, tree), tier);
          this.passed.set(dir, tree);
        }
        this.save();
      } while (this.again);
    })().finally(() => (this.stamping = null));
    return this.stamping;
  }

  /** The trees at the start of a session: what its changes are measured from, unless an earlier run of the bridge recorded more. */
  async start(): Promise<void> {
    const trees = await treeState(this.d).catch(() => new Map() as Trees);
    for (const [dir, tree] of trees) if (!this.passed.has(dir)) this.passed.set(dir, tree);
    this.save();
  }

  /**
   * Does the change in these trees (all checkouts, or the ones in `only`) need a live test it did not get? `prodLike`: this session has
   * a production-like environment to test in; without one, a prod_like change needs the local test, the strongest there is here.
   */
  async check(trees: Trees, o: { only?: string[]; prodLike: boolean }): Promise<Outcome> {
    const changed: { dir: string; from: string; to: string }[] = [];
    for (const [dir, to] of trees) {
      if (o.only && !o.only.includes(dir)) continue;
      const from = this.passed.get(dir) ?? (await startingTree(this.d, dir));
      if (from === to) continue;
      const level = this.ran.get(key(dir, to));
      if (level === "prod_like" || (level === "local" && !o.prodLike)) continue;
      changed.push({ dir, from, to });
    }
    if (!changed.length) return { ok: true };
    const state = changed.map((c) => key(c.dir, c.to)).join("\n");
    const verdict = await this.verdict(state, changed);
    // Every change that ran counts for local; a prod_like one ran locally still needs the environment, when there is one.
    const need: Tier = verdict.tier === "prod_like" && !o.prodLike ? "local" : verdict.tier;
    const open = changed.filter((c) => {
      const level = this.ran.get(key(c.dir, c.to));
      return need === "local" ? !level : need === "prod_like" ? level !== "prod_like" : false;
    });
    if (!open.length) {
      for (const c of changed) this.passed.set(c.dir, c.to);
      this.save();
      return { ok: true };
    }
    const asked = this.asked.has(state);
    if (!asked) {
      this.asked.add(state);
      this.save();
    }
    return { ok: false, asked, tier: verdict.tier === "none" ? "local" : verdict.tier, what: verdict.what, repos: open.map((c) => this.rel(c.dir)) };
  }

  /** The judge's tier for one state of the trees, asked once. No usable answer: local. */
  private verdict(state: string, changed: { dir: string; from: string; to: string }[]) {
    let v = this.verdicts.get(state);
    if (!v) {
      v = (async () => {
        const repos = await Promise.all(changed.map(async (c) => ({ name: this.rel(c.dir) || ".", ...(await treeDiff(this.d, c.dir, c.from, c.to)) })));
        const raw = await this.d.judge(tierPrompt(repos)).catch(() => null);
        const parsed = raw ? parseTier(raw) : null;
        this.d.log(parsed ? `live check: tier ${parsed.tier}` : "live check: the judge gave no tier, using local");
        return parsed ?? { tier: "local" as const, what: "" };
      })();
      this.verdicts.set(state, v);
      if (this.verdicts.size > 50) this.verdicts.delete(this.verdicts.keys().next().value!);
    }
    return v;
  }

  private rel(dir: string) {
    return dir.startsWith(this.d.workDir) ? dir.slice(this.d.workDir.length).replace(/^\/+/, "") : dir;
  }

  private save() {
    const tail = <T>(xs: T[]) => xs.slice(-MAX_KEPT);
    try {
      const s: Saved = { passed: [...this.passed], ran: tail([...this.ran]), asked: tail([...this.asked]) };
      writeFileSync(this.d.file, JSON.stringify(s), { mode: 0o600 });
    } catch {
      this.d.log("live check: could not save the record");
    }
  }
}

// ---------------------------------------------------------------- what the agent is told
export interface ServiceSummary {
  name: string;
  port: number | null;
  preview: boolean;
  state: string;
}

/** Why the change goes back: what to test, where, and that only recorded traffic counts. */
export function liveTestReason(at: "stop" | "pr" | "push" | "pushed", out: Extract<Outcome, { ok: false }>, services: ServiceSummary[], prodLike: boolean): string {
  const lead = {
    stop: "Before you stop: this change has not run.",
    pr: "Before you open this PR: this change has not run.",
    push: "Before you push to this open PR: this change has not run.",
    pushed: "Dorks: your push moved an open PR to a change that has not run.",
  }[at];
  const where = out.repos.filter(Boolean).length ? ` (${out.repos.filter(Boolean).join(", ")})` : "";
  const listed = services.map((s) => `\`${s.name}\`${s.port ? ` (port ${s.port}${s.preview ? ", opens as a preview" : ""})` : ""}`).join(", ");
  return [
    `${lead} Test it against the real running software${where}.${out.what ? ` ${out.what}` : ""}`,
    ...(out.tier === "prod_like" && !prodLike ? ["- It would be checked in a production-like environment; none is set up for this session, so the local test is the strongest one here."] : []),
    services.length
      ? `- Start what it needs with the dorks \`service_start\` tool: this box has ${listed}. A server it does not define starts the same way (a name, its command and port).`
      : "- Start what it needs with the dorks `service_start` tool (a name, the command and the port): it waits until the server answers and keeps its log.",
    "- Then exercise what changed through the service's port: curl the changed endpoints, or open the page (`preview_show`, Playwright) and go through what changed. A program without a port (a CLI, a script) counts when you run it with `service_start` and no port.",
    "- Only what goes through `service_start` is recorded: a server started by hand (`pnpm dev &`), unit tests, typecheck, lint, builds and mocks do not count. Any later edit needs a new run.",
    "Then report what you ran and what you saw.",
  ].join("\n");
}
