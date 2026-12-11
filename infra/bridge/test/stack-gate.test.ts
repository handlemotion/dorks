import type { SubscriptionView } from "@dorks/shared";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { HookService } from "../src/hooks";
import { findPrOpens, prOpenOf, StackGate } from "../src/stack-gate";
import type { BranchPrStatus } from "../src/work-scan";
import { fakeView, makeRemote, tmp } from "./helpers";

/** A clone of a local bare remote, laid out as the bridge does (<work>/<owner>/<name>). */
function checkout(fullName = "acme/demo") {
  const work = tmp("work-");
  const remote = makeRemote(fullName);
  const dir = join(work, fullName);
  mkdirSync(dirname(dir), { recursive: true });
  remote.sh(work, "clone", "-q", `${remote.baseUrl}/${fullName}.git`, dir);
  const git = (...args: string[]) =>
    remote
      .sh(dir, ...args)
      .toString()
      .trim();
  /** A branch from main that writes `text` to `file`, pushed. Returns its head. */
  const branch = (name: string, file: string, text: string, push = true) => {
    git("checkout", "-q", "-B", name, "origin/main");
    writeFileSync(join(dir, file), text);
    git("add", ".");
    git("commit", "-q", "-m", `${name}: ${file}`);
    if (push) git("push", "-q", "origin", name);
    return git("rev-parse", "HEAD");
  };
  return { work, dir, git, branch };
}

const open = (number: number, headRef: string, baseRef = "main", headSha?: string): SubscriptionView => ({
  ...fakeView({ repo: "acme/demo", number }),
  state: "open",
  headRef,
  baseRef,
  ...(headSha ? { headSha } : {}),
});

function gate(subs: SubscriptionView[] | null, prStatus: (repo: string, branch: string) => Promise<BranchPrStatus | null> = async () => null) {
  const logs: string[] = [];
  return { gate: new StackGate({ env: process.env, runAs: null, subs: async () => subs, prStatus, log: (...a) => void logs.push(a.join(" ")) }), logs };
}

describe("reading the commands that open PRs", () => {
  it("finds gh pr create with its base and head, and the gh stack commands, through env prefixes and bash -c", () => {
    expect(findPrOpens("cd x && gh pr create --fill --base feature-a -H me:feature-b")).toEqual([{ kind: "pr", base: "feature-a", head: "me:feature-b" }]);
    expect(findPrOpens("GH_PROMPT_DISABLED=1 gh pr create -B=main --title 'a; b'")).toEqual([{ kind: "pr", base: "main" }]);
    expect(findPrOpens(`bash -lc 'gh stack link --base main a b'`)).toEqual([{ kind: "stack" }]);
    expect(findPrOpens("gh stack submit --auto")).toEqual([{ kind: "stack" }]);
    expect(findPrOpens("gh pr view 12 && gh pr create --help && gh stack view")).toEqual([]);
    expect(prOpenOf(["pr", "create", "--base", "dev"])).toEqual({ kind: "pr", base: "dev" });
  });
});

