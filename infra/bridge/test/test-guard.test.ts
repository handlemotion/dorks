import { describe, expect, it } from "vitest";
import { checkBroadCommand, inferPackages } from "../src/test-guard";
import { resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

describe("test-guard", () => {
  it("blocks unscoped full-repo test, typecheck, and check commands with scoped suggestions", () => {
    const dirty = ["infra/bridge/src/mcp.ts", "packages/shared/src/bridge.ts"];
    const testHit = checkBroadCommand("pnpm test", dirty, REPO_ROOT);
    expect(testHit?.kind).toBe("test");
    expect(testHit?.reason).toContain("@dorks/bridge");
    expect(testHit?.reason).toContain("@dorks/shared");

    const recHit = checkBroadCommand("pnpm -r --if-present test", dirty, REPO_ROOT);
    expect(recHit?.kind).toBe("test");

    const tcHit = checkBroadCommand("pnpm typecheck", dirty, REPO_ROOT);
    expect(tcHit?.kind).toBe("typecheck");
    expect(tcHit?.reason).toContain("pnpm --filter @dorks/bridge typecheck");

    const checkHit = checkBroadCommand("pnpm check", dirty, REPO_ROOT);
    expect(checkHit?.kind).toBe("check");
  });

  it("allows scoped commands, specific test files, and explicit DORKS_ALLOW_BROAD=1", () => {
    expect(checkBroadCommand("pnpm --filter @dorks/bridge test")).toBeNull();
    expect(checkBroadCommand("pnpm --filter @dorks/bridge test test/hooks.test.ts")).toBeNull();
    expect(checkBroadCommand("pnpm -F @dorks/web typecheck")).toBeNull();
    expect(checkBroadCommand("pnpm test test/hooks.test.ts")).toBeNull();
    expect(checkBroadCommand("DORKS_ALLOW_BROAD=1 pnpm test")).toBeNull();
    expect(checkBroadCommand("git status")).toBeNull();
  });

  it("infers package names from dirty file paths", () => {
    expect(inferPackages(["infra/bridge/src/hooks.ts", "infra/bridge/test/hooks.test.ts"], REPO_ROOT)).toEqual(["@dorks/bridge"]);
    expect(inferPackages(["README.md"], REPO_ROOT)).toEqual([]);
  });
});
