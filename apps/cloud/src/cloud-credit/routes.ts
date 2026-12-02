import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { sandboxBudget } from "../entitlements";
import { session, type AppEnv } from "../session";
import { orgRole } from "../teams";
import { fail } from "../util";
import { accountFor, creditCredentials, CreditError } from "./accounts";
import { BoatError } from "./boat";
import { grantSandbox } from "./credit";
import { sweep } from "./sweep";

// GET /v1/orgs/:orgId/cloud-credit for members. The rest is called in-process by the Worker's session code (accounts.ts,
// credit.ts); the /v1/dev/cloud-credit/* routes expose those calls with DEV=1 only, for scripts/smoke.mjs and CI.

export const cloudCredit = new Hono<AppEnv>();

const member = createMiddleware<AppEnv>(async (c, next) => {
  if (!(await orgRole(c.env.DB, c.req.param("orgId")!, c.get("userId")))) return fail(404, "not_found", "No such team");
  await next();
});

const devOnly = createMiddleware<AppEnv>(async (c, next) => {
  if (c.env.DEV !== "1") return fail(404, "not_found", "Not found");
  await next();
});

const handle = (e: unknown) => {
  if (e instanceof CreditError) return fail(e.status, e.code, e.message);
  if (e instanceof BoatError) {
    console.error("cloud credit", e.message);
    return fail(502, "bad_gateway", `Boat refused: ${e.message}`);
  }
  throw e;
};

/** The org's cloud credit (retired with Dorks Cloud): whether it still has an account on our Boat account, and the metered minutes. */
cloudCredit.get("/v1/orgs/:orgId/cloud-credit", session, member, async (c) => {
  const orgId = c.req.param("orgId");
  const [account, budget, rows] = await Promise.all([
    accountFor(c.env, orgId),
    sandboxBudget(c.env, orgId),
    c.env.DB.prepare("select window_start, window_end, minutes, reported_at from cloud_usage where org_id = ? order by created_at desc limit 100")
      .bind(orgId)
      .all<{ window_start: number; window_end: number; minutes: number; reported_at: number | null }>(),
  ]);
  return c.json({
    active: !!account?.boat_key_id,
    environment: account?.boat_env_name ?? null,
    budget,
    entries: rows.results.map((r) => ({ from: r.window_start, to: r.window_end, minutes: r.minutes, reported: r.reported_at !== null })),
  });
});

// --- DEV=1 only: what the session code calls in-process ---

/** creditCredentials: the environment name and whether a key exists (never the key itself). */
cloudCredit.post("/v1/dev/cloud-credit/:orgId/credentials", devOnly, async (c) => {
  try {
    const { environment } = await creditCredentials(c.env, c.req.param("orgId"));
    const account = await accountFor(c.env, c.req.param("orgId"));
    return c.json({ environment, keyId: account?.boat_key_id ?? null });
  } catch (e) {
    return handle(e);
  }
});

cloudCredit.post("/v1/dev/cloud-credit/:orgId/grant", devOnly, async (c) => {
  const body = await c.req.json<{ sandboxId?: unknown }>().catch(() => ({}) as { sandboxId?: unknown });
  const g = await grantSandbox(c.env, c.req.param("orgId"), typeof body.sandboxId === "string" ? body.sandboxId : null);
  return g.ok ? c.json(g) : fail(g.status, g.code, g.message);
});

/** The minute cron, on demand (CI runs wrangler dev without --test-scheduled). */
cloudCredit.post("/v1/dev/cloud-credit/sweep", devOnly, async (c) => {
  await sweep(c.env);
  return c.json({});
});