describe("stack gate", () => {
  it("refuses a PR opened by hand on another PR's branch, every time, with the gh stack command that stacks it", async () => {
    const c = checkout();
    c.branch("feature-a", "a.txt", "a\n");
    c.branch("feature-b", "b.txt", "b\n", false);
    const { gate: g } = gate([open(5, "feature-a")]);
    const reason = await g.beforeOpen({ kind: "pr", base: "feature-a" }, c.dir);
    expect(reason).toContain("PR #5's branch");
    expect(reason).toContain("gh stack link --open feature-a feature-b");
    expect(await g.beforeOpen({ kind: "pr", base: "feature-a" }, c.dir)).toBe(reason); // not a one-time hint
    // A branch of an open PR the chat does not follow is found through GitHub.
    const other = gate([], async (_repo, branch) => (branch === "feature-a" ? { state: "open" } : { state: "none" }));
    expect(await other.gate.beforeOpen({ kind: "pr", base: "feature-a" }, c.dir)).toContain("the branch of an open PR");
    // The default branch, a branch that is no PR's, and gh stack itself are fine.
    expect(await g.beforeOpen({ kind: "pr", base: "main" }, c.dir)).toBeNull();
    expect(await gate([], async () => ({ state: "none" })).gate.beforeOpen({ kind: "pr", base: "release" }, c.dir)).toBeNull();
    expect(await g.beforeOpen({ kind: "stack" }, c.dir)).toBeNull();
  });

  it("points out once that a new PR conflicts with another open PR of the chat on the same base; a clean one passes", async () => {
    const c = checkout();
    c.branch("feature-a", "shared.txt", "one\n");
    c.branch("feature-c", "other.txt", "independent\n");
    c.branch("feature-b", "shared.txt", "two\n", false);
    const { gate: g } = gate([open(5, "feature-a"), open(6, "feature-c")]);
    const reason = await g.beforeOpen({ kind: "pr" }, c.dir);
    expect(reason).toContain("feature-b conflicts with your open PR on the same base");
    expect(reason).toContain("- #5 (feature-a): shared.txt");
    expect(reason).not.toContain("#6");
    expect(reason).toContain("git rebase feature-a && gh stack link --open feature-a feature-b");
    expect(await g.beforeOpen({ kind: "pr" }, c.dir)).toBeNull(); // said once: the agent may go ahead
    // Stacked on it instead (its head is in this branch): no conflict.
    c.git("checkout", "-q", "-B", "feature-d", "origin/feature-a");
    writeFileSync(join(c.dir, "shared.txt"), "one\nthen two\n");
    c.git("commit", "-q", "-am", "on top");
    expect(await gate([open(5, "feature-a")]).gate.beforeOpen({ kind: "stack" }, c.dir)).toBeNull();
  });

  it("does not count a PR merged since (squash or gh stack merge) against a new branch off main that touches none of its files", async () => {
    const c = checkout();
    c.branch("feature-a", "shared.txt", "one\n");
    // feature-a lands on main as a new commit (not its head), then main moves on in the same file.
    c.git("checkout", "-q", "-B", "main", "origin/main");
    for (const text of ["one\n", "three\n"]) {
      writeFileSync(join(c.dir, "shared.txt"), text);
      c.git("add", ".");
      c.git("commit", "-q", "-m", text.trim());
    }
    c.git("push", "-q", "origin", "main");
    c.branch("feature-b", "other.txt", "independent\n", false);
    // The chat's record still says #5 is open: the head merges with conflicts, but only in a file this branch does not change.
    expect(await gate([open(5, "feature-a")]).gate.beforeOpen({ kind: "pr" }, c.dir)).toBeNull();

    // A branch that does change it: GitHub says #5 merged, so it is not counted; while GitHub says open, it is.
    c.branch("feature-c", "shared.txt", "four\n", false);
    const merged = async () => ({ state: "merged" as const, number: 5, headSha: null });
    expect(await gate([open(5, "feature-a")], merged).gate.beforeOpen({ kind: "pr" }, c.dir)).toBeNull();
    const stillOpen = await gate([open(5, "feature-a")], async () => ({ state: "open" as const })).gate.beforeOpen({ kind: "pr" }, c.dir);
    expect(stillOpen).toContain("- #5 (feature-a): shared.txt");
  });

  it("says when a push makes one open PR conflict with another, and fails open without subscriptions", async () => {
    const c = checkout();
    c.branch("feature-a", "shared.txt", "one\n");
    const head = c.branch("feature-b", "shared.txt", "two\n");
    const { gate: g } = gate([open(5, "feature-a"), open(6, "feature-b")]);
    const said = await g.afterPush([{ dir: c.dir, repo: "acme/demo", branch: "feature-b", sha: head }]);
    expect(said).toContain("your PR #6 (feature-b) conflicts with another of your open PRs");
    expect(said).toContain("- #5 (feature-a): shared.txt");
    expect(await g.afterPush([{ dir: c.dir, repo: "acme/demo", branch: "feature-b", sha: head }])).toBeNull();
    expect(await gate(null).gate.beforeOpen({ kind: "pr" }, c.dir)).toBeNull();
  });

  it("refuses the hand-made chain in Claude's PreToolUse before the PR opens", async () => {
    const c = checkout();
    c.branch("feature-a", "a.txt", "a\n");
    c.branch("feature-b", "b.txt", "b\n", false);
    const subs = [open(5, "feature-a")];
    const svc = new HookService({
      workDir: c.work,
      stateDir: tmp("state-"),
      env: process.env,
      runAs: null,
      prs: { list: async () => subs, subscribe: async () => {}, unsubscribe: async () => {} },
      prStatus: async () => null,
      log: () => {},
    });
    const out = (await svc.methods["hook.preToolUse"]!({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "gh pr create --fill --base feature-a" }, cwd: c.dir })) as {
      hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string };
    };
    expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(out.hookSpecificOutput.permissionDecisionReason).toContain("gh stack link --open feature-a feature-b");
    // The gh shim's gate (Codex) reads the same from argv.
    const shim = (await svc.methods["hook.prGate"]!({ cwd: c.dir, argv: ["pr", "create", "-B", "feature-a"] })) as { reason: string | null };
    expect(shim.reason).toContain("PR #5's branch");
  });
});
