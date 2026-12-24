import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { BoxGit, findRepos } from "./box-git";
import { gitEnv } from "./git";
import { asIdentity, type Identity } from "./runas";

// The live-test gate (docs/autonomy.md, "Live verification"; docs/services.md). Nothing is judged from what the agent did or said:
//   - What changed is read from git. Each checkout's working tree (tracked and untracked files, never ignored ones) is hashed into a
//     git tree id through a scratch index, so an edit made any way (an edit tool, a script, a rebase, Codex) shows the same.
//   - What was exercised is recorded. A request through a service's recording proxy (services.ts, record-proxy.ts), or a start of a
//     service without a port, stamps the trees as they are then: those exact trees ran.
//   - What was shown is recorded too: a screenshot shared to the chat (`screenshot_share`, previews.ts) stamps the trees as shown.
//   - How much testing a change needs is the one thing a small model decides: it reads the diff from the last tree that passed and
//     answers none, local or prod_like, and whether a screenshot can demonstrate a visual change. It never decides whether testing happened.
//     When it cannot answer, the change needs local. A change it calls visual also needs a screenshot of those exact trees.
// The Stop hook, the PR gate (Claude's PreToolUse, the gh shim for agents without one) and a push to an open PR all ask the same question.

const GIT_TIMEOUT_MS = 10_000;
const TREE_TIMEOUT_MS = 30_000;
const MAX_STAT_CHARS = 4_000;
const MAX_DIFF_CHARS = 24_000;
/** The empty tree: what a repository first seen with no commit and nothing recorded is compared against. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
/** Requests to these paths are a health check, not a test. */
const READINESS = /^\/(?:_?health(?:z|check)?|readyz?|livez?|ping|__dorks\/)(?:[/?]|$)/i;
/** Files that never change runtime or visual behavior, so the live-test judge can be skipped deterministically. */
const NON_RUNTIME_FILE =
  /(?:^|\/)(?:\.changeset\/.*\.md|README\.md|CHANGELOG\.md|CONTRIBUTING\.md|LICENSE|docs\/.*|__tests__\/.*|test\/.*|tests\/.*|\S+\.(?:md|txt|test\.[cm]?[jt]sx?|spec\.[cm]?[jt]sx?))$/i;

/** Whether every changed file in a repo is purely docs or tests (no runtime/UI impact). */
export function isNonRuntimeOnly(files: readonly string[]): boolean {
  return files.length > 0 && files.every((f) => NON_RUNTIME_FILE.test(f));
}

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

/** The commit a checkout shares with its default branch (what its PR is measured from), or null when git cannot say. */
async function baseCommit(o: GitCtx, dir: string): Promise<string | null> {
  return (await new BoxGit(o.env, o.runAs).read(["merge-base", "HEAD", "origin/HEAD"], dir, GIT_TIMEOUT_MS))?.trim() || null;
}

/** Whether commit `a` is in the history of `b` (false when git cannot say). */
async function isAncestor(o: GitCtx, dir: string, a: string, b: string): Promise<boolean> {
  if (a === b) return true;
  return (await new BoxGit(o.env, o.runAs).run(["--no-optional-locks", "merge-base", "--is-ancestor", a, b], dir, GIT_TIMEOUT_MS)).code === 0;
}

