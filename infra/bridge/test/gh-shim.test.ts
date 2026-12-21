import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import { execFileSync, spawn } from "node:child_process";
import { HookService } from "../src/hooks";
import { shouldCapture } from "../src/gh-shim";
import { LiveChecks } from "../src/verify";
import { GithubToken } from "../src/credentials";
import { RpcError, RpcServer } from "../src/rpc";
import { builtCli, closeBridges, FAKE_GH, fakeBridge, runAs, tmp } from "./helpers";

const TOKEN = "ghs_fakeInstallationToken";
const PR = "https://github.com/acme/demo/pull/12";
let cli: string;
beforeAll(() => {
  cli = builtCli();
});
afterEach(closeBridges);

it("keeps the configured GitHub credential when an older refresh is still finishing", async () => {
  let resolveOld!: (token: string) => void;
  const old = new Promise<string>((resolve) => (resolveOld = resolve));
  const github = new GithubToken(["github.com"], () => old);
  github.set("ghs_first");
  github.reject();
  const pending = github.get();
  github.set("ghu_new");
  resolveOld("ghs_old");
  expect(await pending).toBe("ghu_new");
  expect(await github.get()).toBe("ghu_new");
});

/** A directory holding the "real gh" (a script that reports how it was called) under the name `gh`. */
function realGhDir() {
  const dir = tmp("real-gh-");
  symlinkSync(FAKE_GH, join(dir, "gh"));
  return dir;
}

/** An XDG data home whose gh extensions include gh stack (as in a sandbox), so the shim has nothing to install. */
function ghData() {
  const dir = tmp("data-");
  mkdirSync(join(dir, "gh", "extensions", "gh-stack"), { recursive: true });
  return dir;
}

async function gh(args: string[], env: NodeJS.ProcessEnv, opts: { path?: string[]; input?: string; cwd?: string } = {}) {
  const report = join(tmp("report-"), "gh.json");
  const r = await runAs(cli, "gh", args, { XDG_DATA_HOME: ghData(), FAKE_GH_REPORT: report, ...env }, opts.path ?? [realGhDir()], opts.input, opts.cwd);
  let seen: { argv: string[]; token: string | null; hasSocket: boolean } | null = null;
  try {
    seen = JSON.parse(readFileSync(report, "utf8"));
  } catch {
    /* the real gh never ran */
  }
  return { ...r, seen };
}

