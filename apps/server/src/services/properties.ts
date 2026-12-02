import { join } from "node:path";
import type { DorkProperties } from "@dorks/shared";
import type { App } from "../app";
import { tildePath } from "../lib/localSkills";
import { checkoutOf } from "../lib/localBox";
import { worktreePath } from "../lib/localGit";
import { getBuild } from "./builds";
import { owned } from "./dorks";
import { listMcpServers } from "./mcpServers";
import { listSkills } from "./skills";

/** Where a cloud sandbox clones the session's repository (`~/work/<owner>/<name>`, the same layout as a local box's `work`). */
const SANDBOX_WORK = "~/work";

/** GET /api/dorks/:id/properties: the chat's Properties menu (packages/shared/src/properties.ts). */
export function dorkProperties(app: App, dorkId: string): DorkProperties {
  const dork = owned(app, dorkId);
  const workDir = !dork.repo ? null : dork.location === "local" && dork.boxId ? tildePath(worktreePath(checkoutOf(app, dork.boxId, dork).workDir, dork.repo)) : join(SANDBOX_WORK, dork.repo);
  const build = dork.buildId ? getBuild(app, dork.buildId) : undefined;
  const mcpServers: DorkProperties["mcpServers"] = [
    { name: "dorks", transport: "stdio", builtIn: true, signedOut: false },
    ...listMcpServers(app)
      .filter((s) => !s.localOnly || dork.location === "local")
      .map((s) => ({ name: s.name, transport: s.transport, builtIn: false, signedOut: s.oauth === "signed_out" })),
  ];
  return {
    workDir,
    build: build ? { id: build.id, name: build.name } : null,
    mcpServers,
    skills: listSkills(app).map((s) => s.name),
  };
}