/** What a checkout is compared against when nothing passed on its base: the tree of that base, else of its HEAD. */
async function startingTree(o: GitCtx, dir: string, base: string | null): Promise<string> {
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

// ---------------------------------------------------------------- native-only files
// A screenshot is taken in a browser on this Linux box: it has no iOS or Android simulator. A file that only renders in a native app
// (Swift, Kotlin, an ios/ or android/ project, a .ios.tsx, or a React Native or Expo package with no react-native-web) cannot be shown
// here, so the judge is told which ones they are, and a change made only of them never needs a screenshot.
const NATIVE_FILE = /\.(?:swift|m|mm|kt|xib|storyboard)$|(?:^|\/)(?:ios|android|macos)\/|\.(?:xcodeproj|xcworkspace|xcassets)\/|\.(?:ios|android|native)\.[cm]?[jt]sx?$/i;
const SCRIPT_FILE = /\.[cm]?[jt]sx?$/i;

/** What a package.json says, or null when there is none at that path. */
export type ReadManifest = (path: string) => { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; peerDependencies?: Record<string, string> } | null;

/**
 * Does this changed file (relative to its checkout) render only in a native app? A script file counts when the nearest package.json
 * above it is a React Native or Expo package without react-native-web: such a package has no web target to open in a browser.
 */
export function nativeOnly(path: string, readManifest: ReadManifest): boolean {
  if (NATIVE_FILE.test(path)) return true;
  if (!SCRIPT_FILE.test(path)) return false;
  for (let dir = posix.dirname(path); ; dir = posix.dirname(dir)) {
    const pkg = readManifest(dir === "." ? "package.json" : `${dir}/package.json`);
    if (pkg) {
      const deps = { ...pkg.peerDependencies, ...pkg.devDependencies, ...pkg.dependencies };
      return ("react-native" in deps || "expo" in deps) && !("react-native-web" in deps);
    }
    if (dir === "." || dir === "/" || !dir) return false;
  }
}

/** A ReadManifest over a checkout's working tree, each package.json read once. */
function manifestsIn(root: string): ReadManifest {
  const seen = new Map<string, ReturnType<ReadManifest>>();
  return (path) => {
    if (!seen.has(path)) {
      let pkg: ReturnType<ReadManifest> = null;
      try {
        pkg = JSON.parse(readFileSync(join(root, path), "utf8"));
      } catch {
        // none here, or unreadable
      }
      seen.set(path, pkg && typeof pkg === "object" ? pkg : null);
    }
    return seen.get(path)!;
  };
}

/** What the gate asks for instead of a screenshot when the change renders only in a native app. */
const NATIVE_WHAT = "It renders only in a native app, which this box cannot run, so no screenshot is needed: exercise the behavior behind it, and say in your answer what you could not show.";

// ---------------------------------------------------------------- the judge
export function tierPrompt(repos: { name: string; stat: string; patch: string; native?: string[] }[]): string {
  let left = MAX_DIFF_CHARS;
  const parts = repos.map((r) => {
    const patch = cut(r.patch, Math.max(2_000, left));
    left -= patch.length;
    const native = r.native?.length ? ["<native-only>", ...r.native, "</native-only>"] : [];
    return [`<repository name="${r.name}">`, "<stat>", r.stat.trim() || "(empty)", "</stat>", ...native, "<diff>", patch.trim() || "(empty)", "</diff>", "</repository>"].join("\n");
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
    'Decide screenshot evidence separately from the live-testing tier. Set "visual" to true when a screenshot of the running app can demonstrate the changed presentation: a component, layout, style, icon, UI copy, chart, rendered image, or visible UI state. Name the page and state to capture in "what".',
    'Screenshots are taken in a web browser on a Linux sandbox with no iOS or Android simulator. Files listed under <native-only> render only in a native app (SwiftUI, UIKit, Android views, a React Native or Expo app with no web target), so a screenshot cannot show them: never ask for a screenshot or a web preview of them. If the presentation change is only in those files, set "visual" to false and in "what" name the behavior to exercise instead (an endpoint, a worker, the data the screen shows).',
    'Set "visual" to false when the evidence is runtime behavior that a screenshot cannot establish. Examples include API responses, CLI output, background jobs, and agent bridge changes to model routing, event delivery or response processing, even when their output eventually appears in an existing UI. Exercise that behavior directly and name the endpoint, command or event to check in "what". If a diff changes both behavior and presentation, require a screenshot for the presentation. For "none", always set "visual" to false.',
    "",
    'Reply with one line of JSON and nothing else: {"tier": "...", "visual": true|false, "what": "..."}. For local and prod_like, "what" is one sentence naming what to start and exactly what to exercise for THIS change (which page, endpoint, command or event); describe a real runtime action, since running a test suite does not satisfy the live gate. For none, use an empty string.',
  ].join("\n");
}

/** The judge's reply, or null when it is unusable. */
export function parseTier(raw: string): Verdict | null {
  const m = /\{[\s\S]*\}/.exec(raw);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]) as { tier?: unknown; visual?: unknown; what?: unknown };
    if (o.tier !== "none" && o.tier !== "local" && o.tier !== "prod_like") return null;
    return { tier: o.tier, visual: o.tier !== "none" && o.visual === true, what: typeof o.what === "string" ? o.what.replace(/\s+/g, " ").trim().slice(0, 500) : "" };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the record
/** The judge's answer for one state of the trees. */
export type Verdict = { tier: Tier; visual: boolean; what: string };

type Saved = {
  passed: [string, string][];
  bases?: [string, string][];
  heads?: [string, string][];
  ran: [string, Tier][];
  asked: string[];
  shown?: string[];
  visual?: string[];
  open?: OpenRun | null;
  askedRuns?: string[];
};

/** A candidate verification (candidate-verification.ts) that ended without passing: blocked, failed, or stopped before its checks. */
export type OpenRun = { id: string; outcome: "blocked" | "failed"; reason: string; repo?: string };
/** How a candidate verification ended, as previews.ts reads it from the Worker's answer. */
export type EndedRun = OpenRun | { id: string; outcome: "passed" };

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
      /** Set once per state of the trees and what it lacks: the agent was already sent back for exactly these. */
      asked: boolean;
      /** It never ran against the running software. */
      run: boolean;
      /** It changes what the user sees and no screenshot was shared of these trees. */
      show: boolean;
      tier: Exclude<Tier, "none">;
      what: string;
      /** The repositories whose change was not exercised, relative to the work directory. */
      repos: string[];
    };

