// Guards against slow, full-repo test/typecheck commands in PreToolUse so agents run fast targeted commands instead.
// Blocks unscoped monorepo commands (`pnpm test`, `pnpm -r test`, `pnpm typecheck`, `pnpm check`, bare `vitest run`)
// and suggests the exact scoped command for the packages with uncommitted changes.
// Escape hatch: set `DORKS_ALLOW_BROAD=1` in the command, or pass `--filter` / a specific test file path.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface BroadCommandHit {
  kind: "test" | "typecheck" | "check";
  reason: string;
}

const ALLOW_ENV = /\bDORKS_ALLOW_BROAD=1\b/;
const HAS_FILTER = /(?:^|\s)(?:--filter|-F)(?:=|\s|$)/;
const HAS_TEST_PATH = /(?:^|\s)(?:\S+\.(?:test|spec)\.[cm]?[jt]sx?|\S*\/test\/\S+|test\/\S+)/;

/**
 * Checks whether a shell command is an unscoped full-repo test/typecheck/check run.
 * Returns null when the command is scoped, unrelated, or explicitly opted in via `DORKS_ALLOW_BROAD=1`.
 */
export function checkBroadCommand(command: string, dirtyFiles: string[] = [], workDir?: string): BroadCommandHit | null {
  const cmd = command.trim();
  if (!cmd || ALLOW_ENV.test(cmd)) return null;

  // Split chained commands so we inspect each segment independently.
  const segments = cmd.split(/&&|\|\||;|\n/).map((s) => s.trim()).filter(Boolean);
  for (const seg of segments) {
    if (HAS_FILTER.test(seg) || HAS_TEST_PATH.test(seg)) continue;

    // 1. `pnpm test`, `pnpm run test`, `pnpm -r test`, `pnpm -r --if-present test`
    if (/^(?:COREPACK_\S+=\S+\s+)*pnpm(?:\s+-r|\s+--recursive|\s+--if-present)*\s+(?:run\s+)?test(?:\s|$)/.test(seg)) {
      const pkgs = inferPackages(dirtyFiles, workDir);
      const hint = pkgs.length
        ? pkgs.map((p) => `pnpm --filter ${p} test <file>`).join(" or ")
        : "pnpm --filter <pkg> test <file>";
      return {
        kind: "test",
        reason: `Blocked full-repo \`${seg}\` (takes minutes). Run a targeted test instead: \`${hint}\`. (Set \`DORKS_ALLOW_BROAD=1\` only if you truly need the entire monorepo suite.)`,
      };
    }

    // 2. `pnpm typecheck`, `pnpm run typecheck`, `pnpm -r typecheck`
    if (/^(?:COREPACK_\S+=\S+\s+)*pnpm(?:\s+-r|\s+--recursive|\s+--if-present)*\s+(?:run\s+)?typecheck(?:\s|$)/.test(seg)) {
      const pkgs = inferPackages(dirtyFiles, workDir);
      const hint = pkgs.length
        ? pkgs.map((p) => `pnpm --filter ${p} typecheck`).join(" && ")
        : "pnpm --filter <pkg> typecheck";
      return {
        kind: "typecheck",
        reason: `Blocked full-repo \`${seg}\` (slow and memory-heavy). Scope typecheck to what changed: \`${hint}\`. (Set \`DORKS_ALLOW_BROAD=1\` to override.)`,
      };
    }

    // 3. `pnpm check` / `pnpm run check` (runs full-repo `vp check`)
    if (/^(?:COREPACK_\S+=\S+\s+)*pnpm\s+(?:run\s+)?check(?:\s|$)/.test(seg)) {
      const pkgs = inferPackages(dirtyFiles, workDir);
      const hint = pkgs.length
        ? pkgs.map((p) => `pnpm --filter ${p} typecheck`).join(" && ")
        : "pnpm --filter <pkg> typecheck";
      return {
        kind: "check",
        reason: `Blocked full-repo \`${seg}\` (runs across the whole monorepo). Run targeted checks on what changed instead: \`${hint}\`. (Set \`DORKS_ALLOW_BROAD=1\` to override.)`,
      };
    }
  }
  return null;
}

/** Infer workspace package names from repo-relative file paths (e.g. `infra/bridge/src/mcp.ts` -> `@dorks/bridge`). */
export function inferPackages(files: string[], workDir?: string): string[] {
  const seen = new Set<string>();
  for (const f of files) {
    const m = /^((?:apps|packages|infra)\/[^/]+)\//.exec(f.replace(/^\/+/, ""));
    if (!m) continue;
    const dir = m[1]!;
    if (workDir) {
      const pkgPath = join(workDir, dir, "package.json");
      if (existsSync(pkgPath)) {
        try {
          const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { name?: unknown };
          if (typeof parsed.name === "string" && parsed.name) {
            seen.add(parsed.name);
            continue;
          }
        } catch {
          /* fall back to dir path */
        }
      }
    }
    seen.add(`./${dir}`);
  }
  return [...seen];
}
