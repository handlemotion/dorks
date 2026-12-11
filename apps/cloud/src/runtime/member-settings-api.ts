// A member's own settings in the UI API, across their workspaces (migration 0072). Settings › General edits them.
//
//   GET /v1/orgs/:orgId/api/member-settings    {autoResolveHours}: how long their dorks wait before marking a quiet worker done (0: never)
//   PUT /v1/orgs/:orgId/api/member-settings    {autoResolveHours}: sets it (null: back to the default); answers as GET
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { session, type AppEnv } from "../session";
import { workspaceRole } from "../teams";
import { fail } from "../util";
import type { RuntimeEnv } from "./env";
import { autoResolveProblem, memberAutoResolveHours, setMemberAutoResolveHours } from "./autoResolve";

export const memberSettingsApi = new Hono<AppEnv>();
const renv = (c: Context<AppEnv>) => c.env as RuntimeEnv;
const org = (c: Context<AppEnv>) => c.req.param("orgId")!;

const member = createMiddleware<AppEnv>(async (c, next) => {
  if (!(await workspaceRole(c.env, org(c), c.get("userId")))) return fail(404, "not_found", "No such team");
  await next();
});

const R = "/v1/orgs/:orgId/api/member-settings";
const view = async (c: Context<AppEnv>) => ({ autoResolveHours: await memberAutoResolveHours(renv(c), c.get("userId")) });

memberSettingsApi.get(R, session, member, async (c) => c.json(await view(c)));

memberSettingsApi.put(R, session, member, async (c) => {
  const body = (await c.req.json().catch(() => null)) as { autoResolveHours?: unknown } | null;
  if (!body || body.autoResolveHours === undefined) return fail(400, "invalid", "autoResolveHours is required");
  const problem = autoResolveProblem(body.autoResolveHours);
  if (problem) return fail(400, "invalid", problem);
  await setMemberAutoResolveHours(renv(c), c.get("userId"), body.autoResolveHours as number | null);
  return c.json(await view(c));
});