const key = (dir: string, tree: string) => `${dir}\0${tree}`;
const MAX_KEPT = 500;

/**
 * The record behind the gate: per checkout, the tree that last passed a check and the base it passed on; every tree that ran (a recorded request or a run while
 * it was checked out); every tree a screenshot was shared of; the trees judged visual; the verdicts already given; the states the agent
 * was already sent back for.
 */
export class LiveChecks {
  private passed = new Map<string, string>();
  /**
   * Per checkout, the commit it shared with its default branch when its tree passed. When that moves (a new branch from a newer
   * main, a rebase, main merged in), the commits it brought are not the agent's change: the change is measured from the new base.
   */
  private bases = new Map<string, string>();
  /**
   * Per checkout, the commit checked out when its tree passed. A tree that passed on another line of history (a new branch from main
   * beside the one that passed, a branch switch) is not what this change is measured from: it is measured from its base.
   */
  private heads = new Map<string, string>();
  private ran = new Map<string, Tier>();
  private shownAt = new Set<string>();
  private visualAt = new Set<string>();
  private asked = new Set<string>();
  private verdicts = new Map<string, Promise<Verdict>>();
  private stamping = new Map<string, Promise<void>>();
  private again = new Set<string>();
  /** The last candidate verification, while it ended without passing; a later pass closes it. */
  private open: OpenRun | null = null;
  /** The runs the agent was already sent back for: once each. */
  private askedRuns = new Set<string>();

  constructor(private d: LiveCheckDeps) {
    try {
      const s = JSON.parse(readFileSync(d.file, "utf8")) as Partial<Saved>;
      for (const [dir, tree] of s.passed ?? []) this.passed.set(dir, tree);
      for (const [dir, base] of s.bases ?? []) this.bases.set(dir, base);
      for (const [dir, head] of s.heads ?? []) this.heads.set(dir, head);
      for (const [k, tier] of s.ran ?? []) this.ran.set(k, tier);
      for (const k of s.asked ?? []) this.asked.add(k);
      for (const k of s.shown ?? []) this.shownAt.add(k);
      for (const k of s.visual ?? []) this.visualAt.add(k);
      this.open = s.open ?? null;
      for (const id of s.askedRuns ?? []) this.askedRuns.add(id);
    } catch {
      // none yet, or unreadable: nothing passed, nothing ran
    }
  }

