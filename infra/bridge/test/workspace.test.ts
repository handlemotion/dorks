import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { Workspace } from "../src/workspace";

// The Files tab reads and writes the box's checkouts as the bridge (root in a real box): the path checks are the only fence.
describe("Workspace", () => {
  const setup = () => {
    const work = mkdtempSync(join(tmpdir(), "ws-"));
    const env = { ...process.env, HOME: work, GIT_CONFIG_NOSYSTEM: "1" };
    const repo = (rel: string, origin?: string) => {
      const dir = join(work, rel);
      mkdirSync(join(dir, "src"), { recursive: true });
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, env });
      if (origin) execFileSync("git", ["remote", "add", "origin", origin], { cwd: dir, env });
      writeFileSync(join(dir, "src/app.ts"), "export const a = 1\n");
      execFileSync("git", ["add", "."], { cwd: dir, env });
      execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init"], { cwd: dir, env });
      return dir;
    };
    const primary = repo("acme/web", "https://github.com/acme/web.git");
    repo("other", "git@github.com:someone/other.git");
    writeFileSync(join(work, "secret.txt"), "outside\n");
    const ws = new Workspace({ workDir: work, primary: () => primary, baseEnv: env, runAs: null });
    return { work, primary, ws };
  };

  it("finds every checkout, the session's own first, named after its GitHub remote", async () => {
    const { ws } = setup();
    expect(await ws.roots()).toEqual([
      { id: "acme/web", name: "acme/web", branch: "main", primary: true },
      { id: "other", name: "someone/other", branch: "main", primary: false },
    ]);
  });

  it("lists files with their git status, and reads and saves one only from the version it was edited from", async () => {
    const { primary, ws } = setup();
    writeFileSync(join(primary, "src/app.ts"), "export const a = 2\n");
    writeFileSync(join(primary, "notes.md"), "hi\n");
    const tree = await ws.tree("acme/web");
    expect(tree.paths).toEqual(expect.arrayContaining(["src/app.ts", "notes.md"]));
    expect(tree.status).toEqual(
      expect.arrayContaining([
        { path: "src/app.ts", status: "modified" },
        { path: "notes.md", status: "untracked" },
      ]),
    );

    const file = ws.read("acme/web", "src/app.ts");
    if (file.kind !== "text") throw new Error("expected text");
    expect(file.contents).toBe("export const a = 2\n");
    const saved = ws.write("acme/web", "src/app.ts", "export const a = 3\n", file.sha);
    expect(readFileSync(join(primary, "src/app.ts"), "utf8")).toBe("export const a = 3\n");
    expect(() => ws.write("acme/web", "src/app.ts", "stale", file.sha)).toThrow(expect.objectContaining({ code: "conflict" }));
    expect(ws.write("acme/web", "src/app.ts", "ok\n", saved.sha).sha).not.toBe(saved.sha);
  });

  it("never reads or writes outside a checkout or inside its .git, symlinks included", () => {
    const { work, primary, ws } = setup();
    symlinkSync(join(work, "secret.txt"), join(primary, "link.txt"));
    for (const path of ["../other/src/app.ts", "/etc/passwd", ".git/config", "src/../../secret.txt", "link.txt"]) {
      expect(() => ws.read("acme/web", path), path).toThrow(expect.objectContaining({ code: "invalid" }));
    }
    expect(() => ws.write("acme/web", "link.txt", "x", undefined)).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(() => ws.read("..", "secret.txt")).toThrow(expect.objectContaining({ code: "invalid" }));
    expect(() => ws.write("acme/web", "src/new.ts", "x", undefined)).toThrow(expect.objectContaining({ code: "not_found" }));
    expect(readFileSync(join(work, "secret.txt"), "utf8")).toBe("outside\n");
  });

  // A file the agent links in its answer (`fs.open`): the repository's, the work directory's or /tmp's, never a secret or the bridge's own.
  it("opens a linked file from the repository, the work directory or tmp, and nothing else", () => {
    const { work, primary } = setup();
    const state = join(work, "state");
    mkdirSync(state);
    writeFileSync(join(state, "journal"), "x");
    const ws = new Workspace({ workDir: work, primary: () => primary, baseEnv: process.env, runAs: null, hidden: [state] });
    writeFileSync(join(primary, "notes.md"), "# hi\n");
    writeFileSync(join(primary, ".env"), "TOKEN=x\n");
    writeFileSync(join(primary, ".env.example"), "TOKEN=\n");
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]);
    const shot = join(mkdtempSync(join(tmpdir(), "shot-")), "card.png");
    writeFileSync(shot, png);

    expect(ws.open("notes.md")).toEqual({ path: "notes.md", kind: "text", contents: "# hi\n", size: 5 });
    expect(ws.open(join(primary, "src/app.ts"))).toMatchObject({ path: "src/app.ts", kind: "text" });
    expect(ws.open(".env.example")).toMatchObject({ kind: "text" });
    expect(ws.open(join(work, "secret.txt"))).toMatchObject({ path: join(work, "secret.txt"), kind: "text" });
    expect(ws.open(shot)).toEqual({ path: shot, kind: "image", mime: "image/png", data: png.toString("base64"), size: png.length });
    expect(() => ws.open("missing.md")).toThrow(expect.objectContaining({ code: "not_found" }));
    for (const path of ["/etc/passwd", ".env", ".git/config", "../other/src/app.ts", join(state, "journal"), "src"]) {
      expect(() => ws.open(path), path).toThrow(expect.objectContaining({ code: "invalid" }));
    }
  });

  it("shows the branch's work since it left the default branch: commits, uncommitted edits, renames and new files", async () => {
    const { primary, ws } = setup();
    const env = { ...process.env, HOME: primary, GIT_CONFIG_NOSYSTEM: "1" };
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: primary, env });
    writeFileSync(join(primary, "src/old.ts"), "export const o = 1\nexport const p = 2\nexport const q = 3\n");
    git("add", ".");
    git("commit", "-qm", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    git("checkout", "-qb", "work");
    writeFileSync(join(primary, "src/app.ts"), "export const a = 2\n");
    git("commit", "-qam", "committed edit");
    git("mv", "src/old.ts", "src/new.ts");
    writeFileSync(join(primary, "src/app.ts"), "export const a = 3\nexport const b = 4\n");
    writeFileSync(join(primary, "src/fresh.ts"), "one\ntwo");
    const { root, files, truncated } = await ws.changes();
    expect({ root, truncated }).toEqual({ root: "acme/web", truncated: false });
    expect(files.map(({ path, additions, deletions }) => ({ path, additions, deletions }))).toEqual([
      { path: "src/app.ts", additions: 2, deletions: 1 },
      { path: "src/fresh.ts", additions: 2, deletions: 0 },
      { path: "src/new.ts", additions: 0, deletions: 0 },
    ]);
    expect(files[0].patch).toContain("+export const b = 4");
    expect(files[1].patch).toContain("@@ -0,0 +1,2 @@\n+one\n+two\n\\ No newline at end of file");
  });
});
