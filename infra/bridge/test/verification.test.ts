import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createServer as netServer } from "node:net";
import { readFileSync } from "node:fs";
import { describeAb, importLoad, judgeAnswers, loadFiles, loadScripts, p95, PlanError, readPlan, resolvePlan, routeKey, runAb, runCheck, runLoad } from "../src/verification";
import { tmp } from "./helpers";

const plan = (dir: string, p: unknown) => (mkdirSync(join(dir, ".dorks/load"), { recursive: true }), writeFileSync(join(dir, ".dorks/verification.json"), JSON.stringify(p)));

describe("verification plan and load scripts", () => {
  it("says what to write when .dorks/verification.json is missing, and checks its fields", () => {
    const dir = tmp();
    expect(() => readPlan(dir)).toThrow(/No \.dorks\/verification\.json.*"service"/s);
    plan(dir, { service: { command: "npm start" } });
    expect(() => readPlan(dir)).toThrow(/service must be/);
    plan(dir, { service: { command: "npm start", port: 3000 }, rounds: 99 });
    expect(() => readPlan(dir)).toThrow(/rounds must be/);
    plan(dir, { service: { command: "npm start", port: 3000, ready: "/health" } });
    expect(readPlan(dir)).toMatchObject({ service: { port: 3000, ready: "/health" }, rounds: 3, requests: 200, concurrency: 4, load: [], source: "repository" });
  });

  it("reads the prodlike plan when it is the only file and prefers the canonical plan", () => {
    const dir = tmp();
    mkdirSync(join(dir, ".dorks"), { recursive: true });
    writeFileSync(join(dir, ".dorks/prodlike.json"), JSON.stringify({ service: { command: "npm start", port: 4790 } }));
    expect(readPlan(dir)).toMatchObject({ service: { port: 4790 }, source: "repository" });
    writeFileSync(join(dir, ".dorks/preview-env.json"), JSON.stringify({ service: { command: "npm start", port: 4000 } }));
    expect(readPlan(dir).service.port).toBe(4000);
    plan(dir, { service: { command: "npm start", port: 3000 } });
    expect(readPlan(dir).service.port).toBe(3000);
  });

  it("without a file, runs the build's Verification service from its directory in the repository; the file's fields win", () => {
    const work = tmp();
    const repo = join(work, "acme/shop");
    mkdirSync(repo, { recursive: true });
    const build = {
      workDir: work,
      verification: { service: "api", ready: "/health", migrations: "npm run migrate", load: [{ path: "/items/7", route: "/items/:id" }] },
      services: [
        { name: "web", command: "pnpm dev", cwd: "acme/shop/apps/web", port: 5173, state: "stopped" as const },
        { name: "api", command: "node server.mjs", cwd: "acme/shop/apps/api", port: 3010, state: "stopped" as const },
      ],
    };
    expect(resolvePlan({ repo: null, build, repoRoot: repo })).toMatchObject({
      service: { command: "node server.mjs", port: 3010, cwd: "apps/api", ready: "/health", name: "api" },
      migrate: "npm run migrate",
      load: [{ path: "/items/7", route: "/items/:id" }],
      source: "build",
    });
    expect(resolvePlan({ repo: { service: "web", load: [".dorks/load/a.mjs"] }, build, repoRoot: repo })).toMatchObject({ service: { port: 5173, cwd: "apps/web" }, load: [".dorks/load/a.mjs"] });
    expect(() => resolvePlan({ repo: null, build: { ...build, verification: null }, repoRoot: repo })).toThrow(/Which service.*web, api/s);
    expect(() => resolvePlan({ repo: { service: "db" }, build, repoRoot: repo })).toThrow(/no build service is called "db"/);
    // Field by field: a file that only tunes the run keeps the build's service, ready, migrations and load.
    expect(resolvePlan({ repo: { rounds: 5 }, build, repoRoot: repo })).toMatchObject({
      service: { port: 3010, ready: "/health" },
      migrate: "npm run migrate",
      load: [{ path: "/items/7" }],
      rounds: 5,
    });
  });

  it("finds the load scripts inside the repository only, and refuses writes unless the team allows them", async () => {
    const dir = tmp();
    plan(dir, { service: { command: "x", port: 1 } });
    expect(() => loadFiles(dir, [".dorks/load/*.mjs"])).toThrow(/No load scripts/);
    writeFileSync(join(dir, ".dorks/load/a.mjs"), 'export default [{ path: "/a", weight: 2 }, { path: "/b/1", route: "/b/:id" }];');
    writeFileSync(join(dir, ".dorks/load/w.mjs"), 'export default [{ method: "POST", path: "/notes" }];');
    expect(() => loadFiles(dir, ["../../etc/passwd"])).toThrow(/outside the repository/);
    const files = loadFiles(dir, [".dorks/load/*.mjs"]);
    expect(files.map((f) => f.split("/").pop())).toEqual(["a.mjs", "w.mjs"]);
    expect((await importLoad(files[0]!, false)).requests).toEqual([
      { method: "GET", path: "/a", route: undefined, weight: 2, headers: undefined, body: undefined },
      { method: "GET", path: "/b/1", route: "/b/:id", weight: 1, headers: undefined, body: undefined },
    ]);
    await expect(importLoad(files[1]!, false)).rejects.toThrow(/POST \/notes is a write.*read-only/);
    expect((await importLoad(files[1]!, true)).requests?.[0]?.method).toBe("POST");
    // The tool's paths and inline requests come first; without files named, .dorks/load/*.mjs is still read.
    const scripts = await loadScripts(dir, [{ path: "/c", weight: 2 }], ["/x"], true);
    expect(scripts.map((s) => s.file.split("/").pop())).toEqual(["inline", "a.mjs", "w.mjs"]);
    expect(scripts[0]!.requests!.map((r) => r.path)).toEqual(["/x", "/c"]);
    await expect(loadScripts(dir, [], [{ path: "/n", method: "delete" }], false)).rejects.toThrow(/paths: DELETE \/n is a write/);
  });

  it("runs a round: weighted requests and function scripts, per-route p95, 5xx counted as failures, writes refused", async () => {
    const seen: string[] = [];
    const server = createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      res.writeHead(req.url === "/boom" ? 500 : 200).end("ok");
    }).listen(0);
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const stats = await runLoad(
        origin,
        [
          {
            file: "a",
            requests: [
              { method: "GET", path: "/a?x=1", weight: 3 },
              { method: "GET", path: "/boom" },
            ],
          },
          { file: "f", fn: async (http) => void (await http.get("/items/7", { route: "/items/:id" })) },
        ],
        { count: 60, concurrency: 3, writes: false },
      );
      expect(Object.keys(stats).sort()).toEqual(["GET /a", "GET /boom", "GET /items/:id"]);
      expect(Object.values(stats).reduce((a, s) => a + s.requests, 0)).toBeGreaterThanOrEqual(60);
      expect(stats["GET /boom"]!.failures).toBe(stats["GET /boom"]!.requests);
      expect(stats["GET /a"]!.failures).toBe(0);
      expect(stats["GET /a"]!.requests).toBeGreaterThan(stats["GET /boom"]!.requests);
      await expect(runLoad(origin, [{ file: "w", fn: async (http) => void (await http.request("DELETE", "/x")) }], { count: 1, concurrency: 1, writes: false })).rejects.toThrow(PlanError);
      expect(seen.some((s) => s.startsWith("DELETE"))).toBe(false);
    } finally {
      server.close();
    }
    expect(p95([5, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20])).toBe(19);
    expect(routeKey("GET", "/c/1?q", "/c/:id")).toBe("GET /c/:id");
  });
});