  /**
   * The running software was exercised (services.ts): the trees as they are now ran. A burst of requests is one stamp; one that
   * arrives while a stamp is being taken gets another after it. Resolves when the stamp is taken (tests wait on it). It does not move
   * what passed: the next check still judges the whole change since then, so a visual change is not passed by a request alone.
   */
  exercised(e: { path?: string }, tier: Exclude<Tier, "none"> = "local"): Promise<void> {
    if (e.path !== undefined && READINESS.test(e.path)) return Promise.resolve();
    return this.stamp("ran", (k) => {
      if (this.ran.get(k) !== "prod_like") this.ran.set(k, tier);
    });
  }

  /** Candidate evidence applies to the source tree tested by the run, even if the checkout has since changed. */
  async verifiedCandidate(repo: string, tree: string, masked: boolean) {
    if (!/^[0-9a-f]{40,64}$/.test(tree) || !findRepos(this.d.workDir).includes(repo)) return;
    const k = key(repo, tree);
    if (this.ran.get(k) !== "prod_like") this.ran.set(k, masked ? "prod_like" : "local");
    this.save();
  }

  /** A candidate verification ended (previews.ts): a pass closes the open run, anything else is open until a later run passes. */
  candidateEnded(run: EndedRun) {
    this.open = run.outcome === "passed" ? null : run;
    this.save();
  }

  /**
   * The run that last ended without passing, the first time a gate asks (`repo`: only one of that checkout); null when there is none or
   * the agent was already sent back for it. A blocked card is not where a verification ends: the agent fixes what blocked it and runs again.
   */
  unresolvedRun(repo?: string): OpenRun | null {
    const o = this.open;
    if (!o || this.askedRuns.has(o.id) || (repo && o.repo && o.repo !== repo)) return null;
    this.askedRuns.add(o.id);
    this.save();
    return o;
  }

  /** A screenshot went to the chat (`image.share`): the trees as they are now were shown. */
  shown(): Promise<void> {
    return this.stamp("shown", (k) => this.shownAt.add(k));
  }

  /** Some checkout's current tree was judged a visual change. */
  isVisual(trees: Trees): boolean {
    return [...trees].some(([dir, tree]) => this.visualAt.has(key(dir, tree)));
  }

  private stamp(kind: string, mark: (k: string) => void): Promise<void> {
    const busy = this.stamping.get(kind);
    if (busy) {
      this.again.add(kind);
      return busy;
    }
    const run = (async () => {
      do {
        this.again.delete(kind);
        const trees = await treeState(this.d).catch(() => new Map() as Trees);
        for (const [dir, tree] of trees) mark(key(dir, tree));
        this.save();
      } while (this.again.has(kind));
    })().finally(() => this.stamping.delete(kind));
    this.stamping.set(kind, run);
    return run;
  }

  /** The trees at the start of a session: what its changes are measured from, unless an earlier run of the bridge recorded more. */
  async start(): Promise<void> {
    const trees = await treeState(this.d).catch(() => new Map() as Trees);
    await Promise.all(
      [...trees].map(async ([dir, tree]) => {
        if (!this.passed.has(dir)) {
          this.passed.set(dir, tree);
          const head = await new BoxGit(this.d.env, this.d.runAs).head(dir);
          if (head) this.heads.set(dir, head);
        }
        if (this.bases.has(dir)) return;
        const base = await baseCommit(this.d, dir);
        if (base) this.bases.set(dir, base);
      }),
    );
    this.save();
  }

