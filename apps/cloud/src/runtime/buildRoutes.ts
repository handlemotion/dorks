// Builds for cloud orgs (docs/org-runtime.md phase 10): apps/server's /api/builds routes (http/ui/builds.ts) under the org, with the
// same paths, bodies and answers (@dorks/shared BuildView, RunView, DraftView). Members list builds, read runs and logs, and start
// sessions on them; owners and admins change them, run them and decide agents' drafts, as they change a team server's settings
// (docs/cloud.md, "Roles").
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { session, type AppEnv } from "../session";
import { can, workspaceRole } from "../teams";
import { fail } from "../util";
import * as builds from "./builds";
import { cancelRun, currentBase, runLog, sendForgets, sendRun, startRun } from "./buildRuns";
import { BuildError } from "./buildSpec";
import type { RuntimeEnv } from "./env";
import { SecretsUnavailable } from "./secrets";
import { verificationPlanPath } from "../github/app";

type BEnv = AppEnv & { Variables: { role: string } };
const api = new Hono<BEnv>();
const renv = (c: Context<BEnv>) => c.env as RuntimeEnv;
const org = (c: Context<BEnv>) => c.req.param("orgId")!;
const id = (c: Context<BEnv>) => c.req.param("id")!;

const member = createMiddleware<BEnv>(async (c, next) => {
  const role = await workspaceRole(c.env, org(c), c.get("userId"));
  if (!role) return fail(404, "not_found", "No such team");
  c.set("role", role);
  await next();
});
const admin = createMiddleware<BEnv>(async (c, next) => {
  if (!can(c.get("role"), { server: ["manage"] })) return fail(403, "forbidden", "Only an owner or admin of this team can change its builds");
  await next();
});
const body = async (c: Context<BEnv>): Promise<Record<string, unknown>> => {
  const b = await c.req.json().catch(() => ({}));
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
};

api.onError((e) => {
  if (e instanceof BuildError) return fail(e.status, e.code, e.message);
  if (e instanceof SecretsUnavailable) return fail(503, "not_configured", "Org secrets are not configured on this server");
  throw e;
});

api.get("/builds", async (c) => c.json(await builds.listBuilds(renv(c), org(c), await currentBase(renv(c), org(c)))));
api.post("/builds", admin, async (c) => c.json({ id: await builds.createBuild(renv(c), org(c), await body(c)) }, 201));
api.get("/builds/:id", async (c) => {
  const env = renv(c);
  const orgId = org(c);
  const build = await builds.ownBuild(env, orgId, id(c));
  const [view, repos] = await Promise.all([
    currentBase(env, orgId).then((base) => builds.buildView(env, build, base)),
    Promise.all(
      build.repos.map(async ({ repo, branch }) => {
        const path = await verificationPlanPath(env, orgId, repo, branch).catch(() => undefined);
        return path === null ? null : { repo, branch, path };
      }),
    ),
  ]);
  return c.json({ ...view, repositoryVerification: repos.filter((r) => r !== null) });
});
api.patch("/builds/:id", admin, async (c) => (await builds.updateBuild(renv(c), org(c), id(c), await body(c)), c.json({})));
api.delete("/builds/:id", admin, async (c) => {
  const { image, active } = await builds.deleteBuild(renv(c), org(c), id(c));
  // Their next message deletes the cancelled runs' sandboxes; the image goes at Boat in the background.
  for (const runId of active) await sendRun(renv(c), runId);
  if (image) await sendForgets(renv(c), [image]).catch(() => {}); // the cron sends it again
  return c.json({});
});
api.put("/builds/:id/default", admin, async (c) => (await builds.setDefaultBuild(renv(c), org(c), id(c), (await body(c)).default !== false), c.json({})));
api.put("/builds/:id/vars/:name", admin, async (c) => (await builds.setBuildVar(renv(c), org(c), id(c), c.req.param("name")!, await body(c)), c.json({})));
api.delete("/builds/:id/vars/:name", admin, async (c) => (await builds.deleteBuildVar(renv(c), org(c), id(c), c.req.param("name")!), c.json({})));
api.get("/builds/:id/runs", async (c) => c.json(await builds.listRuns(renv(c), org(c), id(c))));
api.post("/builds/:id/runs", admin, async (c) => {
  const { kind } = await body(c);
  if (kind !== "image" && kind !== "trial") return fail(400, "invalid", "kind must be image or trial");
  return c.json(await startRun(renv(c), org(c), id(c), { kind, by: "owner" }), 202);
});
api.get("/builds/:id/runs/:runId/log", async (c) => {
  const raw = c.req.query("after");
  const after = raw === undefined || raw === "" ? 0 : Number(raw);
  if (!Number.isInteger(after) || after < 0) return fail(400, "invalid", "after must be a non-negative integer");
  return c.json(await runLog(renv(c), org(c), id(c), c.req.param("runId")!, after));
});
api.post("/builds/:id/runs/:runId/cancel", admin, async (c) => (await cancelRun(renv(c), org(c), id(c), c.req.param("runId")!), c.json({})));
api.post("/builds/:id/drafts/:draftId/approve", admin, async (c) => {
  const b = await body(c);
  const { missing, dorkId } = await builds.approveDraft(renv(c), org(c), id(c), c.req.param("draftId")!, b.reviewed);
  // Build right away unless they said not to, or a value the setup needs is still missing (they fill it in, then build).
  const run = b.run !== false && !missing.length ? await startRun(renv(c), org(c), id(c), { kind: "image", by: "owner", dorkId }) : null;
  return c.json({ run, missing });
});
api.post("/builds/:id/drafts/:draftId/reject", admin, async (c) => {
  const b = await body(c);
  await builds.rejectDraft(renv(c), org(c), id(c), c.req.param("draftId")!, b.reason);
  return c.json({});
});

export const buildsApi = new Hono<BEnv>().route("/v1/orgs/:orgId/api", new Hono<BEnv>().use("/builds/*", session, member).use("/builds", session, member).route("/", api));
