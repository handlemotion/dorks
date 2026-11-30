import type { PrRef, SubscriptionView } from "@dorks/shared";
import { chmodSync, mkdirSync, statSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { noteShared } from "../src/fresh-shots";
import { HookService, writeClaudeSettings, type HookDeps } from "../src/hooks";
import { prLookup } from "../src/pr-lookup";
import { findRepos } from "../src/box-git";
import type { BranchPrStatus } from "../src/work-scan";
import { fakeView, makeRemote, tmp } from "./helpers";

// A clone of a local bare remote under a fresh workdir, laid out as the bridge does: <work>/<owner>/<name>.
function checkout(fullName = "acme/demo", work = tmp("work-")) {
  const remote = makeRemote(fullName);
  const dir = join(work, fullName);
  mkdirSync(dirname(dir), { recursive: true });
  remote.sh(work, "clone", "-q", `${remote.baseUrl}/${fullName}.git`, dir);
  const git = (...args: string[]) =>
    remote
      .sh(dir, ...args)
      .toString()
      .trim();
  const commit = (file: string, msg = `edit ${file}`) => {
    writeFileSync(join(dir, file), `${msg}\n`);
    git("add", ".");
    git("commit", "-q", "-m", msg);
  };
  return { work, dir, git, commit, remote };
}

function fakePrs(initial: SubscriptionView[] | null = []) {
  const calls: string[] = [];
  const state = { list: initial };
  return {
    state,
    calls,
    prs: {
      list: async () => state.list,
      subscribe: async (ref: PrRef, source: string) => void calls.push(`sub ${ref.repo}#${ref.number} ${source}`),
      unsubscribe: async (ref: PrRef) => void calls.push(`unsub ${ref.repo}#${ref.number}`),
    } satisfies HookDeps["prs"],
  };
}

function service(work: string, over: Partial<HookDeps> & { subs?: SubscriptionView[] | null } = {}) {
  const logs: string[] = [];
  const p = fakePrs(over.subs === undefined ? [] : over.subs);
  const stateDir = over.stateDir ?? tmp("state-");
  const svc = new HookService({ workDir: work, stateDir, env: process.env, runAs: null, prs: p.prs, prStatus: async () => null, log: (...a) => void logs.push(a.join(" ")), ...over });
  const call = (method: string, input: unknown) => svc.methods[method]!(input) as Promise<any>;
  return {
    svc,
    logs,
    stateDir,
    prCalls: p.calls,
    subs: p.state,
    stop: (input: object = {}) => call("hook.stop", { hook_event_name: "Stop", session_id: "s1", stop_hook_active: false, ...input }),
    post: (command: string, response: unknown, tool = "Bash") => call("hook.postToolUse", { hook_event_name: "PostToolUse", tool_name: tool, tool_input: { command }, tool_response: response }),
    start: () => call("hook.sessionStart", { hook_event_name: "SessionStart", source: "startup" }),
  };
}

describe("Stop gate", () => {
  it("sends a nerd's wall of text back to be cut, once; a short answer, or a worker's long one, stops", async () => {
    const w = checkout();
    const wall = [
      "Migration 0003 is now live on the production database. I ran it on your Mac from the teams PR's branch, using your wrangler login.",
      "Before the run, wrangler listed 0003 as the only pending migration; afterwards it reported no migrations to apply. So the database step",
      "is done, but #7 isn't merged yet. **One gap until #7 merges:** the old code is still live. Anyone who signs up in the meantime won't",
      "get a personal org, and any Mac paired in the meantime won't belong to one.",
    ].join(" ");
    const short = "0003 is live in production; #7 still has to merge.\n\nNeeds you:\n- the collab seat price\n- the cloud-credit markup";
    const nerd = service(w.work, { brevity: () => true });
    const blocked = await nerd.stop({ last_assistant_message: wall });
    expect(blocked.decision).toBe("block");
    expect(blocked.reason).toContain("too long");
    expect(await nerd.stop({ last_assistant_message: wall, stop_hook_active: true })).toBeNull();
    expect(await nerd.stop({ last_assistant_message: short })).toBeNull();
    const list = "Status:\n" + Array.from({ length: 9 }, (_, i) => `- item ${i}`).join("\n");
    expect((await nerd.stop({ last_assistant_message: list })).reason).toContain("9 list or table rows");
    expect(await service(w.work).stop({ last_assistant_message: wall })).toBeNull();
  });

  it("lets a clean repo stop, without output", async () => {
    const w = checkout();
    expect(await service(w.work).stop()).toBeNull();
  });

  it("ignores a work dir with no repositories, or one that does not exist yet", async () => {
    expect(await service(tmp("empty-")).stop()).toBeNull();
    expect(await service(join(tmp("gone-"), "nope")).stop()).toBeNull();
  });

  it("blocks on commits not pushed to the upstream, naming the repo, its path and the branch", async () => {
    const w = checkout();
    w.git("checkout", "-q", "-b", "dork/x");
    w.commit("a.txt");
    w.git("push", "-q", "-u", "origin", "dork/x");
    w.commit("b.txt");
    w.commit("c.txt");
    const r = await service(w.work).stop();
    expect(r.decision).toBe("block");
    expect(Object.keys(r).sort()).toEqual(["decision", "reason"]);
    expect(r.reason).toContain("acme/demo");
    expect(r.reason).toContain(w.dir);
    expect(r.reason).toContain("branch dork/x: 2 commits not pushed to origin/dork/x");
  });

  it("blocks on a branch with commits beyond the default branch and no upstream; a fresh branch without commits is fine", async () => {
    const w = checkout();
    w.git("checkout", "-q", "-b", "dork/empty");
    expect(await service(w.work).stop()).toBeNull();
    w.git("checkout", "-q", "-b", "dork/x");
    w.commit("a.txt");
    const r = await service(w.work).stop();
    expect(r.reason).toContain("branch dork/x: 1 commit not pushed anywhere (no upstream)");
    expect(r.reason).not.toContain("dork/empty");
  });

  it("treats a branch that tracks the default branch as unpublished: pushing it would not be a push of the branch", async () => {
    const w = checkout();
    w.git("checkout", "-q", "-b", "feat", "origin/main");
    w.commit("a.txt");
    expect((await service(w.work).stop()).reason).toContain("branch feat: 1 commit not pushed anywhere");
  });

  it("sees commits made on the default branch itself", async () => {
    const w = checkout();
    w.commit("a.txt");
    expect((await service(w.work).stop()).reason).toContain("branch main: 1 commit not pushed to origin/main");
  });

  it("blocks on uncommitted edits and new files, but not on ignored ones", async () => {
    const w = checkout();
    writeFileSync(join(w.dir, ".gitignore"), "out/\n");
    w.git("add", ".gitignore");
    w.git("commit", "-q", "-m", "ignore out");
    w.git("push", "-q", "origin", "main");
    mkdirSync(join(w.dir, "out"));
    writeFileSync(join(w.dir, "out", "build.js"), "x\n");
    expect(await service(w.work).stop()).toBeNull();
    writeFileSync(join(w.dir, "new.txt"), "x\n");
    expect((await service(w.work).stop()).reason).toContain("branch main: 1 file changed and not committed");
  });

  it("counts a branch pushed without -u as pushed", async () => {
    const w = checkout();
    w.git("checkout", "-q", "-b", "dork/x");
    w.commit("a.txt");
    w.git("push", "-q", "origin", "dork/x");
    const prStatus = async () => ({ state: "open" as const });
    expect(await service(w.work, { prStatus }).stop()).toBeNull();
    w.commit("b.txt");
    expect((await service(w.work, { prStatus }).stop()).reason).toContain("1 commit not pushed to origin/dork/x");
  });

  it("skips a branch whose remote branch is gone (merged and cleaned up)", async () => {
    const w = checkout();
    w.git("checkout", "-q", "-b", "dork/x");
    w.commit("a.txt");
    w.git("push", "-q", "-u", "origin", "dork/x");
    w.git("checkout", "-q", "main");
    w.remote.sh(w.remote.bare, "branch", "-q", "-D", "dork/x");
    w.git("fetch", "-q", "--prune", "origin");
    expect(await service(w.work, { prStatus: async () => ({ state: "none" }) }).stop()).toBeNull();
  });

  describe("pushed branches without an open PR", () => {
    const pushed = () => {
      const w = checkout();
      w.git("checkout", "-q", "-b", "dork/x");
      w.commit("a.txt");
      w.git("push", "-q", "-u", "origin", "dork/x");
      return w;
    };

    it("blocks when the PR lookup says there is none, naming the repo and branch it asked about", async () => {
      const w = pushed();
      const asked: string[] = [];
      const r = await service(w.work, { prStatus: async (repo, branch) => (asked.push(`${repo}:${branch}`), { state: "none" }) }).stop();
      expect(asked).toEqual(["acme/demo:dork/x"]);
      expect(r.reason).toContain("branch dork/x: pushed to origin/dork/x, no pull request");
    });

    it("lets it stop when an open PR exists, or when that cannot be told (no gh, offline)", async () => {
      const w = pushed();
      expect(await service(w.work, { prStatus: async () => ({ state: "open" }) }).stop()).toBeNull();
      expect(await service(w.work, { prStatus: async () => null }).stop()).toBeNull();
    });

    it("blocks when new commits were pushed after the branch's PR was already merged or closed", async () => {
      const w = pushed();
      const mergedSha = w.git("rev-parse", "HEAD");
      // Same SHA as the merged PR: no new commits pushed after merge, so nothing to flag.
      expect(await service(w.work, { prStatus: async () => ({ state: "merged", number: 175, headSha: mergedSha }) }).stop()).toBeNull();
      // New commit pushed after merge: must block and tell the agent it did not go into #175.
      w.commit("b.txt");
      w.git("push", "-q", "origin", "dork/x");
      const merged = await service(w.work, { prStatus: async () => ({ state: "merged", number: 175, headSha: mergedSha }) }).stop();
      expect(merged.decision).toBe("block");
      expect(merged.reason).toContain("branch dork/x: pushed to origin/dork/x, but PR #175 is already merged — these commits did not go into it");
      const closed = await service(w.work, { prStatus: async () => ({ state: "closed", number: 42, headSha: mergedSha }) }).stop();
      expect(closed.decision).toBe("block");
      expect(closed.reason).toContain("PR #42 is already closed");
    });

    it("does not flag a merged PR when the local branch is behind the PR head (e.g. a collaborator added a commit before merging)", async () => {
      const w = pushed();
      const localSha = w.git("rev-parse", "HEAD");
      // Simulate a collaborator commit on top of localSha that was merged into the PR (both fetched and unfetched).
      w.commit("collab.txt");
      const collabSha = w.git("rev-parse", "HEAD");
      w.git("reset", "--hard", "-q", localSha);
      expect(await service(w.work, { prStatus: async () => ({ state: "merged", number: 175, headSha: collabSha }) }).stop()).toBeNull();
      expect(await service(w.work, { prStatus: async () => ({ state: "merged", number: 175, headSha: "0".repeat(40) }) }).stop()).toBeNull();
    });

    it("prefers live GitHub status over a stale cached open subscription, and falls back to open subscriptions when offline", async () => {
      const w = pushed();
      const mergedSha = w.git("rev-parse", "HEAD");
      w.commit("after-merge.txt");
      w.git("push", "-q", "origin", "dork/x");
      const openSub = [{ ...fakeView({ repo: "acme/demo", number: 7 }), headRef: "dork/x" }];
      // Even if the local cache still thinks #7 is open, a live lookup reporting it merged catches the push immediately.
      const blocked = await service(w.work, { prStatus: async () => ({ state: "merged", number: 7, headSha: mergedSha }), subs: openSub }).stop();
      expect(blocked).toMatchObject({ decision: "block" });
      expect(blocked.reason).toContain("PR #7 is already merged");
      // When live lookup is unavailable (null), an open subscription still lets it stop.
      expect(await service(w.work, { prStatus: async () => null, subs: openSub }).stop()).toBeNull();
    });
  });

  describe("once per condition", () => {
    const unpushed = () => {
      const w = checkout();
      w.git("checkout", "-q", "-b", "dork/x");
      w.commit("a.txt");
      return w;
    };

    it("raises a condition once; more commits on the same branch are the same condition", async () => {
      const w = unpushed();
      const s = service(w.work);
      expect(await s.stop()).toMatchObject({ decision: "block" });
      expect(await s.stop()).toBeNull();
      w.commit("b.txt");
      expect(await s.stop()).toBeNull();
    });

    it("raises only what is new: a second branch is blocked on its own, the first is not repeated", async () => {
      const w = unpushed();
      const s = service(w.work);
      await s.stop();
      w.git("checkout", "-q", "-b", "dork/y", "main");
      w.commit("y.txt");
      const r = await s.stop();
      expect(r.reason).toContain("branch dork/y");
      expect(r.reason).not.toContain("branch dork/x");
    });

    it("forgets a condition once it clears, so the same work going unpushed later is raised again", async () => {
      const w = unpushed();
      const s = service(w.work);
      await s.stop();
      w.git("push", "-q", "-u", "origin", "dork/x");
      expect(await s.stop({ session_id: "s1" })).toBeNull(); // cleared (and a PR exists below)
      w.commit("b.txt");
      expect((await s.stop()).reason).toContain("1 commit not pushed to origin/dork/x");
    });

    it("remembers across a bridge restart, and starts over in a new session", async () => {
      const w = unpushed();
      const first = service(w.work);
      await first.stop();
      const restarted = service(w.work, { stateDir: first.stateDir });
      expect(await restarted.stop()).toBeNull();
      expect(await restarted.stop({ session_id: "s2" })).toMatchObject({ decision: "block" });
    });

    it("a corrupt memory file is no memory", async () => {
      const w = unpushed();
      const first = service(w.work);
      await first.stop();
      writeFileSync(join(first.stateDir, "stop-gate.json"), "not json");
      expect(await service(w.work, { stateDir: first.stateDir }).stop()).toMatchObject({ decision: "block" });
    });

    it("never blocks while Claude is already continuing because of a block, and that does not use up the condition", async () => {
      const w = unpushed();
      const s = service(w.work);
      expect(await s.stop({ stop_hook_active: true })).toBeNull();
      expect(await s.stop()).toMatchObject({ decision: "block" });
      expect(await s.stop({ stop_hook_active: true })).toBeNull();
    });

    it("skips the turn that answers a `ready` notification, but not other notifications or user messages", async () => {
      const w = unpushed();
      const s = service(w.work);
      s.svc.noteTurn(["ci_passed", "ready"]);
      expect(await s.stop()).toBeNull();
      s.svc.noteTurn(["ci_failed"]);
      expect(await s.stop()).toMatchObject({ decision: "block" });
      w.git("checkout", "-q", "-b", "dork/y", "main");
      w.commit("y.txt");
      s.svc.noteTurn(["ready"]);
      expect(await s.stop()).toBeNull();
      s.svc.noteTurn([]); // a user message
      expect(await s.stop()).toMatchObject({ decision: "block" });
    });
  });

  it("scans every repository under the workdir, deeper than owner/name, and not node_modules, dot dirs or worktree checkouts", async () => {
    const a = checkout("acme/demo");
    const b = checkout("other/lib", a.work);
    for (const [dir, file] of [
      [a.dir, "a.txt"],
      [b.dir, "b.txt"],
    ] as const) {
      writeFileSync(join(dir, file), "x\n");
      a.remote.sh(dir, "add", ".");
      a.remote.sh(dir, "commit", "-q", "-m", "x");
    }
    const hidden = join(a.work, "node_modules/pkg");
    mkdirSync(hidden, { recursive: true });
    a.remote.sh(hidden, "init", "-q");
    a.git("worktree", "add", "-q", "-b", "wt", join(a.work, "wt"));
    expect(findRepos(a.work).sort()).toEqual([a.dir, b.dir].sort());
    const r = await service(a.work).stop();
    expect(r.reason).toContain("acme/demo");
    expect(r.reason).toContain("other/lib");
    expect(r.reason).not.toContain("node_modules");
    expect(findRepos(join(a.work, "x/y/z/w"))).toEqual([]);
  });

  it("fails open: a failing scan or lookup answers nothing and says so in the log", async () => {
    const w = checkout();
    w.git("checkout", "-q", "-b", "dork/x");
    w.commit("a.txt");
    w.git("push", "-q", "-u", "origin", "dork/x");
    const s = service(w.work, {
      prStatus: async () => {
        throw new Error("boom with detail");
      },
    });
    expect(await s.stop()).toBeNull();
    expect(s.logs).toEqual(["hook stop failed: Error"]);
    const broken = service(w.work, { subs: null, prs: { ...fakePrs().prs, list: () => Promise.reject(new Error("x")) } });
    expect(await broken.stop()).toBeNull();
  });
});

describe("PostToolUse", () => {
  const URL1 = "https://github.com/acme/demo/pull/12";
  const bash = (stdout: string, stderr = "") => ({ stdout, stderr, interrupted: false, isImage: false });

  it("subscribes to the PR `gh pr create` printed, as auto, and returns nothing", async () => {
    const s = service(tmp("w-"));
    expect(await s.post("gh pr create --fill --base main", bash(`${URL1}\n`, "Creating pull request for dork/x into main in acme/demo\n"))).toBeNull();
    expect(s.prCalls).toEqual(["sub acme/demo#12 auto"]);
  });

  it("finds the URL whichever way gh was invoked, and in stderr for `gh stack submit`", async () => {
    const s = service(tmp("w-"));
    await s.post("cd /x && gh -R acme/demo pr create --title 'a; b' --body-file -", bash(`${URL1}\n`));
    await s.post("gh stack submit --auto", bash("", "Created https://github.com/acme/demo/pull/21\nCreated https://github.com/acme/demo/pull/22\n"));
    expect(s.prCalls).toEqual(["sub acme/demo#12 auto", "sub acme/demo#21 auto", "sub acme/demo#22 auto"]);
  });

  it("is idempotent: a PR the shim already subscribed (listed in the backend's lowercase) is not subscribed again", async () => {
    const s = service(tmp("w-"), { subs: [fakeView({ repo: "acme/demo", number: 12 })] });
    await s.post("gh pr create", bash("https://github.com/Acme/Demo/pull/12\n"));
    expect(s.prCalls).toEqual([]);
  });

  it("subscribes even when the list has not loaded (the backend is idempotent)", async () => {
    const s = service(tmp("w-"), { subs: null });
    await s.post("gh pr create", bash(`${URL1}\n`));
    expect(s.prCalls).toEqual(["sub acme/demo#12 auto"]);
  });

  it("ignores commands that merely mention a PR URL, other tools, and tools that printed nothing useful", async () => {
    const s = service(tmp("w-"));
    await s.post("gh pr view 12 --json url", bash(`${URL1}\n`));
    await s.post("echo gh pr create", bash(`${URL1}\n`).stdout.replace(URL1, "nothing"));
    await s.post("cat notes.md", bash(`see ${URL1}\n`));
    await s.post("gh pr create", bash("no url printed\n"));
    await s.post("gh pr create", bash(`${URL1}\n`), "Write");
    expect(await s.post("gh pr create", undefined)).toBeNull();
    expect(await s.svc.methods["hook.postToolUse"]!(null)).toBeNull();
    expect(s.prCalls).toEqual([]);
  });

  it("reminds the agent, once, that it may follow a PR it inspected but is not subscribed to", async () => {
    const s = service(tmp("w-"), { subs: [fakeView({ repo: "acme/demo", number: 12 })] });
    const hint = await s.post("gh pr checks 111 -R acme/other", bash("build  pass\n"));
    expect(hint?.hookSpecificOutput?.additionalContext).toContain("not subscribed to acme/other#111");
    expect(await s.post("gh pr view 111 --repo acme/other", bash(""))).toBeNull(); // once per PR
    expect(await s.post("gh pr view https://github.com/Acme/Demo/pull/12", bash(""))).toBeNull(); // already followed
    expect(s.prCalls).toEqual([]); // the agent decides whether it relates to the chat
  });

  it("unsubscribes from a PR `gh pr close` closed, and keeps one `gh pr merge` merged so the poller follows its ship", async () => {
    const s = service(tmp("w-"), { subs: [fakeView({ repo: "acme/demo", number: 12 }), fakeView({ repo: "acme/demo", number: 13 }), fakeView({ repo: "acme/demo", number: 14 })] });
    expect(await s.post("gh pr merge 12 --squash --delete-branch", bash("", "✓ Squashed and merged pull request acme/demo#12 (Fix login)\n✓ Deleted branch dork/x\n"))).toBeNull();
    await s.post("gh pr close 13 --comment 'superseded'", bash("", "✓ Closed pull request Acme/Demo#13 (Old)\n"));
    await s.post("gh pr merge 14 --rebase", bash("✓ Rebased and merged pull request acme/demo#14 (X)\n"));
    expect(s.prCalls).toEqual(["unsub Acme/Demo#13"]); // #13 was printed with other casing and still matched the lowercase subscription
  });

  it("does not unsubscribe when the merge is only queued, was not subscribed, or the text is not from a merge or close", async () => {
    const s = service(tmp("w-"), { subs: [fakeView({ repo: "acme/demo", number: 12 })] });
    await s.post("gh pr merge 12 --auto --squash", bash("", "✓ Pull request acme/demo#12 will be automatically merged via squash when all requirements are met\n"));
    await s.post("gh pr merge 99", bash("", "✓ Merged pull request acme/demo#99 (Other)\n"));
    await s.post("git log --oneline", bash("Merged pull request acme/demo#12 (from a log)\n"));
    expect(s.prCalls).toEqual([]);
  });

  it("fails open when the backend refuses", async () => {
    const s = service(tmp("w-"), {
      prs: {
        list: async () => [],
        subscribe: async () => {
          throw new Error("backend down");
        },
        unsubscribe: async () => {},
      },
    });
    expect(await s.post("gh pr create", bash(`${URL1}\n`))).toBeNull();
    expect(s.logs).toEqual(["hook post-tool-use failed: Error"]);
  });
});

describe("SessionStart", () => {
  it("adds the subscribed PRs as additionalContext", async () => {
    const subs: SubscriptionView[] = [
      { ...fakeView({ repo: "acme/demo", number: 12 }), title: "Fix login", ci: "failing", review: "changes_requested", mergeable: false, ciFixAttempts: 1 },
      { ...fakeView({ repo: "acme/other", number: 3 }), ci: "passing", review: "approved", mergeable: true, status: "stalled", ciFixAttempts: 2 },
      fakeView({ repo: "acme/demo", number: 4 }),
    ];
    const r = await service(tmp("w-"), { subs }).start();
    expect(Object.keys(r)).toEqual(["hookSpecificOutput"]);
    expect(r.hookSpecificOutput.hookEventName).toBe("SessionStart");
    const ctx: string = r.hookSpecificOutput.additionalContext;
    expect(ctx).toContain('- acme/demo#12 "Fix login": CI failing, review changes_requested, has merge conflicts, CI fix attempts 1/2');
    expect(ctx).toContain("- acme/other#3: CI passing, review approved, mergeable, STALLED after 2/2 CI fix attempts");
    expect(ctx).toContain("- acme/demo#4: CI unknown, review none, mergeability unknown");
  });
});

describe("settings for `claude --settings`", () => {
  const self: [string, string] = ["/usr/local/bin/node", "/opt/dorks/cli.mjs"];

  it("is written readable by the Claude user, and stays so when rewritten", () => {
    const state = tmp("state-");
    const file = writeClaudeSettings(state, self);
    expect(statSync(file).mode & 0o777).toBe(0o644);
    chmodSync(file, 0o600);
    writeClaudeSettings(state, self);
    expect(statSync(file).mode & 0o777).toBe(0o644);
  });
});

describe("PR lookup through gh", () => {
  // A gh that records how it was called and answers with canned output. It only sees the environment prLookup gives it.
  function fakeGh(stdout: string, exit = 0) {
    const dir = tmp("gh-");
    const report = join(dir, "report");
    writeFileSync(join(dir, "gh"), `#!/bin/sh\nprintf '%s|%s\\n' "$GH_TOKEN" "$*" > '${report}'\nprintf '%s' '${stdout}'\nexit ${exit}\n`);
    chmodSync(join(dir, "gh"), 0o755);
    return { gh: join(dir, "gh"), seen: () => readFileSync(report, "utf8").trim() };
  }
  const lookup = (gh: string, token: string | null = "ghs_tok") => prLookup({ PATH: process.env.PATH, DORKS_REAL_GH: gh, BRIDGE_SECRET: "never-forwarded" }, "/nonexistent/cli.mjs", async () => token);

  it("parses open, merged, closed, and empty PR lists; returns null on failure or bad output", async () => {
    expect(await lookup(fakeGh('[{"number":5,"state":"OPEN","headRefOid":"aaa"}]').gh)("acme/demo", "b")).toEqual({ state: "open" });
    expect(await lookup(fakeGh('[{"number":4,"state":"CLOSED","headRefOid":"aaa"},{"number":5,"state":"OPEN","headRefOid":"bbb"}]').gh)("acme/demo", "b")).toEqual({ state: "open" });
    expect(await lookup(fakeGh('[{"number":175,"state":"MERGED","headRefOid":"e070db1"}]').gh)("acme/demo", "b")).toEqual({ state: "merged", number: 175, headSha: "e070db1" });
    expect(await lookup(fakeGh('[{"number":42,"state":"CLOSED","headRefOid":"abc"}]').gh)("acme/demo", "b")).toEqual({ state: "closed", number: 42, headSha: "abc" });
    expect(await lookup(fakeGh("[]").gh)("acme/demo", "b")).toEqual({ state: "none" });
    expect(await lookup(fakeGh("[]", 1).gh)("acme/demo", "b")).toBeNull();
    expect(await lookup(fakeGh("not json").gh)("acme/demo", "b")).toBeNull();
    expect(await lookup(fakeGh("{}").gh)("acme/demo", "b")).toBeNull();
    expect(await lookup(fakeGh("[]").gh, null)("acme/demo", "b")).toBeNull();
    expect(await lookup("/nonexistent/gh")("acme/demo", "b")).toBeNull();
  });
});

describe("push guard", () => {
  it("blocks a git push to a merged PR's branch, lets an open one through, and warns when GitHub cannot be asked", async () => {
    const w = checkout();
    w.git("checkout", "-q", "-b", "feat");
    w.commit("a.txt");
    const prHead = w.git("rev-parse", "HEAD");
    w.commit("b.txt", "follow-up after the merge");
    const merged: BranchPrStatus = { state: "merged", number: 7, headSha: prHead, url: "https://github.com/acme/demo/pull/7", base: "main", at: "2026-11-27T14:03:00Z" };
    const guard = (status: BranchPrStatus | null) => {
      const asked: string[] = [];
      const h = service(w.work, { prStatus: async (repo, branch) => (asked.push(`${repo} ${branch}`), branch === "feat" ? status : { state: "none" }) });
      const pre = (command: string) => h.svc.methods["hook.preToolUse"]!({ tool_name: "Bash", tool_input: { command }, cwd: w.dir }) as Promise<any>;
      return { asked, pre, after: (command: string) => h.svc.afterShell(command, w.dir) };
    };

    const m = guard(merged);
    expect(await m.pre("pnpm test")).toBeNull(); // not a push: GitHub is not asked
    const blocked = await m.pre("git add -A && git commit -qm wip; git push -u origin feat");
    expect(blocked.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(blocked.hookSpecificOutput.permissionDecisionReason).toBe(
      "PR #7 (https://github.com/acme/demo/pull/7) was already merged at 2026-11-27 14:03 UTC; this push to feat would not reach main. Create a branch from origin/main, cherry-pick your commit, and open a new PR.",
    );
    // Codex reports its commands wrapped in a shell, and only after they ran: the agent is told at once instead.
    expect(await m.after(`/bin/bash -lc 'cd ${w.dir} && git push origin HEAD'`)).toContain("PR #7");
    expect(m.asked).toEqual(["acme/demo feat"]); // one lookup, cached for the second push

    expect(await guard({ state: "open" }).pre("git push origin feat")).toBeNull();
    expect(await guard({ state: "open" }).after("git push origin feat")).toBeNull();
    // A new branch that only reuses the name of an old merged one (the PR's head is not in it) is not that PR's.
    w.git("checkout", "-q", "-b", "other", "origin/main");
    w.commit("c.txt");
    expect(await guard(merged).pre("git push origin other:feat")).toBeNull();

    // A branch switch earlier in the same command: HEAD now says nothing about what is pushed, so only a named branch is checked.
    w.git("checkout", "-q", "feat");
    const asked = guard(merged);
    expect(await asked.pre("git switch -c followup && git push -u origin HEAD")).toBeNull(); // the recovery the block asks for
    expect(await asked.pre("pnpm test 2>&1 && git checkout -b followup2 && git push -u origin followup2")).toBeNull();
    expect(asked.asked).toEqual(["acme/demo followup2"]);
    expect((await guard(merged).pre("pnpm test 2>&1 && git push")).hookSpecificOutput.permissionDecision).toBe("deny"); // still blocked
    expect((await guard(merged).pre("git switch -c x && git push origin HEAD:feat")).hookSpecificOutput.permissionDecision).toBe("deny");
    // A nested shell's `cd` stays in it: the push runs in this repo. A branch it may have switched still counts.
    expect((await guard(merged).pre("bash -c 'cd /tmp && git status' && git push origin HEAD")).hookSpecificOutput.permissionDecision).toBe("deny");
    expect(await guard(merged).pre("bash -c 'cd /tmp && git switch -c y' && git push origin HEAD")).toBeNull();

    const unknown = await guard(null).pre("git push origin HEAD:feat");
    expect(unknown.hookSpecificOutput.permissionDecision).toBeUndefined();
    expect(unknown.hookSpecificOutput.additionalContext).toContain("could not check GitHub");
  });
});

describe("verify gate", () => {
  const edit = { type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "/w/acme/shop/src/cart.ts" } }] } };
  const bash = (command: string) => ({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command } }] } });
  const web = [{ name: "web", port: 5173, preview: true, state: "stopped" }];

  it("sends a turn that changed code back once when the judge finds it was not exercised live, naming the services", async () => {
    const prompts: string[] = [];
    const judge = async (p: string) => (prompts.push(p), '{"verdict": "needs_live_test", "what": "Start web and add an item on /cart."}');
    const h = service(tmp("empty-"), { judge, services: () => web });
    h.svc.turnBoundary();
    h.svc.noteTurn([], "Fix the cart total");
    h.svc.activity.ingest(edit);
    h.svc.activity.ingest(bash("pnpm vitest run cart"));

    const r = await h.stop({ last_assistant_message: "Fixed, tests pass." });
    expect(r.decision).toBe("block");
    expect(r.reason).toContain("Start web and add an item on /cart.");
    expect(r.reason).toContain("`web` (port 5173, opens as a preview)");
    expect(prompts[0]).toContain("Fix the cart total");
    expect(prompts[0]).toContain("1. Edit: /w/acme/shop/src/cart.ts\n2. Bash: pnpm vitest run cart");
    expect(prompts[0]).toContain("Fixed, tests pass.");

    // The continuation is never blocked again, and the next turn starts from nothing: no edit, no judge.
    expect(await h.stop({ stop_hook_active: true })).toBeNull();
    expect(await h.stop()).toBeNull();
    expect(prompts).toHaveLength(1);
  });

  it("sends an answer back once when it shows a screenshot shared before the turn's last change", async () => {
    const c = checkout();
    const h = service(c.work);
    await h.svc.turnBoundary(); // the trees as they are before the edit, as at the end of the last turn
    noteShared("shot-before", Date.now() - 60_000);
    writeFileSync(join(c.dir, "page.tsx"), "export const Page = 2\n");
    noteShared("shot-after", Date.now() + 1_000);

    const r = await h.stop({ last_assistant_message: "Done.\n\n![Before](dorks-image:shot-before)\n![After](dorks-image:shot-after)" });
    expect(r.decision).toBe("block");
    expect(r.reason).toContain("A screenshot in your answer was taken before your last change");
    expect(h.logs.join("\n")).toContain("stale-screenshots");
    // An answer with only the new one, or with an image this bridge never shared, is not held for it.
    const fresh = service(c.work);
    await fresh.svc.turnBoundary();
    writeFileSync(join(c.dir, "page.tsx"), "export const Page = 3\n");
    noteShared("shot-newest", Date.now() + 1_000);
    const ok = await fresh.stop({ session_id: "s3", last_assistant_message: "![Now](dorks-image:shot-newest) ![Elsewhere](dorks-image:not-ours)" });
    expect(ok?.reason ?? "").not.toContain("screenshot");
  });

  it("lets it stop when the judge says verified, and falls back to a live-looking step after the last edit without a judge", async () => {
    const ok = service(tmp("empty-"), { judge: async () => '{"verdict": "verified", "what": ""}' });
    ok.svc.turnBoundary();
    ok.svc.activity.ingest(edit);
    expect(await ok.stop()).toBeNull();

    const fallback = service(tmp("empty-"), { judge: async () => null });
    fallback.svc.turnBoundary();
    fallback.svc.activity.ingest(bash("curl -s localhost:5173/cart"));
    fallback.svc.activity.ingest(edit);
    expect((await fallback.stop()).decision).toBe("block"); // the request came before the edit
    fallback.svc.activity.ingest(edit);
    fallback.svc.activity.ingest(bash("curl -s localhost:5173/cart"));
    expect(await fallback.stop({ stop_hook_active: false, session_id: "s2" })).toBeNull();
  });
});