  /**
   * Does the change in these trees (all checkouts, or the ones in `only`) need a live test or a screenshot it did not get? `prodLike`:
   * this session has a production-like environment to test in; without one, a prod_like change needs the local test, the strongest there
   * is here.
   */
  async check(trees: Trees, o: { only?: string[]; prodLike: boolean }): Promise<Outcome> {
    const measured = await Promise.all(
      [...trees]
        .filter(([dir]) => !o.only || o.only.includes(dir))
        .map(async ([dir, to]) => {
          const [base, head] = await Promise.all([baseCommit(this.d, dir), new BoxGit(this.d.env, this.d.runAs).head(dir)]);
          const passed = this.passed.get(dir);
          const moved = !!base && this.bases.has(dir) && this.bases.get(dir) !== base;
          // The tree that passed counts only on its own line of history: HEAD then is in HEAD now.
          const passedHead = this.heads.get(dir);
          const elsewhere = !!passedHead && !!head && !(await isAncestor(this.d, dir, passedHead, head));
          const from = passed && !moved && !elsewhere ? passed : await startingTree(this.d, dir, base);
          return { dir, from, to, base, head };
        }),
    );
    const changed = measured.filter((c) => c.from !== c.to);
    const passBases = () => {
      for (const c of measured) {
        if (c.base) this.bases.set(c.dir, c.base);
        if (c.head) this.heads.set(c.dir, c.head);
        else this.heads.delete(c.dir);
      }
    };
    if (!changed.length) return { ok: true };
    const state = changed.map((c) => key(c.dir, c.to)).join("\n");
    const verdict = await this.verdict(changed.map((c) => key(c.dir, `${c.from}..${c.to}`)).join("\n"), changed);
    if (verdict.visual) for (const c of changed) this.visualAt.add(key(c.dir, c.to));
    // Every change that ran counts for local; a prod_like one ran locally still needs the environment, when there is one.
    const need: Tier = verdict.tier === "prod_like" && !o.prodLike ? "local" : verdict.tier;
    const ranEnough = (k: string) => {
      const level = this.ran.get(k);
      return need === "none" || (need === "local" ? !!level : level === "prod_like");
    };
    const shownEnough = (k: string) => need === "none" || !verdict.visual || this.shownAt.has(k);
    const open = changed.filter((c) => !ranEnough(key(c.dir, c.to)) || !shownEnough(key(c.dir, c.to)));
    if (!open.length) {
      for (const c of measured) this.passed.set(c.dir, c.to);
      passBases();
      this.save();
      return { ok: true };
    }
    const run = open.some((c) => !ranEnough(key(c.dir, c.to)));
    const show = open.some((c) => !shownEnough(key(c.dir, c.to)));
    const ask = `${state}\n${run ? "run" : ""}${show ? "show" : ""}`;
    const asked = this.asked.has(ask);
    if (!asked) {
      this.asked.add(ask);
      this.save();
    }
    return { ok: false, asked, run, show, tier: verdict.tier === "none" ? "local" : verdict.tier, what: verdict.what, repos: open.map((c) => this.rel(c.dir)) };
  }

