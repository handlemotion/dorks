import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import { broadCommandReason, broadRuns, type GitRead } from "../src/test-guard";
import { isNonRuntimeOnly } from "../src/verify";
import { tmp } from "./helpers";

const git: GitRead = async (args, cwd) => {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
};
const put = (root: string, files: Record<string, string>) => {
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), body);
  }
};
const suite = (dir: string, n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${dir}/t${i}.test.ts`, ""]));
const commit = (root: string) => {
  for (const a of [
    ["init", "-qb", "main"],
    ["add", "-A"],
    ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"],
    ["update-ref", "refs/remotes/origin/main", "HEAD"],
  ])
    execFileSync("git", a, { cwd: root });
};

/** A pnpm monorepo: web has a big Vitest suite, lib a small one; web/src/cart.ts is changed. */
let mono: string;
/** One small package. */
let small: string;
beforeAll(() => {
  mono = tmp("guard-mono-");
  put(mono, {
    "package.json": JSON.stringify({ name: "root", scripts: { test: "pnpm -r test", typecheck: "pnpm -r typecheck", check: "vp check" } }),
    "pnpm-workspace.yaml": "packages: [apps/*]",
    "pnpm-lock.yaml": "",
    "apps/web/package.json": JSON.stringify({ name: "@acme/web", scripts: { test: "vitest run", typecheck: "tsc --noEmit" } }),
    "apps/web/src/cart.ts": "1",
    "apps/lib/package.json": JSON.stringify({ name: "@acme/lib", scripts: { test: "vitest run" } }),
    ...suite("apps/web/test", 20),
    ...suite("apps/lib/test", 3),
  });
  commit(mono);
  put(mono, { "apps/web/src/cart.ts": "2" });
  small = tmp("guard-small-");
  put(small, { "package.json": JSON.stringify({ name: "small", scripts: { test: "vitest run" } }), ...suite("test", 3) });
  commit(small);
});
const reason = (command: string, cwd = mono) => broadCommandReason(command, cwd, git);

describe("the slow-check guard", () => {
  it("sends a whole-workspace run back with the command that covers the change", async () => {
    const related = "pnpm --filter @acme/web exec vitest related --run src/cart.ts";
    for (const c of ["pnpm test", "pnpm -r --if-present test", "timeout 300 pnpm test 2>&1 | tail -40", "CI=1 npm run test", "bash -lc 'pnpm test'", "cd apps/web && pnpm -r test"])
      expect(await reason(c), c).toContain("vitest related --run src/cart.ts");
    expect(await reason("pnpm test")).toContain(related);
    for (const c of ["pnpm typecheck", "git status; pnpm run check"]) expect(await reason(c), c).toContain("pnpm --filter @acme/web typecheck");
  });

  it("sends one package's whole suite back when it is big, however it is started", async () => {
    for (const c of ["pnpm --filter @acme/web test", "pnpm -F ./apps/web test", "pnpm -C apps/web test", "cd apps/web && npx vitest run", "cd apps/web && pnpm exec vitest run --reporter dot"])
      expect(await reason(c), c).toMatch(/runs all 20 test files[\s\S]*vitest related --run src\/cart\.ts/);
  });

  it("lets through small suites, small repositories, targeted runs and an explicit override", async () => {
    for (const c of [
      "pnpm --filter @acme/lib test",
      "cd apps/web && pnpm typecheck",
      "pnpm --filter @acme/web typecheck",
      "pnpm --filter @acme/web test test/t1.test.ts",
      "pnpm --filter @acme/web test cart",
      "cd apps/web && npx vitest related --run src/cart.ts",
      "cd apps/web && npx vitest run --changed origin/main",
      "cd apps/web && npx vitest run -t 'adds an item'",
      "DORKS_ALLOW_BROAD=1 pnpm test",
      "pnpm build",
    ])
      expect(await reason(c), c).toBeNull();
    for (const c of ["pnpm test", "npm test", "npx vitest run"]) expect(await reason(c, small), c).toBeNull();
    expect(await reason("pnpm test", tmp("guard-none-"))).toBeNull();
  });

  it("reads quoted text, here-documents and comments as text, not commands", () => {
    for (const c of ['git commit -m "fix\n\npnpm test"', "cat > notes.md <<'EOF'\npnpm test\nEOF\ngit add notes.md", "ls # pnpm test", "echo pnpm test", 'rg "pnpm test" docs'])
      expect(broadRuns(c, "/w"), c).toEqual([]);
    expect(broadRuns("cat <<EOF\nhi\nEOF\npnpm test", "/w")).toHaveLength(1);
  });

  it("identifies non-runtime-only diffs to short-circuit the live-test judge", () => {
    expect(isNonRuntimeOnly(["README.md", "docs/services.md", "infra/bridge/test/hooks.test.ts"])).toBe(true);
    expect(isNonRuntimeOnly([".changeset/fast-shots.md"])).toBe(true);
    expect(isNonRuntimeOnly(["infra/bridge/src/hooks.ts", "infra/bridge/test/hooks.test.ts"])).toBe(false);
    expect(isNonRuntimeOnly([])).toBe(false);
  });
});