describe("gh shim", () => {
  it("runs the real gh with the bridge's token in GH_TOKEN only: argv, stdout, stderr and exit code are untouched", async () => {
    const b = await fakeBridge();
    const r = await gh(["issue", "list", "-R", "acme/demo", "--json", "number"], { ...b.env, FAKE_GH_STDOUT: "out\nline2\n", FAKE_GH_STDERR: "warn\n", FAKE_GH_EXIT: "4" });
    expect(r.seen).toEqual({ argv: ["issue", "list", "-R", "acme/demo", "--json", "number"], token: TOKEN, hasSocket: true });
    expect(r).toMatchObject({ code: 4, stdout: "out\nline2\n", stderr: "warn\n" });
    expect(b.calls).toEqual([{ method: "token", params: { host: "github.com" } }]);
    expect(JSON.stringify(r.seen!.argv)).not.toContain(TOKEN);
  });

  it("hands stdin to gh as is", async () => {
    const b = await fakeBridge();
    const r = await gh(["issue", "create", "--body-file", "-"], { ...b.env, FAKE_GH_ECHO_STDIN: "1" }, { input: "body from the agent\n" });
    expect(r).toMatchObject({ code: 0, stdout: "stdin:body from the agent\n" });
  });

  it("replaces a stale GH_TOKEN from the environment with the current one", async () => {
    const b = await fakeBridge();
    const r = await gh(["auth", "status"], { ...b.env, GH_TOKEN: "ghs_expiredOldToken" });
    expect(r.seen!.token).toBe(TOKEN);
  });

  it("subscribes to the PR that `gh pr create` printed, as source auto, without altering its output", async () => {
    const b = await fakeBridge();
    const r = await gh(["pr", "create", "--fill"], { ...b.env, FAKE_GH_STDOUT: `${PR}\n`, FAKE_GH_STDERR: "Creating pull request for dork/x into main in acme/demo\n" });
    expect(r).toMatchObject({ code: 0, stdout: `${PR}\n`, stderr: "Creating pull request for dork/x into main in acme/demo\n" });
    expect(b.calls.map((c) => c.method)).toEqual(["token", "pr.sub"]); // this bridge has no hook.prGate: the gate fails open
    expect(b.calls[1]!.params).toEqual({ repo: "acme/demo", number: 12, source: "auto" });
  });

  it("captures non-interactive PR creation even on a TTY, while keeping interactive prompts inherited", () => {
    const prCreate = { args: ["pr", "create"], stderrToo: false };
    const stackSubmit = { args: ["stack", "submit"], stderrToo: true };
    const stackLink = { args: ["stack", "link"], stderrToo: true };
    expect(shouldCapture(prCreate, ["pr", "create", "--title", "Fix", "--body", "Details"], {}, true)).toBe(true);
    expect(shouldCapture(prCreate, ["pr", "create", "-t", "Fix", "-F", "-"], {}, true)).toBe(true);
    expect(shouldCapture(prCreate, ["pr", "create", "--fill"], {}, true)).toBe(true);
    expect(shouldCapture(prCreate, ["pr", "create"], { GH_PROMPT_DISABLED: "1" }, true)).toBe(true);
    expect(shouldCapture(prCreate, ["pr", "create"], {}, true)).toBe(false);
    expect(shouldCapture(prCreate, ["pr", "create", "--title", "Fix"], {}, true)).toBe(false);
    expect(shouldCapture(stackSubmit, ["stack", "submit", "--auto", "--open"], {}, true)).toBe(true);
    expect(shouldCapture(stackSubmit, ["stack", "submit"], {}, true)).toBe(false);
    expect(shouldCapture(stackLink, ["stack", "link", "a", "b"], {}, true)).toBe(true);
  });

  it("subscribes when `gh pr create` runs inside a PTY (isatty(1) is true)", async () => {
    const b = await fakeBridge();
    const bin = tmp("pty-bin-");
    symlinkSync(cli, join(bin, "gh"));
    const ptyRun = await new Promise<{ status: number | null; stdout: string }>((resolve, reject) => {
      const child = spawn(
        "python3",
        [
          "-c",
          "import os, pty, sys; pid, fd = pty.fork()\nif pid == 0: os.execvp(sys.argv[1], sys.argv[1:])\nout = b''\nwhile True:\n try:\n  chunk = os.read(fd, 4096)\n  if not chunk: break\n  out += chunk\n except OSError: break\n_, st = os.waitpid(pid, 0)\nsys.stdout.buffer.write(out)\nsys.exit(os.waitstatus_to_exitcode(st))",
          join(bin, "gh"),
          "pr",
          "create",
          "--title",
          "Test",
          "--body",
          "Body",
        ],
        {
          env: { ...process.env, ...b.env, PATH: `${bin}:${realGhDir()}:${process.env.PATH ?? ""}`, XDG_DATA_HOME: ghData(), FAKE_GH_STDOUT: `${PR}\n` },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stdout = "";
      child.stdout.on("data", (d: Buffer) => (stdout += d.toString("utf8")));
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout }));
    });
    expect(ptyRun.status).toBe(0);
    expect(ptyRun.stdout).toContain(PR);
    expect(b.calls.filter((c) => c.method === "pr.sub").map((c) => c.params)).toEqual([{ repo: "acme/demo", number: 12, source: "auto" }]);
  });

  it("asks the PR gate before a command that creates PRs, and does not run gh when it holds the PR back", async () => {
    const asked: unknown[] = [];
    const b = await fakeBridge({ "hook.prGate": (p) => (asked.push(p), { reason: "Before you open this PR: run verification_run." }) });
    const r = await gh(["pr", "create", "--fill"], { ...b.env, FAKE_GH_STDOUT: `${PR}\n` });
    expect(r.seen).toBeNull(); // the real gh never ran
    expect(r).toMatchObject({ code: 1, stdout: "", stderr: "dorks: not opened yet.\nBefore you open this PR: run verification_run.\n" });
    expect(asked).toHaveLength(1);
    expect(b.calls.map((c) => c.method)).toEqual(["token"]); // no subscription: nothing was created

    const open = await fakeBridge({ "hook.prGate": () => ({ reason: null }) });
    expect((await gh(["pr", "create", "--fill"], { ...open.env, FAKE_GH_STDOUT: `${PR}\n` })).code).toBe(0);
    const otherAsked: unknown[] = [];
    const other = await fakeBridge({ "hook.prGate": (p) => (otherAsked.push(p), { reason: "held" }) });
    expect((await gh(["issue", "list"], other.env)).code).toBe(0);
    expect(otherAsked).toEqual([]); // not a command that creates PRs: never asked
  });

  it("opens a PR ready for review, not as a draft, unless the owner allows drafts", async () => {
    const b = await fakeBridge();
    const r = await gh(["pr", "create", "--draft", "--fill"], { ...b.env, FAKE_GH_STDOUT: `${PR}\n` });
    expect(r.seen!.argv).toEqual(["pr", "create", "--fill"]);
    expect(r.stderr).toContain("not as a draft");
    const allowed = await gh(["pr", "create", "-d", "--fill"], { ...b.env, DORKS_DRAFT_PRS: "1", FAKE_GH_STDOUT: `${PR}\n` });
    expect(allowed.seen!.argv).toEqual(["pr", "create", "-d", "--fill"]);
  });

  it("opens a stack's PRs ready for review (gh stack submit and link open drafts without --open), unless drafts are allowed", async () => {
    const b = await fakeBridge();
    expect((await gh(["stack", "submit", "--auto"], b.env)).seen!.argv).toEqual(["stack", "submit", "--auto", "--open"]);
    expect((await gh(["stack", "link", "a", "b"], b.env)).seen!.argv).toEqual(["stack", "link", "a", "b", "--open"]);
    expect((await gh(["stack", "link", "--open", "a", "b"], b.env)).seen!.argv).toEqual(["stack", "link", "--open", "a", "b"]);
    expect((await gh(["stack", "submit", "--auto"], { ...b.env, DORKS_DRAFT_PRS: "1" })).seen!.argv).toEqual(["stack", "submit", "--auto"]);
  });

  it("hands the PR gate the command's words, so it can tell a hand-made chain from a stack", async () => {
    const asked: unknown[] = [];
    const b = await fakeBridge({ "hook.prGate": (p) => (asked.push(p), { reason: "Dorks: not opened. `--base feature-a` is PR #5's branch" }) });
    const r = await gh(["pr", "create", "--base", "feature-a"], b.env);
    expect(asked).toEqual([{ cwd: expect.any(String), argv: ["pr", "create", "--base", "feature-a"] }]);
    expect(r.stderr).toBe("Dorks: not opened. `--base feature-a` is PR #5's branch\n"); // its own words, no second header
    expect(r.seen).toBeNull();
  });

  it("installs the pinned gh stack extension before the first `gh stack` on a machine without it", async () => {
    const b = await fakeBridge();
    const empty = tmp("data-");
    const r = await gh(["stack", "view"], { ...b.env, XDG_DATA_HOME: empty });
    expect(r.stderr).toContain("dorks: installing the gh stack extension (github/gh-stack v0.2.0)");
    expect(r.seen!.argv).toEqual(["stack", "view"]); // then runs the command itself
    const has = await gh(["stack", "view"], b.env);
    expect(has.stderr).not.toContain("installing");
    expect((await gh(["pr", "list"], { ...b.env, XDG_DATA_HOME: empty })).stderr).not.toContain("installing");
  });

  it("subscribes to every PR a `gh stack submit` reports, whichever stream they are on", async () => {
    const b = await fakeBridge();
    const r = await gh(["stack", "submit", "--auto"], {
      ...b.env,
      FAKE_GH_STDOUT: "Created https://github.com/acme/demo/pull/21\n",
      FAKE_GH_STDERR: "Created https://github.com/acme/demo/pull/22\nUpdated https://github.com/acme/demo/pull/21\n",
    });
    expect(r.code).toBe(0);
    expect(b.calls.filter((c) => c.method === "pr.sub").map((c) => c.params)).toEqual([
      { repo: "acme/demo", number: 21, source: "auto" },
      { repo: "acme/demo", number: 22, source: "auto" },
    ]);
  });

  it("does not subscribe when the command failed, was only asked for help, or is not one that creates PRs", async () => {
    const b = await fakeBridge();
    expect((await gh(["pr", "create"], { ...b.env, FAKE_GH_STDOUT: `${PR}\n`, FAKE_GH_EXIT: "1" })).code).toBe(1);
    await gh(["pr", "create", "--help"], { ...b.env, FAKE_GH_STDOUT: `see ${PR}\n` });
    await gh(["pr", "view", "12"], { ...b.env, FAKE_GH_STDOUT: `${PR}\n` });
    await gh(["pr", "list"], { ...b.env, FAKE_GH_STDOUT: `${PR}\n` });
    await gh(["stack", "view"], { ...b.env, FAKE_GH_STDERR: `${PR}\n` });
    await gh(["pr", "create"], { ...b.env, FAKE_GH_STDOUT: "no url printed\n" });
    expect(b.calls.filter((c) => c.method === "pr.sub")).toEqual([]);
  });

  it("a failing subscription costs one stderr line and never changes gh's result", async () => {
    const b = await fakeBridge({
      "pr.sub": () => {
        throw new RpcError("failed", "the backend refused the request (forbidden)");
      },
    });
    const r = await gh(["stack", "submit"], { ...b.env, FAKE_GH_STDERR: "https://github.com/acme/demo/pull/21\nhttps://github.com/acme/demo/pull/22\n" });
    expect(r.code).toBe(0);
    expect(r.stderr.split("\n").filter((l) => l.startsWith("dorks:"))).toEqual([
      "dorks: could not subscribe to acme/demo#21, acme/demo#22 (the backend refused the request (forbidden)); run `dorks pr sub` to retry",
    ]);
  });

  it("with the bridge unreachable, gh still runs (without a token) and says so once", async () => {
    const env = { DORKS_SOCK: join(tmp("gone-"), "cred.sock"), FAKE_GH_STDOUT: `${PR}\n` };
    const r = await gh(["pr", "create"], env);
    expect(r.seen!.token).toBeNull();
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(`${PR}\n`);
    expect(r.stderr.split("\n").filter((l) => l.startsWith("dorks:"))).toEqual([
      "dorks: no GitHub token for gh (cannot reach the dorks bridge in this box); running it without",
      "dorks: could not subscribe to acme/demo#12 (cannot reach the dorks bridge in this box); run `dorks pr sub` to retry",
    ]);
  });

  it("outside a dork box (no DORKS_SOCK) it is a silent pass-through", async () => {
    const r = await gh(["pr", "create"], { FAKE_GH_STDOUT: `${PR}\n`, FAKE_GH_EXIT: "2" });
    expect(r).toMatchObject({ code: 2, stdout: `${PR}\n`, stderr: "" });
    expect(r.seen).toMatchObject({ token: null, hasSocket: false });
  });

  it("finds the real gh through DORKS_REAL_GH, else by skipping itself on PATH", async () => {
    const b = await fakeBridge();
    const viaEnv = await gh(["--version"], { ...b.env, DORKS_REAL_GH: FAKE_GH }, { path: [] });
    expect(viaEnv.seen).toMatchObject({ argv: ["--version"], token: TOKEN });
    // two shims ahead of the real one on PATH: both are skipped
    const other = tmp("bin2-");
    symlinkSync(cli, join(other, "gh"));
    const viaPath = await gh(["--version"], b.env, { path: [other, realGhDir()] });
    expect(viaPath.seen).toMatchObject({ argv: ["--version"], token: TOKEN });
  });

  it("says so, with exit 127, when there is no real gh", async () => {
    const b = await fakeBridge();
    const r = await runAs(cli, "gh", ["--version"], b.env);
    expect(r.code).toBe(127);
    expect(r.stderr).toMatch(/^gh: the real gh is not installed/);
  });
});