  /** The judge's tier for one state of the trees, asked once. No usable answer: local. */
  private verdict(state: string, changed: { dir: string; from: string; to: string }[]) {
    let v = this.verdicts.get(state);
    if (!v) {
      v = (async () => {
        const repos = await Promise.all(
          changed.map(async (c) => {
            const [diff, files] = await Promise.all([treeDiff(this.d, c.dir, c.from, c.to), treeFiles(this.d, c.dir, c.from, c.to)]);
            const read = manifestsIn(c.dir);
            return { name: this.rel(c.dir) || ".", ...diff, files, native: files.filter((f) => nativeOnly(f, read)) };
          }),
        );
        if (repos.every((r) => isNonRuntimeOnly(r.files))) {
          this.d.log("live check: docs/tests-only change, skipping judge (tier none)");
          return { tier: "none" as const, visual: false, what: "" };
        }
        const raw = await this.d.judge(tierPrompt(repos)).catch(() => null);
        const parsed = raw ? parseTier(raw) : null;
        this.d.log(parsed ? `live check: tier ${parsed.tier}` : "live check: the judge gave no tier, using local");
        const v: Verdict = parsed ?? { tier: "local", visual: false, what: "" };
        // Nothing a browser here can render changed: a screenshot is impossible, whatever the judge said.
        const allNative = repos.every((r) => r.files.length > 0 && r.native.length === r.files.length);
        if (v.visual && allNative) {
          this.d.log("live check: a native-only change, no screenshot needed");
          return { ...v, visual: false, what: NATIVE_WHAT };
        }
        return v;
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
      const s: Saved = {
        passed: [...this.passed],
        bases: [...this.bases],
        heads: [...this.heads],
        ran: tail([...this.ran]),
        asked: tail([...this.asked]),
        shown: tail([...this.shownAt]),
        visual: tail([...this.visualAt]),
        open: this.open,
        askedRuns: tail([...this.askedRuns]),
      };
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

/** Why the change goes back: what is missing (a run, a screenshot), where to get it, and that only what Dorks records counts. */
export function liveTestReason(at: "stop" | "pr" | "push" | "pushed", out: Extract<Outcome, { ok: false }>, services: ServiceSummary[], prodLike: boolean): string {
  const missing =
    out.run && out.show ? "this change has not run, and it changes what the user sees" : out.run ? "this change has not run" : "this change alters what the user sees and no screenshot shows it";
  const lead = {
    stop: `Before you stop: ${missing}.`,
    pr: `Before you open this PR: ${missing}.`,
    push: `Before you push to this open PR: ${missing}.`,
    pushed: `Dorks: your push moved an open PR to a change that ${missing.replace(/^this change /, "")}.`,
  }[at];
  const where = out.repos.filter(Boolean).length ? ` (${out.repos.filter(Boolean).join(", ")})` : "";
  const listed = services.map((s) => `\`${s.name}\`${s.port ? ` (port ${s.port}${s.preview ? ", opens as a preview" : ""})` : ""}`).join(", ");
  const ui = services.find((s) => s.preview && s.port);
  return [
    `${lead} ${out.run ? "Test it against the real running software" : "Show it"}${where}.${out.what ? ` ${out.what}` : ""}`,
    ...(out.run && out.tier === "prod_like" && !prodLike
      ? ["- It would be checked in a production-like environment; none is set up for this worker, so the local test is the strongest one here."]
      : []),
    ...(out.run
      ? [
          out.tier === "prod_like" && prodLike
            ? "Start a candidate with verification_start, exercise the change through its URL, and submit your evidence with verification_finish."
            : services.length
              ? `- Start what it needs with the dorks \`service_start\` tool: this box has ${listed}. A server it does not define starts the same way (a name, its command and port).`
              : "- Start what it needs with the dorks `service_start` tool (a name, the command and the port): it waits until the server answers and keeps its log.",
          "- Then exercise what changed through the service's port: curl the changed endpoints, or open the page (`preview_show` puts it in the user's Artifacts) and go through what changed. A program without a port (a CLI, a script) counts when you run it with `service_start` and no port.",
        ]
      : []),
    ...(out.show
      ? [
          `- Screenshot the changed page with the dorks \`screenshot_share\` tool and its \`url\` (${ui ? `e.g. http://localhost:${ui.port}/…; ` : ""}a stopped build service on that port starts by itself, and the page opens in the user's Artifacts as a running preview), or share a Playwright capture by \`path\` and open the page with \`preview_show\`. Look at it, fix what is wrong, and put the image line and the preview URL in your final answer.`,
        ]
      : []),
    "- Only what Dorks records counts: requests through `service_start`'s ports and screenshots shared with `screenshot_share`. A server started by hand, unit tests, e2e suites, typecheck, lint and builds do not. Any later edit needs a new run.",
    "Then report what you ran and what you saw.",
  ].join("\n");
}

/**
 * The last candidate verification ended without passing (`LiveChecks.unresolvedRun`): what the agent is told. Its card says blocked or
 * failed until a later run passes, so the agent fixes what stopped it and runs again rather than leaving that card as the answer.
 */
export function rerunReason(at: "stop" | "pr", run: OpenRun): string {
  const lead = at === "stop" ? "Before you stop" : "Before you open this PR";
  const how = run.outcome === "failed" ? "failed" : "was blocked";
  return [
    `${lead}: your last verification ${how}, and the chat shows that card as this change's result. It said: ${run.reason}`,
    run.outcome === "failed"
      ? "- If the change is wrong, fix it. If the check was wrong, correct it. Then run verification_start again on the new snapshot."
      : "- Give the candidate what it was missing and run verification_start again. Start stand-ins for what it cannot reach here (a fake for an outside API, a local store or queue) with `service_start`, pass their URLs and settings in verification_start's `env`, and copy untracked config (a .dev.vars, a .env) into the candidate with its `setup` command. The stand-ins you built to test locally are usually exactly what it needs.",
    "- Exercise the change through the new run's URL and finish it with verification_finish, so the card shows what you found.",
    "- Leave it blocked only when nothing on this box can stand in for what is missing, and then say in your final answer what is still unverified and why.",
  ].join("\n");
}
