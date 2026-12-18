// The model guide in the UI API (src/runtime/roster.ts, docs/roster.md). Each member's own: Settings › Models edits it, the iPhone
// app reads it.
//
//   GET    /v1/orgs/:orgId/api/roster                    the RosterView: the guide, what is connected here, the models, what dorks read
//   PUT    /v1/orgs/:orgId/api/roster                    {guide}: replaces it
//   DELETE /v1/orgs/:orgId/api/roster                    back to the default written for the member's connections
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { session, type AppEnv } from "../session";
import { workspaceRole } from "../teams";
import { fail } from "../util";
import type { RuntimeEnv } from "./env";
import { memberRosterView, reconfigureMemberCoordinators, resetRoster, RosterError, saveRoster } from "./roster";

export const rosterApi = new Hono<AppEnv>();
const renv = (c: Context<AppEnv>) => c.env as RuntimeEnv;
const org = (c: Context<AppEnv>) => c.req.param("orgId")!;

const member = createMiddleware<AppEnv>(async (c, next) => {
  if (!(await workspaceRole(c.env, org(c), c.get("userId")))) return fail(404, "not_found", "No such team");
  await next();
});

const R = "/v1/orgs/:orgId/api/roster";
const view = (c: Context<AppEnv>) => memberRosterView(renv(c), org(c), c.get("userId"));
const handled = (e: unknown) => {
  if (e instanceof RosterError) return fail(400, "invalid", e.message);
  throw e;
};

rosterApi.get(R, session, member, async (c) => c.json(await view(c)));

rosterApi.put(R, session, member, async (c) => {
  try {
    await saveRoster(renv(c), c.get("userId"), await c.req.json().catch(() => null));
    await reconfigureMemberCoordinators(renv(c), c.get("userId"));
    return c.json(await view(c));
  } catch (e) {
    return handled(e);
  }
});

rosterApi.delete(R, session, member, async (c) => {
  await resetRoster(renv(c), c.get("userId"));
  await reconfigureMemberCoordinators(renv(c), c.get("userId"));
  return c.json(await view(c));
});