describe("PR gate", () => {
  it("at gh pr create: tested first, then a verification_run on the commit, each asked once per commit", async () => {
    const w = checkout();
    w.commit("a.txt");
    const verified = new Set<string>();
    let engine: { data: string | null; traces: boolean } | null = { data: "DATABASE_URL", traces: true };
    let verdict = '{"verdict": "needs_live_test", "what": "Start api and GET /items."}';
    const h = service(w.work, { verification: () => engine, verifiedHeads: () => verified, judge: async () => verdict });
    const pre = (command: string) => h.svc.methods["hook.preToolUse"]!({ tool_name: "Bash", tool_input: { command }, cwd: w.dir }) as Promise<any>;
    const reason = async (command: string) => (await pre(command))?.hookSpecificOutput?.permissionDecisionReason ?? null;

    h.svc.activity.tool("Edit", { file_path: "a.txt" });
    expect(await pre("pnpm test")).toBeNull();
    expect(await reason("gh pr create --fill")).toMatch(/^Before you open this PR: test this change against the real running software/); // walk
    expect(await reason("gh pr create --fill")).toContain("verification_run"); // then run
    expect(await reason("gh pr create --fill")).toBeNull(); // each asked once: the agent may judge there is nothing to do

    w.commit("b.txt");
    verdict = '{"verdict": "verified", "what": ""}';
    verified.add(w.git("rev-parse", "HEAD"));
    expect(await pre("gh stack submit --auto")).toBeNull(); // tested, and a run started on this commit

    w.commit("c.txt");
    engine = null;
    expect(await pre("gh pr create --fill")).toBeNull(); // tested; no engine on this box, so no run is asked for
  });

  it("at a push to an open PR's branch: a commit no run reported on is asked for one, once", async () => {
    const w = checkout();
    w.git("checkout", "-q", "-b", "dork/x");
    w.commit("a.txt");
    const verified = new Set<string>();
    const h = service(w.work, { verification: () => ({ data: null, traces: true }), verifiedHeads: () => verified, prStatus: async () => ({ state: "open" as const }) });
    const pre = (command: string) => h.svc.methods["hook.preToolUse"]!({ tool_name: "Bash", tool_input: { command }, cwd: w.dir }) as Promise<any>;
    const reason = async (command: string) => (await pre(command))?.hookSpecificOutput?.permissionDecisionReason ?? null;
    expect(await reason("git push origin dork/x")).toMatch(/^Before you push to this open PR: .*verification_run/);
    expect(await reason("git push origin dork/x")).toBeNull(); // once per commit
    w.commit("b.txt");
    verified.add(w.git("rev-parse", "HEAD"));
    expect(await reason("git push origin dork/x")).toBeNull(); // a run reported on it
    w.commit("c.txt");
    expect(await h.svc.afterShell("git push origin dork/x", w.dir)).toMatch(/^Dorks: your push moved an open PR/); // Codex: after the fact
  });
});
