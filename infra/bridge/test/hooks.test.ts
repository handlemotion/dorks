import type { PrRef, SubscriptionView } from "@dorks/shared";
import { chmodSync, mkdirSync, statSync, writeFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { noteShared } from "../src/fresh-shots";
import { HookService, writeClaudeSettings, type HookDeps } from "../src/hooks";
import { prLookup } from "../src/pr-lookup";
import { findRepos } from "../src/box-git";
import { LiveChecks, nativeOnly, type ReadManifest, treeState } from "../src/verify";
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
    const logged = readFileSync(join(nerd.stateDir, "stop-blocks.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ kinds: expect.any(Array), chars: blocked.reason.length });
    expect(await nerd.stop({ last_assistant_message: wall, stop_hook_active: true })).toBeNull();
    expect(await nerd.stop({ last_assistant_message: short })).toBeNull();
    const list = "Status:\n" + Array.from({ length: 9 }, (_, i) => `- item ${i}`).join("\n");
    expect((await nerd.stop({ last_assistant_message: list })).reason).toContain("9 list or table rows");
    expect(await nerd.stop({ last_assistant_message: "(pass)" })).toBeNull();
    expect(blocked.reason).toContain("Only your rewrite is shown");
    expect(blocked.reason).toContain("exactly (pass)");
    expect(await service(w.work).stop({ last_assistant_message: wall })).toBeNull();
  });

  it("sends a nerd's restated acknowledgement back when the turn only delegated; a few words, or a turn that read something, stops", async () => {
    const w = checkout();
    const restated = "Sent the squircle badge change to the worker on the inbox page.";
    const after = (tools: string[]) =>
      service(w.work, {
        skipShip: () => true,
        brevity: () => true,
        grounding: () => ({ turn: () => ({ ask: "make the badge a squircle", items: tools.map((tool) => ({ tool, input: "", output: "ok", claim: false })) }), ask: async () => null }),
      });
    const blocked = await after(["mcp__dorks__dork_send"]).stop({ last_assistant_message: restated });
    expect(blocked.decision).toBe("block");
    expect(blocked.reason).toContain("acknowledges an instruction you handed to a worker");
    expect(await after(["mcp__dorks__dork_send", "mcp__dorks__message_react"]).stop({ last_assistant_message: "(pass)" })).toBeNull();
    expect(await after(["mcp__dorks__pr_status", "mcp__dorks__dork_send"]).stop({ last_assistant_message: restated })).toBeNull();
  });

  it("lets a forward and a reaction end on (pass); sends a bare ack in words back once, but not a new worker's model and effort", async () => {
    const w = checkout();
    const after = (tools: string[]) =>
      service(w.work, {
        skipShip: () => true,
        brevity: () => true,
        grounding: () => ({ turn: () => ({ ask: "pass this to whoever has billing", items: tools.map((tool) => ({ tool, input: "", output: "ok", claim: false })) }), ask: async () => null }),
      });
    const forwarded = ["mcp__dorks__dork_forward", "mcp__dorks__message_react"];
    expect(await after(forwarded).stop({ last_assistant_message: "(pass)" })).toBeNull();
    expect(await after(["mcp__dorks__message_react"]).stop({ last_assistant_message: "(pass)" })).toBeNull();
    // A hand-over that ends silent with no reaction leaves the user without a sign it landed: sent back once.
    const unseen = await after(["mcp__dorks__dork_forward"]).stop({ last_assistant_message: "(pass)" });
    expect(unseen.reason).toContain("no sign it landed");
    expect(await after(["mcp__dorks__dork_forward"]).stop({ last_assistant_message: "(pass)", stop_hook_active: true })).toBeNull();
    // A restated ack after a forward is an acknowledgement too: the forward counts as handing over.
    const restated = await after(forwarded).stop({ last_assistant_message: "Forwarded your screenshot of the Pay button to the billing worker." });
    expect(restated.reason).toContain("acknowledges an instruction you handed to a worker");
    for (const ack of ["Sent to the worker.", "On it."]) {
      const blocked = await after(["mcp__dorks__dork_send"]).stop({ last_assistant_message: ack });
      expect(blocked.decision).toBe("block");
      expect(blocked.reason).toContain("only acknowledges");
      expect(blocked.reason).toContain("message_react");
      expect(await after(["mcp__dorks__dork_send"]).stop({ last_assistant_message: ack, stop_hook_active: true })).toBeNull();
    }
    expect(await after(["mcp__dorks__dork_create"]).stop({ last_assistant_message: "On it, Opus 5.5 at high." })).toBeNull();
    // A worker's chat is not held to a dork's voice.
    expect(await service(w.work, { skipShip: () => true }).stop({ last_assistant_message: "On it." })).toBeNull();
  });

  it("sends a nerd's AI tells back once, naming them; a plain reply, or a worker's, stops", async () => {
    const w = checkout();
    const nerd = service(w.work, { brevity: () => true });
    const staged = "Great question! The fix isn't just faster, but safer \u2014 PR #42 is green.";
    const blocked = await nerd.stop({ last_assistant_message: staged });
    expect(blocked.decision).toBe("block");
    expect(blocked.reason).toContain("reads as AI-written");
    expect(blocked.reason).toContain("a staged opener");
    expect(await nerd.stop({ last_assistant_message: staged, stop_hook_active: true })).toBeNull();
    expect(await nerd.stop({ last_assistant_message: "The fix is faster and safer. PR #42 is green; want me to merge it?" })).toBeNull();
    expect(await service(w.work).stop({ last_assistant_message: staged })).toBeNull();
  });

  it("sends a nerd's closing ask for a step it could take back once; the user's call, or a worker's ask, stops", async () => {
    const w = checkout();
    const nerd = service(w.work, { brevity: () => true });
    const ask = "Filed the coupon bug as #873. Should I put a worker on #873?";
    const blocked = await nerd.stop({ last_assistant_message: ask });
    expect(blocked.decision).toBe("block");
    expect(blocked.reason).toContain("asking permission for a step you could take yourself");
    expect(await nerd.stop({ last_assistant_message: ask, stop_hook_active: true })).toBeNull();
    expect(await nerd.stop({ last_assistant_message: "Filed the coupon bug as #873 and put a worker on it." })).toBeNull();
    expect(await nerd.stop({ last_assistant_message: "PR #42 is green. Want me to merge it?" })).toBeNull();
    expect(await service(w.work).stop({ last_assistant_message: ask })).toBeNull();
  });

  it("sends a nerd's PR claims back when pr_status did not read them this turn or GitHub says otherwise, once; fails open", async () => {
    const w = checkout();
    const merged = {
      repo: "handlemotion/dorks",
      number: 827,
      url: "https://github.com/handlemotion/dorks/pull/827",
      title: "Cards",
      state: "merged" as const,
      draft: false,
      mergeable: "unknown" as const,
      checks: [],
      ci: "none" as const,
      review: "none" as const,
      headSha: "c5f0e60a00000000",
      fetchedAt: Date.now(),
    };
    const read: (typeof merged)[] = [];
    const nerd = service(w.work, { brevity: () => true, skipShip: () => true, prFacts: () => ({ checked: () => read, fetch: async () => [merged] }) });
    const blocked = await nerd.stop({ last_assistant_message: "#827 is open and green." });
    expect(blocked.decision).toBe("block");
    expect(blocked.reason).toContain("handlemotion/dorks#827 merged");
    expect(await nerd.stop({ last_assistant_message: "#827 is open and green.", stop_hook_active: true })).toBeNull();
    read.push(merged);
    expect(await nerd.stop({ last_assistant_message: "#827 merged." })).toBeNull();
    const down = service(w.work, {
      brevity: () => true,
      skipShip: () => true,
      prFacts: () => ({
        checked: () => [],
        fetch: async () => {
          throw new Error("GitHub is down");
        },
      }),
    });
    expect(await down.stop({ last_assistant_message: "#827 is open and green." })).toBeNull();
  });

  it("sends a nerd's unsupported claims back once (grounding), beside PR facts; fails open when the small model does not answer", async () => {
    const w = checkout();
    const prompts: string[] = [];
    const grounded = (answer: string | null) =>
      service(w.work, {
        skipShip: () => true,
        grounding: () => ({
          turn: () => ({ ask: "is it live?", items: [{ tool: "incoming notification", input: "", output: "worker: deployed and verified", claim: true }] }),
          ask: async (p) => (prompts.push(p), answer),
        }),
      });
    const blocked = await grounded('{"unsupported":[{"claim":"It is deployed","why":"only a worker\'s report"}]}').stop({ last_assistant_message: "It is deployed." });
    expect(blocked.decision).toBe("block");
    expect(blocked.reason).toContain('"It is deployed" (only a worker\'s report)');
    expect(prompts[0]).toContain("worker: deployed and verified");
    expect(await grounded('{"unsupported":[]}').stop({ last_assistant_message: "The worker says it is deployed." })).toBeNull();
    expect(await grounded(null).stop({ last_assistant_message: "It is deployed." })).toBeNull();
    expect(await grounded('{"unsupported":[{"claim":"x","why":"y"}]}').stop({ last_assistant_message: "x", stop_hook_active: true })).toBeNull();
  });

  it("does not hold a coordinator to the ship gate: a branch it fetched to read a worker's PR is not its work", async () => {
    const w = checkout();
    w.git("checkout", "-q", "-b", "pr804");
    w.commit("a.txt");
    expect((await service(w.work).stop()).decision).toBe("block");
    expect(await service(w.work, { skipShip: () => true, brevity: () => true }).stop({ last_assistant_message: "PR #804 is green." })).toBeNull();
  });

  it("blocks a peer worker from telling the user to open another worker themselves, without turning on coordinator brevity", async () => {
    const w = checkout();
    const peer = service(w.work, { checkHandBack: () => true });
    const blocked = await peer.stop({ last_assistant_message: "Open this request in an Omni worker so those changes land in the right repo." });
    expect(blocked.decision).toBe("block");
    expect(blocked.reason).toContain("call dork_create yourself");
    expect(await peer.stop({ last_assistant_message: "Open this request in an Omni worker.", stop_hook_active: true })).toBeNull();
    // Long status replies stay allowed for peer workers (only coordinators get brevityReason).
    expect(await peer.stop({ last_assistant_message: "Started a worker on handlemotion/wok. " + "detail ".repeat(40) })).toBeNull();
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

    it("lets a turn that sleeps until a run ends stop mid-task, and asks again when it is woken", async () => {
      const w = unpushed();
      const s = service(w.work);
      s.svc.noteWaiting();
      expect(await s.stop()).toBeNull();
      s.svc.noteTurn([]); // woken by the run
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

  it("briefs a session that starts afresh with the handoff from the runtime it was moved from, never a resumed one", async () => {
    const s = service(tmp("w-"), { handoff: () => "## Handoff\nUntil now you ran on Claude Code (Opus 5.5)." });
    const call = (input: object) => s.svc.methods["hook.sessionStart"]!(input) as Promise<any>;
    expect((await call({ source: "startup" })).hookSpecificOutput.additionalContext).toMatch(/\n\n## Handoff\nUntil now you ran on Claude Code/);
    // The other agents ask for a new session's briefing with no source.
    expect((await call({})).hookSpecificOutput.additionalContext).toContain("## Handoff");
    expect((await call({ source: "resume" })).hookSpecificOutput.additionalContext).not.toContain("## Handoff");
    expect((await service(tmp("w-")).start()).hookSpecificOutput.additionalContext).not.toContain("## Handoff");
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
    expect(await m.pre("npm test")).toBeNull(); // not a push: GitHub is not asked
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
    expect(await asked.pre("npm test 2>&1 && git checkout -b followup2 && git push -u origin followup2")).toBeNull();
    expect(asked.asked).toEqual(["acme/demo followup2"]);
    expect((await guard(merged).pre("npm test 2>&1 && git push")).hookSpecificOutput.permissionDecision).toBe("deny"); // still blocked
    expect((await guard(merged).pre("git switch -c x && git push origin HEAD:feat")).hookSpecificOutput.permissionDecision).toBe("deny");
    // A nested shell's `cd` stays in it: the push runs in this repo. A branch it may have switched still counts.
    expect((await guard(merged).pre("bash -c 'cd /tmp && git status' && git push origin HEAD")).hookSpecificOutput.permissionDecision).toBe("deny");
    expect(await guard(merged).pre("bash -c 'cd /tmp && git switch -c y' && git push origin HEAD")).toBeNull();

    const unknown = await guard(null).pre("git push origin HEAD:feat");
    expect(unknown.hookSpecificOutput.permissionDecision).toBeUndefined();
    expect(unknown.hookSpecificOutput.additionalContext).toContain("could not check GitHub");
  });
});

describe("live-test gate", () => {
  const web = [{ name: "web", port: 5173, preview: true, state: "stopped" }];
  /** A checkout, its record and the gate, the record's starting trees taken as at the start of a session. */
  async function gated(
    o: { judge?: (p: string) => Promise<string | null>; file?: string; prStatus?: HookDeps["prStatus"]; previews?: string[]; setup?: (c: ReturnType<typeof checkout>) => void } = {},
  ) {
    const c = checkout();
    c.git("checkout", "-q", "-b", "dork/x");
    o.setup?.(c);
    const prompts: string[] = [];
    const judge = o.judge ?? (async () => '{"tier": "local", "what": "Start web and add an item on /cart."}');
    const file = o.file ?? join(tmp("live-"), "live.json");
    const live = new LiveChecks({ workDir: c.work, env: process.env, runAs: null, file, judge: (p) => (prompts.push(p), judge(p)), log: () => {} });
    await live.start();
    const h = service(c.work, { live, services: () => web, previews: () => o.previews ?? [], ...(o.prStatus ? { prStatus: o.prStatus } : {}) });
    const pre = async (command: string) =>
      ((await h.svc.methods["hook.preToolUse"]!({ tool_name: "Bash", tool_input: { command }, cwd: c.dir })) as any)?.hookSpecificOutput?.permissionDecisionReason ?? null;
    return { c, live, h, prompts, file, pre };
  }
  const verifyPart = (r: any) => (r?.reason ?? "").split("\n\n")[0] as string;

  it("sends a change that never ran back once, judged on its diff alone; a recorded request against those exact trees lets it stop", async () => {
    const g = await gated();
    // Written by a script, not an edit tool: the gate reads git, so it makes no difference.
    writeFileSync(join(g.c.dir, "cart.ts"), "export const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);\n");
    const r = await g.h.stop({ last_assistant_message: "Fixed, tests pass." });
    expect(r.decision).toBe("block");
    expect(verifyPart(r)).toMatch(/^Before you stop: this change has not run\. Test it against the real running software \(acme\/demo\)\. Start web and add an item on \/cart\./);
    expect(r.reason).toContain("`web` (port 5173, opens as a preview)");
    expect(g.prompts).toHaveLength(1);
    expect(g.prompts[0]).toContain("cart.ts");
    expect(g.prompts[0]).toContain("+export const total");
    expect(g.prompts[0]).not.toContain("tests pass"); // never what the agent said

    // The same trees are not sent back twice, nor judged twice; the continuation is never blocked.
    expect(verifyPart(await g.h.stop({ session_id: "s2" }))).not.toContain("has not run");
    expect(await g.h.stop({ stop_hook_active: true })).toBeNull();
    expect(g.prompts).toHaveLength(1);

    // A health check is not a test; a request is. Then a new edit needs a new run, judged on the diff since the tree that last passed.
    await g.live.exercised({ path: "/healthz" });
    writeFileSync(join(g.c.dir, "cart.ts"), "export const total = 0;\n");
    expect(verifyPart(await g.h.stop({ session_id: "s3" }))).toContain("has not run");
    await g.live.exercised({ path: "/cart" });
    expect(verifyPart(await g.h.stop({ session_id: "s4" }))).not.toContain("has not run");
    writeFileSync(join(g.c.dir, "cart.ts"), "export const total = 1;\n");
    expect(verifyPart(await g.h.stop({ session_id: "s5" }))).toContain("has not run");
    expect(g.prompts.at(-1)).toContain("-export const total = 0;");
    expect(g.prompts.at(-1)).not.toContain("reduce");

    // The record outlives the bridge: a restart knows those trees ran.
    await g.live.exercised({ path: "/cart" });
    const again = new LiveChecks({ workDir: g.c.work, env: process.env, runAs: null, file: g.file, judge: async () => null, log: () => {} });
    expect(await again.check(await treeState({ workDir: g.c.work, env: process.env, runAs: null }), { prodLike: false })).toEqual({ ok: true });
  });

  it("lets a change that needs nothing stop, needs local when the judge has no answer, and says when there is no production-like environment", async () => {
    const none = await gated({ judge: async () => '{"tier": "none", "what": ""}' });
    writeFileSync(join(none.c.dir, "README.md"), "# Demo\n");
    expect(verifyPart(await none.h.stop())).not.toContain("has not run");

    const silent = await gated({ judge: async () => "I am not sure." });
    writeFileSync(join(silent.c.dir, "api.ts"), "export {};\n");
    expect(verifyPart(await silent.h.stop())).toContain("has not run");

    const prod = await gated({ judge: async () => '{"tier": "prod_like", "what": "Run the migration and GET /items."}' });
    writeFileSync(join(prod.c.dir, "001_items.sql"), "alter table items add column price int;\n");
    const r = await prod.h.stop();
    expect(r.reason).toContain("none is set up for this worker, so the local test is the strongest one here");
    await prod.live.exercised({ path: "/items" });
    expect(verifyPart(await prod.h.stop({ session_id: "s2" }))).not.toContain("has not run");
  });

  it("sends the agent back once after a verification that ended blocked or failed, until a later run passes", async () => {
    const g = await gated({ prStatus: async () => null });
    // Nothing changed and nothing is open: it stops.
    expect(await g.h.stop()).toBeNull();

    g.live.candidateEnded({ id: "run-1", outcome: "blocked", reason: "No S2 streams in the candidate.", repo: g.c.dir });
    const r = await g.h.stop({ session_id: "s2" });
    expect(r.decision).toBe("block");
    expect(r.reason).toMatch(/^Before you stop: your last verification was blocked, and the chat shows that card as this change's result\. It said: No S2 streams in the candidate\./);
    expect(r.reason).toContain("verification_start's `env`");
    // Once per run: the next stop goes through, and so does a bridge restarted from the record.
    expect(await g.h.stop({ session_id: "s3" })).toBeNull();
    const again = new LiveChecks({ workDir: g.c.work, env: process.env, runAs: null, file: g.file, judge: async () => null, log: () => {} });
    expect(again.unresolvedRun()).toBeNull();

    // A new run that fails is asked about at the PR gate of its repository, and not at another's.
    g.live.candidateEnded({ id: "run-2", outcome: "failed", reason: "GET /cart answered 500.", repo: g.c.dir });
    expect(g.live.unresolvedRun("/elsewhere")).toBeNull();
    expect(await g.pre("gh pr create --fill")).toMatch(/^Before you open this PR: your last verification failed/);
    expect(await g.pre("gh pr create --fill")).toBeNull();

    // A pass closes it.
    g.live.candidateEnded({ id: "run-3", outcome: "blocked", reason: "x" });
    g.live.candidateEnded({ id: "run-4", outcome: "passed" });
    expect(await g.h.stop({ session_id: "s4" })).toBeNull();
  });

  it("holds a PR, and a push to an open PR, whose tree never ran: once per state, after the fact for agents without a pre-run hook", async () => {
    const g = await gated({ prStatus: async () => ({ state: "open" as const }) });
    expect(await g.pre("gh pr create --fill")).toBeNull(); // nothing changed
    g.c.commit("a.ts");
    expect(await g.pre("pnpm test")).toBeNull();
    expect(await g.pre("gh pr create --fill")).toMatch(/^Before you open this PR: this change has not run\./);
    expect(await g.pre("gh pr create --fill")).toBeNull(); // once: the PR's own check still sees it
    await g.live.exercised({ path: "/" });
    expect(await g.pre("gh stack submit --auto")).toBeNull();

    g.c.commit("b.ts");
    expect(await g.pre("git push origin dork/x")).toMatch(/^Before you push to this open PR: this change has not run\./);
    expect(await g.pre("git push origin dork/x")).toBeNull();
    await g.live.exercised({ path: "/" });
    g.c.commit("c.ts");
    expect(await g.h.svc.afterShell("git push origin dork/x", g.c.dir)).toMatch(/^Dorks: your push moved an open PR to a change that has not run\./);
  });

  it("judges a branch started from a newer main on its own diff, not on the commits main gained", async () => {
    const g = await gated({ prStatus: async () => null });
    g.c.commit("a.txt");
    await g.live.exercised({ path: "/" });
    expect(await g.pre("gh pr create --fill")).toBeNull(); // a.txt ran: it passes on the session's starting main

    // The PR merges, and another PR adds a migration to main.
    const other = tmp("other-");
    g.c.remote.sh(other, "clone", "-q", g.c.remote.bare, ".");
    for (const f of ["a.txt", "0049_accounts.sql"]) {
      writeFileSync(join(other, f), `${f}\n`);
      g.c.remote.sh(other, "add", ".");
      g.c.remote.sh(other, "commit", "-q", "-m", f);
    }
    g.c.remote.sh(other, "push", "-q", "origin", "main");

    g.c.git("fetch", "-q");
    g.c.git("switch", "-q", "-c", "dork/y", "origin/main");
    expect(await g.pre("gh pr create --fill")).toBeNull(); // nothing of its own yet
    g.c.commit("composer.ts");
    expect(await g.pre("gh pr create --fill")).toMatch(/^Before you open this PR: this change has not run./);
    expect(g.prompts.at(-1)).toContain("composer.ts");
    expect(g.prompts.at(-1)).not.toContain("0049_accounts.sql");
  });

  it("judges a new branch from main beside one that passed on its own diff, not as reverting the other branch", async () => {
    const g = await gated({ prStatus: async () => null });
    g.c.commit("link-cards.ts");
    await g.live.exercised({ path: "/" });
    expect(await g.pre("gh pr create --fill")).toBeNull(); // link-cards.ts ran: it passes

    // Main has not moved: the new branch shares the same base, but not the other branch's commits.
    g.c.git("switch", "-q", "-c", "dork/flaky", "origin/main");
    expect(await g.pre("gh pr create --fill")).toBeNull(); // nothing of its own yet
    g.c.commit("local.ts");
    expect(await g.pre("gh pr create --fill")).toMatch(/^Before you open this PR: this change has not run./);
    expect(g.prompts.at(-1)).toContain("local.ts");
    expect(g.prompts.at(-1)).not.toContain("link-cards.ts");

    // A restarted bridge reads the same from the record.
    const again = new LiveChecks({ workDir: g.c.work, env: process.env, runAs: null, file: g.file, judge: async (p) => (g.prompts.push(p), null), log: () => {} });
    await again.start();
    await again.check(await treeState({ workDir: g.c.work, env: process.env, runAs: null }), { prodLike: false });
    expect(g.prompts.at(-1)).not.toContain("link-cards.ts");
  });

  it("holds a visual change until a screenshot of those exact trees was shared, and an answer about it until it shows one", async () => {
    const g = await gated({ judge: async () => '{"tier": "local", "visual": true, "what": "Open /cart and check the total."}' });
    await g.h.svc.turnBoundary();
    writeFileSync(join(g.c.dir, "Cart.tsx"), "export const Cart = () => <p>Total</p>;\n");
    // A request alone does not pass a visual change: it needs a screenshot.
    await g.live.exercised({ path: "/cart" });
    const r = await g.h.stop({ last_assistant_message: "Done, the cart shows the total." });
    expect(verifyPart(r)).toMatch(/^Before you stop: this change alters what the user sees and no screenshot shows it\. Show it \(acme\/demo\)\./);
    expect(r.reason).toContain("`screenshot_share`");
    expect(r.reason).not.toContain("Start what it needs");

    // Shown: the gate passes, but an answer about the turn still has to carry a screenshot taken since its last change.
    await g.live.shown();
    noteShared("cart-old", Date.now() - 60_000);
    const unshown = await g.h.stop({ session_id: "s2", last_assistant_message: "Done, see the cart." });
    expect(unshown.reason).toContain("This turn changed what the user sees, and your answer shows no screenshot of it");
    expect(unshown.reason).not.toContain("has not run");
    noteShared("cart-new", Date.now() + 1_000);
    const shown = await g.h.stop({ session_id: "s3", last_assistant_message: "Done.\n\n![Cart](dorks-image:cart-new)" });
    expect(shown?.reason ?? "").not.toMatch(/screenshot|has not run/);

    // A new edit is a new tree: neither the old request nor the old screenshot covers it.
    writeFileSync(join(g.c.dir, "Cart.tsx"), "export const Cart = () => <p>Sum</p>;\n");
    expect(verifyPart(await g.h.stop({ session_id: "s4" }))).toMatch(/^Before you stop: this change has not run, and it changes what the user sees\./);
  });

  it("never asks for a screenshot of a screen that only renders in a native app with no web target, and tells the judge which files those are", async () => {
    const iosApp = (c: ReturnType<typeof checkout>) => {
      mkdirSync(join(c.dir, "apps/mobile/src/app"), { recursive: true });
      writeFileSync(join(c.dir, "apps/mobile/package.json"), JSON.stringify({ dependencies: { expo: "^55.0.0", "@expo/ui": "^1.0.0", "react-native": "0.83.0" } }));
      c.git("add", ".");
      c.git("commit", "-q", "-m", "mobile app");
    };
    const g = await gated({ judge: async () => '{"tier": "local", "visual": true, "what": "Start the mobile app\'s web preview and screenshot Settings."}', setup: iosApp });
    await g.h.svc.turnBoundary();
    writeFileSync(join(g.c.dir, "apps/mobile/src/app/settings.tsx"), "export const Settings = () => null;\n");
    writeFileSync(join(g.c.dir, "apps/mobile/src/Toggle.swift"), "struct Toggle {}\n");
    g.c.git("add", ".");
    g.c.git("commit", "-q", "-m", "settings");
    await g.live.exercised({ path: "/api/messages" });
    const pr = await g.pre("gh pr create --fill");
    expect(pr ?? "").not.toMatch(/screenshot|web preview/);
    expect(g.prompts[0]).toMatch(/<native-only>\napps\/mobile\/src\/Toggle\.swift\napps\/mobile\/src\/app\/settings\.tsx\n<\/native-only>/);
    expect(g.prompts[0]).toContain("no iOS or Android simulator");
    expect(g.live.isVisual(await treeState({ workDir: g.c.work, env: process.env, runAs: null }))).toBe(false);
    expect((await g.h.stop({ last_assistant_message: "Done; the Settings screen is iOS-only, so it is not shown." }))?.reason ?? "").not.toMatch(/screenshot|has not run/);

    // Not run yet: the run is still asked for, without the impossible screenshot, and with what to do instead.
    writeFileSync(join(g.c.dir, "apps/mobile/src/app/settings.tsx"), "export const Settings = () => 1;\n");
    const r = await g.h.stop({ session_id: "s2" });
    expect(verifyPart(r)).toMatch(/^Before you stop: this change has not run\. .*renders only in a native app/);
    expect(r.reason).not.toContain("Screenshot the changed page");

    // A change that also touches a web page is still the judge's call: it keeps its screenshot.
    writeFileSync(join(g.c.dir, "Cart.tsx"), "export const Cart = () => <p>Total</p>;\n");
    expect(verifyPart(await g.h.stop({ session_id: "s3" }))).toContain("changes what the user sees");
  });

  it("tells a native-only file from one a browser can render", () => {
    const pkgs: Record<string, ReturnType<ReadManifest>> = {
      "apps/mobile/package.json": { dependencies: { expo: "^55.0.0" } },
      "apps/universal/package.json": { dependencies: { expo: "^55.0.0", "react-native-web": "^0.21.0" } },
      "apps/web/package.json": { dependencies: { react: "^19.0.0" } },
    };
    const read: ReadManifest = (p) => pkgs[p] ?? null;
    for (const f of [
      "apps/mobile/src/app/settings.tsx",
      "ios/App/AppDelegate.swift",
      "Sources/View.swift",
      "android/app/src/Main.kt",
      "apps/universal/src/Row.ios.tsx",
      "App/Base.lproj/Main.storyboard",
    ])
      expect(nativeOnly(f, read), f).toBe(true);
    for (const f of ["apps/universal/src/Row.tsx", "apps/web/src/Cart.tsx", "src/page.tsx", "apps/mobile/app.json", "apps/mobile/assets/icon.png"]) expect(nativeOnly(f, read), f).toBe(false);
  });

  it("sends a visual answer back until it links a running preview the session opened", async () => {
    const preview = "https://sim-3000.example/";
    const g = await gated({ judge: async () => '{"tier": "local", "visual": true, "what": "Open /cart."}', previews: [preview] });
    await g.h.svc.turnBoundary();
    writeFileSync(join(g.c.dir, "Cart.tsx"), "export const Cart = () => <p>Total</p>;\n");
    await g.live.exercised({ path: "/cart" });
    await g.live.shown();
    noteShared("cart-shot", Date.now() + 1_000);
    const unlinked = await g.h.stop({ last_assistant_message: "Done.\n\n![Cart](dorks-image:cart-shot)" });
    expect(unlinked.reason).toContain("your answer does not link its running preview");
    expect(unlinked.reason).toContain(preview);
    // Without a screenshot the one reason asks for both.
    expect((await g.h.stop({ session_id: "s2", last_assistant_message: "Done." })).reason).toMatch(/no screenshot of it.*https:\/\/sim-3000\.example/s);
    // A change that has not run is sent back to run it, and the missing link goes along in the same block.
    writeFileSync(join(g.c.dir, "Cart.tsx"), "export const Cart = () => <p>Sum</p>;\n");
    noteShared("cart-shot", Date.now() + 1_000);
    const both = await g.h.stop({ session_id: "s4", last_assistant_message: "Done.\n\n![Cart](dorks-image:cart-shot)" });
    expect(both.reason).toMatch(/has not run[^]*does not link its running preview/);
    await g.live.exercised({ path: "/cart" });
    await g.live.shown();
    // The link as an answer writes it, without the trailing slash, lets it stop.
    const linked = await g.h.stop({ session_id: "s3", last_assistant_message: "Done: [preview](https://sim-3000.example/cart)\n\n![Cart](dorks-image:cart-shot)" });
    expect(linked?.reason ?? "").not.toMatch(/preview|screenshot/);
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
});