describe("gh shim and the PR gate, end to end", () => {
  it("a Codex-style gh pr create meets the bridge's gate: a change that never ran is held once, then opens", async () => {
    const repo = tmp("gate-repo-");
    const git = (...a: string[]) =>
      execFileSync("git", a, { cwd: repo, stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "start");
    const ctx = { workDir: repo, env: process.env, runAs: null };
    const live = new LiveChecks({ ...ctx, file: join(tmp("gate-live-"), "live.json"), judge: async () => '{"tier": "local", "what": ""}', log: () => {} });
    await live.start();
    writeFileSync(join(repo, "app.ts"), "export const x = 1;\n");
    git("add", ".");
    git("commit", "-q", "-m", "change");
    const hooks = new HookService({
      workDir: repo,
      stateDir: tmp("gate-state-"),
      env: process.env,
      runAs: null,
      prs: { list: async () => [], subscribe: async () => ({}) as never, unsubscribe: async () => ({}) as never },
      prStatus: async () => null,
      live,
      log: () => {},
    });
    const server = new RpcServer(join(tmp("gate-bridge-"), "cred.sock"), { token: () => ({ token: TOKEN }), "pr.sub": () => null, ...hooks.methods });
    await server.start();
    try {
      const env = { DORKS_SOCK: server.sockPath, FAKE_GH_STDOUT: `${PR}\n` };
      const held = await gh(["pr", "create", "--fill"], env, { cwd: repo });
      expect(held.code).toBe(1);
      expect(held.seen).toBeNull();
      expect(held.stderr).toContain("Before you open this PR: this change has not run.");
      const opened = await gh(["pr", "create", "--fill"], env, { cwd: repo });
      expect(opened).toMatchObject({ code: 0, stdout: `${PR}\n` });
    } finally {
      server.close();
    }
  });
});