describe("what the status codes say", () => {
  const half = (answers: Record<string, { ok: number; client: number }>) => ({
    rounds: [Object.fromEntries(Object.entries(answers).map(([k, a]) => [k, { requests: a.ok + a.client, failures: 0, p95Ms: 1 }]))],
    answers: [answers],
  });
  it("counts a route base served and the change 4xx's as failures, and refuses a run where nothing answered 2xx/3xx", () => {
    const notes: string[] = [];
    const head = half({ "GET /a": { ok: 0, client: 10 }, "GET /b": { ok: 10, client: 0 }, "GET /typo": { ok: 0, client: 5 } });
    judgeAnswers(half({ "GET /a": { ok: 10, client: 0 }, "GET /b": { ok: 10, client: 0 }, "GET /typo": { ok: 0, client: 5 } }), head, notes);
    expect(head.rounds[0]!["GET /a"]!.failures).toBe(10); // a route the change broke (a 404 or 401) fails the check
    expect(head.rounds[0]!["GET /b"]!.failures).toBe(0);
    expect(notes.join("\n")).toMatch(/GET \/typo: answered no 2xx or 3xx on either half/);
    expect(() => judgeAnswers(half({ "GET /x": { ok: 0, client: 9 } }), half({ "GET /x": { ok: 0, client: 9 } }), [])).toThrow(/nothing was compared/);
  });
});

