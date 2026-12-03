// Prod-like testing, traces and the PR check, under the org's UI API. Nothing here is needed to use them: boxes report to Dorks'
// Sentry project and the check is posted with no setup; these only read the state and change the optional knobs.
//
//   GET /v1/orgs/:orgId/api/prodlike               members: where boxes report, whether the plan allows it, the settings
//   PUT /v1/orgs/:orgId/api/prodlike/settings      owner/admin: {spanBudgetPerBoxHour?, tracesSampleRate?, check?}
//   GET /v1/orgs/:orgId/api/dorks/:id/prodlike-run members: the session's latest candidate verification
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { session, type AppEnv } from "../session";
import { can, workspaceRole } from "../teams";
import { fail } from "../util";
import type { RuntimeEnv } from "../runtime/env";
import { getSession } from "../runtime/lifecycle";
import { prodlikeAllowed } from "./access";
import { candidateVerificationOp } from "./candidateVerification";
import { setProdlikeSettings, TelemetryError, telemetryView } from "./traces";

type Env_ = AppEnv & { Variables: { role: string } };
export const tracesRoutes = new Hono<Env_>();
const renv = (c: Context<Env_>) => c.env as RuntimeEnv;

const member = createMiddleware<Env_>(async (c, next) => {
  const role = await workspaceRole(c.env, c.req.param("orgId")!, c.get("userId"));
  if (!role) return fail(404, "not_found", "No such team");
  c.set("role", role);
  await next();
});

tracesRoutes.get("/v1/orgs/:orgId/api/prodlike", session, member, async (c) => c.json(await telemetryView(renv(c), c.req.param("orgId")!)));

tracesRoutes.put("/v1/orgs/:orgId/api/prodlike/settings", session, member, async (c) => {
  if (!can(c.get("role"), { server: ["manage"] })) return fail(403, "forbidden", "Only an owner or admin of this team can change Verification settings");
  const orgId = c.req.param("orgId")!;
  if (!(await prodlikeAllowed(renv(c), orgId))) return fail(403, "plan_required", "Production-like testing comes with Dorks Teams");
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return fail(400, "invalid", "Expected a JSON body");
  try {
    return c.json({ settings: await setProdlikeSettings(renv(c), orgId, body, c.get("userId")) });
  } catch (e) {
    if (e instanceof TelemetryError) return fail(e.status, e.code, e.message);
    throw e;
  }
});

tracesRoutes.get("/v1/orgs/:orgId/api/dorks/:id/prodlike-run", session, member, async (c) => {
  const s = await getSession(renv(c), c.req.param("id")!);
  if (!s || s.org_id !== c.req.param("orgId") || s.deleting) return fail(404, "not_found", "No such session");
  if (!(await prodlikeAllowed(renv(c), s.org_id))) return c.json({ run: null });
  return c.json({ run: await candidateVerificationOp(renv(c), s, { action: "get" }) });
});
