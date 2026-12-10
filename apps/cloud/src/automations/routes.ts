// Routines' API for cloud orgs (handlemotion/dorks docs/automations.md, "API"), under the org, /v1/orgs/:orgId/api/automations*, for
// @dorks/client: a dork's Details lists its routines and pauses or deletes them, and the routine card adds or dismisses a suggestion.
// Members read; owners and admins create, edit, delete and Run now (docs/cloud.md, roles), and so does the member who started the
// routine's dork. The org must be on Dorks Teams or Dorks Cloud. A body's `dorkId` names the routine's dork (a session of the org);
// with none, the org's primary dork owns it (store.ts).
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { isPaidPlan, planForOrg } from "../entitlements";
import type { RuntimeEnv } from "../runtime/env";
import { session, type AppEnv } from "../session";
import { can, workspaceRole } from "../teams";
import { fail } from "../util";
import { sentryProjectsFor } from "./sentry";
import { AutomationError, createAutomation, decideRoutine, deleteAutomation, getAutomation, getAutomationView, listAutomations, listRuns, runNow, updateAutomation } from "./store";

type AEnv = AppEnv & { Variables: { role: string } };
export const automationRoutes = new Hono<AEnv>();
const renv = (c: Context<AEnv>) => c.env as RuntimeEnv;
const org = (c: Context<AEnv>) => c.req.param("orgId")!;

const member = createMiddleware<AEnv>(async (c, next) => {
  const role = await workspaceRole(c.env, org(c), c.get("userId"));
  if (!role) return fail(404, "not_found", "No such team");
  if (!isPaidPlan(await planForOrg(c.env, org(c)))) return fail(403, "plan_required", "Hosted automations come with Dorks Teams");
  c.set("role", role);
  await next();
});
const admin = createMiddleware<AEnv>(async (c, next) => {
  if (!can(c.get("role"), { server: ["manage"] })) return fail(403, "forbidden", "Only an owner or admin of this team can change routines");
  await next();
});
/** An owner or admin, or the member who started the routine's dork: they manage its routines from its Details and cards. */
const manager = createMiddleware<AEnv>(async (c, next) => {
  if (!can(c.get("role"), { server: ["manage"] })) {
    const a = await getAutomation(renv(c), org(c), c.req.param("id")!);
    const d = a?.dorkId ? await c.env.DB.prepare("select created_by from runtime_sessions where id = ? and org_id = ?").bind(a.dorkId, org(c)).first<{ created_by: string | null }>() : null;
    if (!d || d.created_by !== c.get("userId")) return fail(403, "forbidden", "Only an owner or admin of this team, or whoever started this dork, can change its routines");
  }
  await next();
});

const handle = (e: unknown) => {
  if (e instanceof AutomationError) return fail(e.status, e.code, e.message);
  throw e;
};
const body = (c: Context<AEnv>) => c.req.json<unknown>().catch(() => null);

const base = "/v1/orgs/:orgId/api";
automationRoutes.get(`${base}/automations`, session, member, async (c) => c.json(await listAutomations(renv(c), org(c))));
automationRoutes.post(`${base}/automations`, session, member, admin, async (c) => {
  try {
    return c.json({ id: await createAutomation(renv(c), org(c), await body(c)) }, 201);
  } catch (e) {
    return handle(e);
  }
});
automationRoutes.get(`${base}/automations/:id`, session, member, async (c) => {
  try {
    return c.json(await getAutomationView(renv(c), org(c), c.req.param("id")!));
  } catch (e) {
    return handle(e);
  }
});
automationRoutes.patch(`${base}/automations/:id`, session, member, manager, async (c) => {
  try {
    await updateAutomation(renv(c), org(c), c.req.param("id")!, await body(c));
    return c.json({});
  } catch (e) {
    return handle(e);
  }
});
automationRoutes.delete(`${base}/automations/:id`, session, member, manager, async (c) => {
  try {
    await deleteAutomation(renv(c), org(c), c.req.param("id")!);
    return c.json({});
  } catch (e) {
    return handle(e);
  }
});
// The owner's answer on a suggested routine's card: {add: true} turns it on, {add: false} dismisses (deletes) it.
automationRoutes.post(`${base}/automations/:id/decision`, session, member, manager, async (c) => {
  try {
    const b = (await body(c)) as { add?: unknown } | null;
    if (typeof b?.add !== "boolean") return fail(400, "invalid", "add must be true or false");
    await decideRoutine(renv(c), org(c), c.req.param("id")!, b.add);
    return c.json({});
  } catch (e) {
    return handle(e);
  }
});
automationRoutes.get(`${base}/automations/:id/runs`, session, member, async (c) => {
  try {
    return c.json(await listRuns(renv(c), org(c), c.req.param("id")!));
  } catch (e) {
    return handle(e);
  }
});
automationRoutes.post(`${base}/automations/:id/runs`, session, member, admin, async (c) => {
  try {
    const user = c.get("user");
    return c.json(await runNow(renv(c), org(c), c.req.param("id")!, { id: user.id, name: user.name || user.email }), 201);
  } catch (e) {
    return handle(e);
  }
});
// The projects the org's `sentry` plugin can see, for Sentry triggers (src/automations/sentry.ts); 412 not_configured without one.
automationRoutes.get(`${base}/sentry/projects`, session, member, admin, async (c) => {
  try {
    return c.json(await sentryProjectsFor(renv(c), org(c)));
  } catch (e) {
    return handle(e);
  }
});