describe("verification A/B run", () => {
  it("runs base (a kept checkout) then head (the repository) on the same port, each on its own database, reports both halves, waits out Sentry", async () => {
    const dir = tmp();
    const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "pipe" }).toString().trim();
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@t");
    git("config", "user.name", "t");
    const port = 20000 + Math.floor(Math.random() * 20000);
    // migrate records which database each half migrated: base's own branch in base's checkout, head's in the repository.
    // "; :" keeps the shell alive around the server (as dash does on Linux): stopping a half must wait for the server, not the shell.
    plan(dir, { service: { command: "node server.mjs; :", port, ready: "/health" }, migrate: "echo $DATABASE_URL >> migrated.log", rounds: 2, requests: 20, concurrency: 2 });
    writeFileSync(join(dir, ".dorks/load/l.mjs"), 'export default [{ path: "/v" }];');
    writeFileSync(join(dir, ".gitignore"), "migrated.log\n");
    const server = (v: string) =>
      `import { createServer } from "node:http"; createServer((q, s) => s.end(q.url === "/v" ? "${v}" + process.env.SENTRY_ENVIRONMENT : "ok")).listen(Number(process.env.PORT));`;
    writeFileSync(join(dir, "server.mjs"), server("base"));
    git("add", "-A");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    git("checkout", "-qb", "feature");
    writeFileSync(join(dir, "server.mjs"), server("head"));
    git("commit", "-qam", "head");
    const head = git("rev-parse", "HEAD");
    const calls: any[] = [];
    let reports = 0;
    let background = true;
    const call = async (_op: string, a: any) => {
      calls.push(a);
      if (a.action === "start")
        return {
          runId: "run-1",
          backgroundReport: background,
          environments: { base: "box-x-base", head: "box-x-head" },
          dsn: "https://k@o.ingest.sentry.io/1",
          sampleRate: 1,
          writes: false,
          budget: { spans: 0, budget: 20000, remaining: 20000 },
          databases: { envVar: "DATABASE_URL", base: "postgres://base-branch", head: "postgres://head-branch" },
        };
      if (a.action === "abort") return { state: "aborted" };
      if (a.action === "progress") return {};
      if (a.background) return { state: "ingesting", verdict: "success", title: "No HTTP regression", summary: "| HTTP results |" };
      if (++reports === 1) return { state: "ingesting", seen: { base: 1, head: 0 }, sent: { base: 40, head: 40 } };
      return {
        runId: "run-1",
        state: "done",
        verdict: "success",
        title: "No regression on 1 route(s), 2 round(s)",
        summary: "| table |",
        checkUrl: "https://github.com/acme/api/runs/1",
        checkNote: null,
      };
    };
    const r = await runAb({ dir, baseRef: "main", reportWaitMs: 60_000, call });
    expect(calls[0]).toEqual({ action: "start", baseSha: base, headSha: head });
    const rep = calls.find((c) => c.action === "report");
    expect(rep.base.sha).toBe(base);
    expect(rep.head.rounds).toHaveLength(2);
    expect(rep.base.rounds[0]["GET /v"].requests).toBe(20);
    expect(calls.filter((c) => c.action === "report")).toHaveLength(1);
    expect(rep.background).toBe(true);
    // The chat's card: the steps as they moved, and every one settled by the report.
    const progress = calls.filter((c) => c.action === "progress");
    expect(progress.some((c) => c.steps.find((s: any) => s.label === "Base")?.state === "running")).toBe(true);
    expect(rep.steps.map((s: any) => s.state)).toEqual(["passed", "passed", "skipped", "passed", "passed", "running", "pending"]);
    expect(r.verdict).toBe("success");
    expect(describeAb(r)).toContain("preliminary HTTP result");
    expect(describeAb(r)).toContain("dorks verification status run-1");
    expect(readFileSync(join(dir, "migrated.log"), "utf8").trim()).toBe("postgres://head-branch");
    // Base's checkout is kept for the next run (its setup too): the repository plus one worktree.
    const trees = git("worktree", "list", "--porcelain")
      .split("\n")
      .filter((l) => l.startsWith("worktree "))
      .map((l) => l.slice(9));
    expect(trees).toHaveLength(2);
    expect(readFileSync(join(trees[1]!, "migrated.log"), "utf8").trim()).toBe("postgres://base-branch");

    // Uncommitted changes: head is the working tree, and the server is told it is a draft (no check).
    writeFileSync(join(dir, "server.mjs"), server("wip"));
    background = false;
    const d = await runAb({ dir, baseRef: "main", reportWaitMs: 60_000, call });
    expect(calls.filter((c) => c.action === "start").at(-1)).toEqual({ action: "start", baseSha: base, headSha: head, draft: true });
    expect(d.dirty).toBe(true);
    expect(d.pending).toBe(false);
    expect(reports).toBe(2);
    expect(describeAb(d)).toMatch(/uncommitted changes, so no check was posted/);

    // Something else holds the port: refused (it would be measured instead), and the run's branches are given back.
    const squatter = netServer().listen(port, "127.0.0.1");
    await new Promise((res) => squatter.once("listening", res));
    try {
      await expect(runAb({ dir, baseRef: "main", call })).rejects.toThrow(/Port \d+ is in use by another process/);
      const abort = calls.at(-1);
      expect([abort.action, abort.runId]).toEqual(["abort", "run-1"]);
      expect(abort.error).toMatch(/is in use by another process/);
      expect(abort.steps.find((s: any) => s.state === "failed")?.label).toBe("Setup");
    } finally {
      squatter.close();
    }
  }, 90_000);
});

describe("verification check", () => {
  it("names the plan's source, starts the service once, and says which request does not answer 2xx/3xx; a write is not sent", async () => {
    const dir = tmp();
    execFileSync("git", ["init", "-q"], { cwd: dir });
    const port = 20000 + Math.floor(Math.random() * 20000);
    writeFileSync(
      join(dir, "server.mjs"),
      'import { createServer } from "node:http"; createServer((q, s) => { s.writeHead(q.url === "/missing" ? 404 : 200); s.end(q.method); }).listen(Number(process.env.PORT));',
    );
    const tried = { service: { command: "node server.mjs", port }, load: ["/ok", "/missing", { path: "/notes", method: "POST" }] };
    const r = await runCheck({ dir, plan: tried });
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/Plan from the plan you gave: start `node server.mjs` on port \d+/);
    expect(r.text).toMatch(/GET \/ok: 200/);
    expect(r.text).toMatch(/GET \/missing: 404: the path does not exist.*fix this/);
    expect(r.text).toMatch(/POST \/notes: a write, not sent/);
    const good = await runCheck({ dir, plan: { ...tried, load: ["/ok"] } });
    expect([good.ok, good.text]).toEqual([true, expect.stringMatching(/check passed/)]);
  }, 30_000);
});
