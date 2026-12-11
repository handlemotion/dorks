// The model roster in the UI API (src/runtime/roster.ts, docs/roster.md). Each member's own: Settings › Models edits it, the
// iPhone app reads it.
//
//   GET    /v1/orgs/:orgId/api/roster                    the RosterView: the roster, what is connected here, each role's pick, the guide
//   PUT    /v1/orgs/:orgId/api/roster                    {models, rules, notes, maxEffort?}: replaces it
//   DELETE /v1/orgs/:orgId/api/roster                    back to the default built from the member's connections
//   POST   /v1/orgs/:orgId/api/roster/template           {id}: replaces it with a template (the owner's roster)
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { session, type AppEnv } from "../session";
import { workspaceRole } from "../teams";
import { fail } from "../util";
import type { RuntimeEnv } from "./env";
import { importTemplate, memberRosterView, resetRoster, RosterError, saveRoster } from "./roster";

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
    return c.json(await view(c));
  } catch (e) {
    return handled(e);
  }
});

rosterApi.delete(R, session, member, async (c) => {
  await resetRoster(renv(c), c.get("userId"));
  return c.json(await view(c));
});

rosterApi.post(`${R}/template`, session, member, async (c) => {
  try {
    const body = ((await c.req.json().catch(() => null)) ?? {}) as { id?: unknown };
    await importTemplate(renv(c), c.get("userId"), body.id);
    return c.json(await view(c));
  } catch (e) {
    return handled(e);
  }
});
